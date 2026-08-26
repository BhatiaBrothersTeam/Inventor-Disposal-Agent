"""
Orchestrator Agent
Entry point for /api/chat.
- Detects intent (DISPOSAL vs GENERAL) from the last user message.
- DISPOSAL path: runs Classification → Strategy → Execution → Learning insights.
- GENERAL path: handles via tool-calling loop against inventory/customer/supplier tables.
- Logs every exchange to conversation_logs.
"""
import json
import re
from typing import Any

try:
    from ..db import extract_json, get_llm_model, get_openai, run_query
except ImportError:
    from db import extract_json, get_llm_model, get_openai, run_query

try:
    from .. import agent_hub
except ImportError:
    import agent_hub

try:
    from .classification import classify_sku
    from .strategy import generate_strategy
    from .execution import generate_execution_plan, save_learning_event
    from .responsibilities import build_responsibility_bundle
except ImportError:
    from agents.classification import classify_sku
    from agents.strategy import generate_strategy
    from agents.execution import generate_execution_plan, save_learning_event
    from agents.responsibilities import build_responsibility_bundle

# ── General chat tools ──────────────────────────────────────────────────────

_CHAT_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "query_inventory",
            "description": "Search or filter inventory items by subsidiary, name, location, or status.",
            "parameters": {
                "type": "object",
                "properties": {
                    "subsidiary": {"type": "string"},
                    "search": {"type": "string"},
                    "status": {"type": "string"},
                    "limit": {"type": "number"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "query_customers",
            "description": "Search or list customers by name, email, or contact.",
            "parameters": {
                "type": "object",
                "properties": {
                    "search": {"type": "string"},
                    "limit": {"type": "number"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "query_suppliers",
            "description": "Search or list suppliers by name or email.",
            "parameters": {
                "type": "object",
                "properties": {
                    "search": {"type": "string"},
                    "limit": {"type": "number"},
                },
            },
        },
    },
]

_SYSTEM_PROMPT = """You are an intelligent inventory management assistant for a trading company.
You have access to database tools:
- query_inventory: inventory items with fields like subsidiary, item, display_name, location, status, sum_on_hand, avg_cost, total_cost
- query_customers: customer records
- query_suppliers: supplier records

Rules:
1. Always call the appropriate tool to fetch real data before answering.
2. Present data in clear markdown tables when listing multiple records.
3. Be concise and professional. Summarize totals when relevant.
4. If no data is found, say so clearly and suggest alternatives."""


def _compact(rows: list[dict], max_str: int = 60) -> list[dict]:
    return [
        {k: (v[:max_str] + "...") if isinstance(v, str) and len(v) > max_str else v for k, v in row.items()}
        for row in rows
    ]


def _execute_tool(name: str, args: dict[str, Any], allowed_divisions: list[str] | None = None) -> Any:
    limit = min(int(args.get("limit") or 8), 20)

    if name == "query_inventory":
        conds, params = [], []
        # Division-restricted users must never see other divisions' inventory through the
        # chat tool-calling path, regardless of what subsidiary the model asks for.
        if allowed_divisions:
            conds.append("LOWER(subsidiary) = ANY(%s)")
            params.append([d.lower() for d in allowed_divisions])
        if args.get("subsidiary"):
            conds.append("subsidiary = %s")
            params.append(args["subsidiary"])
        if args.get("status"):
            conds.append("status ILIKE %s")
            params.append(args["status"])
        if args.get("search"):
            conds.append("(display_name ILIKE %s OR item ILIKE %s OR location ILIKE %s OR inventory_number ILIKE %s)")
            sv = f"%{args['search']}%"
            params.extend([sv, sv, sv, sv])
        where = f" WHERE {' AND '.join(conds)}" if conds else ""
        params.append(limit)
        return _compact(
            run_query(
                f"SELECT inventory_number, item, display_name, location, subsidiary, status, sum_on_hand, avg_cost, total_cost FROM inventory_data{where} ORDER BY item ASC LIMIT %s",
                params,
            )
        )

    if name == "query_customers":
        params = []
        where = ""
        if args.get("search"):
            sv = f"%{args['search']}%"
            where = "WHERE customer_name ILIKE %s OR email ILIKE %s OR primary_contact ILIKE %s"
            params.extend([sv, sv, sv])
        params.append(limit)
        return _compact(
            run_query(
                f"SELECT customer_name, outlet_classification, email, phone, primary_contact FROM customer_data {where} ORDER BY customer_name ASC LIMIT %s",
                params,
            )
        )

    if name == "query_suppliers":
        params = []
        where = ""
        if args.get("search"):
            sv = f"%{args['search']}%"
            where = "WHERE supplier_name ILIKE %s OR supplier_email ILIKE %s"
            params.extend([sv, sv])
        params.append(limit)
        return _compact(
            run_query(
                f"SELECT supplier_name, supplier_email, supplier_phone, old_erp_code FROM supplier_data {where} ORDER BY supplier_name ASC LIMIT %s",
                params,
            )
        )

    return []


def _message_to_dict(message: Any) -> dict[str, Any]:
    if hasattr(message, "model_dump"):
        return message.model_dump(exclude_none=True)
    if isinstance(message, dict):
        return dict(message)
    payload = {"role": getattr(message, "role", "assistant")}
    content = getattr(message, "content", "")
    if content is not None:
        payload["content"] = content
    tool_calls = getattr(message, "tool_calls", None)
    if tool_calls:
        payload["tool_calls"] = [
            tc.model_dump(exclude_none=True) if hasattr(tc, "model_dump") else dict(tc)
            for tc in tool_calls
        ]
    return payload


def _extract_tool_calls(message: Any) -> list[dict[str, str]]:
    raw_calls = []
    if isinstance(message, dict):
        raw_calls = message.get("tool_calls") or []
    else:
        raw_calls = getattr(message, "tool_calls", None) or []

    norm_calls: list[dict[str, str]] = []
    for call in raw_calls:
        cdict = call.model_dump(exclude_none=True) if hasattr(call, "model_dump") else dict(call)
        fn = cdict.get("function") or {}
        norm_calls.append(
            {
                "id": cdict.get("id") or "tool_call",
                "name": fn.get("name") or "",
                "arguments": fn.get("arguments") or "{}",
            }
        )
    return norm_calls


def _extract_content(message: Any) -> str:
    content = message.get("content") if isinstance(message, dict) else getattr(message, "content", "")
    if isinstance(content, list):
        return "\n".join(part.get("text", "") for part in content if isinstance(part, dict))
    return str(content or "")


_MAX_TOOL_CALL_ROUNDS = 6


def _run_general_chat(messages: list[dict[str, Any]], allowed_divisions: list[str] | None = None) -> str:
    conversation = [{"role": "system", "content": _SYSTEM_PROMPT}, *messages]
    response = get_openai().chat.completions.create(
        model=get_llm_model(),
        messages=conversation,
        tools=_CHAT_TOOLS,
        tool_choice="auto",
    )
    assistant_msg = response.choices[0].message
    tool_calls = _extract_tool_calls(assistant_msg)

    rounds = 0
    while tool_calls and rounds < _MAX_TOOL_CALL_ROUNDS:
        rounds += 1
        conversation.append(_message_to_dict(assistant_msg))
        tool_results = []
        for tc in tool_calls:
            try:
                result = _execute_tool(tc["name"], json.loads(tc["arguments"] or "{}"), allowed_divisions)
            except Exception as exc:
                result = {"error": str(exc)}
            tool_results.append({"role": "tool", "tool_call_id": tc["id"], "content": json.dumps(result)})
        conversation.extend(tool_results)
        response = get_openai().chat.completions.create(
            model=get_llm_model(),
            messages=conversation,
            tools=_CHAT_TOOLS,
            tool_choice="auto",
        )
        assistant_msg = response.choices[0].message
        tool_calls = _extract_tool_calls(assistant_msg)

    return _extract_content(assistant_msg)


def _detect_intent(last_message: str) -> dict[str, Any]:
    prompt = f"""Analyze this inventory management message and determine intent.

Message: "{last_message}"

Return ONLY valid JSON:
{{
  "intent": "DISPOSAL|GENERAL",
  "sku": "<extracted SKU or item name, null if not a disposal query>",
  "reasoning": "<brief>"
}}

DISPOSAL intent: classify item, disposal strategy, slow/dead stock analysis, what to do with a specific item, how to clear stock, write-off suggestions.
GENERAL intent: view data, search records, customers, sales questions, general queries."""

    resp = get_openai().chat.completions.create(
        model=get_llm_model(),
        messages=[{"role": "user", "content": prompt}],
        temperature=0.0,
    )
    try:
        return extract_json(resp.choices[0].message.content)
    except Exception:
        return {"intent": "GENERAL", "sku": None}


def _detect_history_request(last_message: str) -> dict[str, Any]:
    text = (last_message or "").strip()
    lower = text.lower()
    if "history" not in lower:
        return {"is_history": False, "agent": "auto", "sku_query": None}

    agent = "auto"
    if "classification" in lower:
        agent = "classification"
    elif "strategy" in lower:
        agent = "strategy"
    elif "execution" in lower:
        agent = "execution"

    sku_query = None
    # Preferred patterns: "SKU History: ABC123" or "for SKU ABC123"
    history_sku_match = re.search(r"sku\s+history\s*[:#-]\s*([a-zA-Z0-9_\-/]+)", text, flags=re.IGNORECASE)
    if history_sku_match:
        sku_query = history_sku_match.group(1)
    else:
        sku_match = re.search(r"(?:for\s+)?sku\s*[:#-]?\s*([a-zA-Z0-9_\-/]+)", text, flags=re.IGNORECASE)
        if sku_match:
            sku_query = sku_match.group(1)
        else:
            item_match = re.search(r"(?:for\s+)?item\s*[:#-]?\s*([a-zA-Z0-9_\-/]+)", text, flags=re.IGNORECASE)
            if item_match:
                sku_query = item_match.group(1)

    return {"is_history": True, "agent": agent, "sku_query": sku_query}


def _history_markdown(agent: str, rows: list[dict[str, Any]], sku_query: str | None = None) -> str:
    label = agent.capitalize()
    scope = f" for `{sku_query}`" if sku_query else ""
    if not rows:
        return f"## {label} History{scope}\n\nNo history found."

    if agent == "classification":
        lines = [
            f"## Classification History{scope}",
            "",
            "| SKU | Tier | Priority | Age Bucket | Classified At |",
            "|---|---|---:|---|---|",
        ]
        for row in rows:
            lines.append(
                f"| {row.get('sku') or '—'} | {row.get('classification') or '—'} | {row.get('priority_score') or '—'} | {row.get('age_bucket') or '—'} | {row.get('classified_at') or '—'} |"
            )
        return "\n".join(lines)

    if agent == "strategy":
        lines = [
            f"## Strategy History{scope}",
            "",
            "| SKU | Strategy | Discount | Escalation/Urgency | Created At |",
            "|---|---|---|---|---|",
        ]
        for row in rows:
            lines.append(
                f"| {row.get('sku') or '—'} | {row.get('strategy_name') or '—'} | {row.get('discount_band') or '—'} | {row.get('escalation_or_urgency') or '—'} | {row.get('created_at') or '—'} |"
            )
        return "\n".join(lines)

    lines = [
        f"## Execution History{scope}",
        "",
        "| SKU | Platform | Listing Status | Timeline | Created At |",
        "|---|---|---|---|---|",
    ]
    for row in rows:
        lines.append(
            f"| {row.get('sku') or '—'} | {row.get('platform') or '—'} | {row.get('listing_status') or '—'} | {row.get('timeline') or '—'} | {row.get('created_at') or '—'} |"
        )
    return "\n".join(lines)


def get_agent_history(agent: str = "auto", sku_query: str | None = None, limit: int = 8) -> dict[str, Any]:
    history_limit = max(1, min(limit, 30))
    agent_name = (agent or "auto").lower()

    def _sku_params() -> tuple[str, list[Any]]:
        if not sku_query:
            return "", []
        return " AND sku ILIKE %s", [f"%{sku_query}%"]

    if agent_name in ("auto", "classification"):
        where_sku, sku_params = _sku_params()
        rows = run_query(
            f"""
            SELECT sku, classification, priority_score, age_bucket, classified_at
            FROM sku_classification
            WHERE 1=1 {where_sku}
            ORDER BY classified_at DESC
            LIMIT %s
            """,
            [*sku_params, history_limit],
        )
        if rows or agent_name == "classification":
            return {
                "agent": "classification",
                "query": sku_query,
                "rows": rows,
                "summary": _history_markdown("classification", rows, sku_query),
            }

    if agent_name in ("auto", "strategy"):
        where_sku, sku_params = _sku_params()
        rows = run_query(
            f"""
            SELECT sku, item_name, strategy AS strategy_name, discount_band,
                   COALESCE(escalation, urgency) AS escalation_or_urgency, created_at
            FROM sku_strategy
            WHERE 1=1 {where_sku}
            ORDER BY created_at DESC
            LIMIT %s
            """,
            [*sku_params, history_limit],
        )
        if rows or agent_name == "strategy":
            return {
                "agent": "strategy",
                "query": sku_query,
                "rows": rows,
                "summary": _history_markdown("strategy", rows, sku_query),
            }

    params = []
    sku_where = ""
    if sku_query:
        sku_where = " AND COALESCE(agent_response->'classification'->>'sku', '') ILIKE %s"
        params.append(f"%{sku_query}%")
    rows = run_query(
        f"""
        SELECT
          created_at,
          agent_response->'classification'->>'sku' AS sku,
          COALESCE(
            agent_response->'execution'->'marketplace_recommendation'->>'platform',
            agent_response->'execution'->'marketplace_engine'->>'primary_marketplace'
          ) AS platform,
          COALESCE(
            agent_response->'execution'->>'listing_status',
            agent_response->'execution'->'master_list_updates'->>'listing_status'
          ) AS listing_status,
          agent_response->'execution'->>'timeline' AS timeline
        FROM conversation_logs
        WHERE role = 'assistant'
          AND agent_response IS NOT NULL
          AND agent_response ? 'execution'
          {sku_where}
        ORDER BY created_at DESC
        LIMIT %s
        """,
        [*params, history_limit],
    )
    return {
        "agent": "execution",
        "query": sku_query,
        "rows": rows,
        "summary": _history_markdown("execution", rows, sku_query),
    }


def _save_strategy(classification: dict[str, Any], strategy: dict[str, Any]) -> None:
    """Persist a strategy result to the sku_strategy table. Non-critical — never raises."""
    try:
        sku = classification.get("sku") or classification.get("inventory_number") or ""
        item_name = classification.get("display_name") or classification.get("item_name") or ""
        dr = strategy.get("discount_range", {})
        discount_band = (
            strategy.get("discount_band")
            or strategy.get("new_discount_band")
            or (f"{dr.get('min_percent','')}-{dr.get('max_percent','')}%" if dr else None)
        )
        run_query(
            """INSERT INTO sku_strategy
               (sku, item_name, strategy, discount_band, urgency, escalation,
                expected_recovery, marketplaces, action_steps, reasoning, full_output)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            [
                sku,
                item_name,
                strategy.get("strategy") or strategy.get("new_assigned_strategy"),
                discount_band,
                strategy.get("urgency"),
                strategy.get("escalation"),
                strategy.get("expected_recovery_percent"),
                json.dumps(strategy.get("new_marketplaces") or strategy.get("marketplaces") or []),
                json.dumps(strategy.get("action_steps") or []),
                strategy.get("reasoning"),
                json.dumps(strategy),
            ],
            fetch=False,
        )
    except Exception:
        pass  # Non-critical — never fail the request over logging


def _build_disposal_reply(
    classification: dict[str, Any],
    strategy: dict[str, Any],
    execution: dict[str, Any],
) -> str:
    badge = {"DEAD": "🔴", "SLOW": "🟡", "FAST": "🟢", "CORE": "🔵"}.get(classification.get("classification", ""), "⚪")
    urg_badge = {"HIGH": "🔴", "MEDIUM": "🟡", "LOW": "🟢"}.get(strategy.get("urgency", ""), "")
    dr = strategy.get("discount_range", {})
    actions = "\n".join(f"{i + 1}. {s}" for i, s in enumerate(strategy.get("action_steps", [])))
    highlights = "\n".join(f"- {h}" for h in execution.get("listing_content", {}).get("highlights", []))

    return f"""## Disposal Analysis: {classification.get('display_name', classification.get('sku', 'Item'))}

### {badge} Classification: **{classification.get('classification')}**

| Field | Value |
|---|---|
| Priority Score | {classification.get('priority_score')}/10 |
| Units On Hand | {classification.get('on_hand_qty')} |
| Last Sale | {classification.get('last_sale_date')} |
| Age Bucket | {classification.get('age_bucket')} |
| Subsidiary | {classification.get('subsidiary', '—')} |

> {classification.get('reasoning', '')}

---

### Recommended Strategy: **{strategy.get('strategy')}** {urg_badge}

- **Discount Range:** {dr.get('min_percent')}% – {dr.get('max_percent')}%
- **Urgency:** {strategy.get('urgency')}
- **Expected Recovery:** {strategy.get('expected_recovery_percent')}%

> {strategy.get('reasoning', '')}

**Action Steps:**
{actions}

---

### Execution Plan

**Platform:** {execution.get('marketplace_recommendation', {}).get('platform', '—')}
**Timeline:** {execution.get('timeline', '—')}

**Listing Title:** {execution.get('listing_content', {}).get('title', '—')}
{highlights}

**Outreach Subject:** {execution.get('outreach_message', {}).get('subject', '—')}
"""


def _log_conversation(role: str, content: str, agent_response: dict | None = None) -> dict[str, Any] | None:
    try:
        rows = run_query(
            "INSERT INTO conversation_logs (role, content, agent_response) VALUES (%s, %s, %s) RETURNING *",
            [role, content, json.dumps(agent_response) if agent_response else None],
        )
        return rows[0] if rows else None
    except Exception:
        return None  # Non-critical — never fail the request over logging


def run_orchestrator(messages: list[dict[str, Any]], requesting_user: dict[str, Any] | None = None) -> dict[str, Any]:
    last_user_msg = next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
    user_log = _log_conversation("user", last_user_msg)
    allowed_divisions = agent_hub.user_divisions(requesting_user) if requesting_user else []

    history_request = _detect_history_request(last_user_msg)
    if history_request.get("is_history"):
        history_payload = get_agent_history(
            agent=history_request.get("agent") or "auto",
            sku_query=history_request.get("sku_query"),
            limit=10,
        )
        reply = history_payload.get("summary") or "No history found."
        log_payload = {
            "type": "history",
            "agent_history": history_payload,
        }
        assistant_log = _log_conversation("assistant", reply, log_payload)
        return {
            "type": "history",
            "reply": reply,
            "agent_history": history_payload,
            "saved_logs": {
                "user": user_log,
                "assistant": assistant_log,
            },
        }

    intent_data = _detect_intent(last_user_msg)
    sku = intent_data.get("sku")

    if intent_data.get("intent") == "DISPOSAL" and sku:
        classification = classify_sku(sku)

        access_denied = False
        if requesting_user is not None and "error" not in classification:
            # Prefer "subsidiary" (real division name) over "division" (may be an LLM-assigned
            # short code like "S01" in a different taxonomy than the user's authorized divisions).
            item_division = classification.get("subsidiary") or classification.get("division") or ""
            if not agent_hub.can_access_division(requesting_user, item_division):
                access_denied = True

        if "error" in classification or access_denied:
            reply = (
                f"**No item found** matching `{sku}` in the inventory database.\n\n"
                "Try using the exact item code or part of the display name."
            )
            assistant_log = _log_conversation("assistant", reply)
            return {
                "type": "general",
                "reply": reply,
                "saved_logs": {
                    "user": user_log,
                    "assistant": assistant_log,
                },
            }

        strategy = generate_strategy(classification)
        execution = generate_execution_plan(classification, strategy)
        responsibilities = build_responsibility_bundle(
            sku=sku,
            classification=classification,
            strategy=strategy,
            execution=execution,
        )
        reply = _build_disposal_reply(classification, strategy, execution)

        # Persist strategy result to sku_strategy table
        _save_strategy(classification, strategy)
        save_learning_event(classification, strategy, execution)

        result = {
            "type": "disposal",
            "reply": reply,
            "classification": classification,
            "strategy": strategy,
            "execution": execution,
            "responsibilities": responsibilities.get("responsibilities", {}),
        }
        assistant_log = _log_conversation("assistant", reply, result)
        result["saved_logs"] = {
            "user": user_log,
            "assistant": assistant_log,
        }
        return result

    # General chat path
    reply = _run_general_chat(messages, allowed_divisions)
    assistant_log = _log_conversation("assistant", reply)
    return {
        "type": "general",
        "reply": reply,
        "saved_logs": {
            "user": user_log,
            "assistant": assistant_log,
        },
    }
