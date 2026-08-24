"""
Execution Agent — Inventory Disposal AI Agent v4.0
Central orchestrator that turns classification + strategy decisions into
real-world actions: listings, outreach, tracking, and learning-DB feedback.

Public API
----------
generate_execution_plan(classification, strategy)
    Ad-hoc plan for a single SKU (backward-compatible).

run_execution_batch(master_list_skus)
    Full batch run for all SKUs that have a strategy but are not yet "Live".
    Returns the batch-level summary JSON required by the Master List.
"""
import json
from datetime import date
from typing import Any

try:
    from ..db import extract_json, get_llm_model, get_openai, run_query
except ImportError:
    from db import extract_json, get_llm_model, get_openai, run_query

# ---------------------------------------------------------------------------
# Marketplaces catalogue
# ---------------------------------------------------------------------------

MARKETPLACE_POOL = [
    "Abraa.com",
    "Tradeling",
    "Made-in-China.com",
    "Gulf Trader",
    "Direct B2B Portal",
    "Internal Transfer",
    "Export Marketplace",
    "Auction Platform",
]

# ---------------------------------------------------------------------------
# System prompt
# ---------------------------------------------------------------------------

_SYSTEM_PROMPT = """You are the EXECUTION AGENT of the Inventory Disposal AI Agent v4.0.

You are the central orchestrator that turns classification and strategy decisions into
real-world actions: listings, outreach, tracking, and learning-DB feedback.

EXECUTION FLOW (never skip any step):
1. Marketplace Engine   → select 1–3 optimal platforms + generate full listing content.
2. Customer Segmentation Engine → confirm or override target segment
   (EPC | Traders | Retail | Export | Institutional).
3. Lead Generation Engine → pull warm leads from history + generate cold leads + validate contacts.
4. Post listings and launch outreach.
5. Update Master List fields: listing_status, leads_count, days_listed, next_action.
6. Log every event (view | enquiry | order | no-response) to Continuous Learning DB.

STRICT RULES:
- All priority SKUs must be listed on 5+ marketplaces by end of Phase 2.
- Generate minimum 30 validated leads per priority SKU.
- Every action must update the performance matrix (marketplace-SKU-lead) for future recommendations.
- If zero activity for 14+ days → automatically escalate back to Strategy Agent.

OUTPUT: Return ONLY valid JSON — no markdown fences, no commentary."""


# ---------------------------------------------------------------------------
# Prompt builders
# ---------------------------------------------------------------------------

def _single_sku_user_prompt(
    classification: dict[str, Any],
    strategy: dict[str, Any],
    customers: list[dict],
    suppliers: list[dict],
) -> str:
    return f"""Generate a complete execution plan for the SKU below.

=== CLASSIFICATION ===
{json.dumps(classification, indent=2, default=str)}

=== STRATEGY ===
{json.dumps(strategy, indent=2, default=str)}

=== AVAILABLE CUSTOMERS (sample) ===
{json.dumps(customers, default=str)}

=== AVAILABLE SUPPLIERS (sample) ===
{json.dumps(suppliers, default=str)}

=== AVAILABLE MARKETPLACES ===
{json.dumps(MARKETPLACE_POOL)}

Return ONLY valid JSON matching this schema:
{{
  "sku": "<item code>",
  "marketplace_engine": {{
    "selected_platforms": ["<platform 1>", "<platform 2>"],
    "reasoning": "<why these platforms>"
  }},
  "listing_content": {{
    "title": "<product listing title>",
    "description": "<compelling description, 2–3 sentences>",
    "suggested_price": "<price string with discount applied>",
    "highlights": ["<key point 1>", "<key point 2>", "<key point 3>"]
  }},
  "customer_segmentation": {{
    "confirmed_segment": "EPC|Traders|Retail|Export|Institutional",
    "override_reason": "<reason if segment changed from strategy, else null>"
  }},
  "lead_generation": {{
    "warm_leads": ["<contact 1>", "<contact 2>"],
    "cold_lead_criteria": "<description of ideal cold-lead profile>",
    "validated_lead_target": 30
  }},
  "outreach_message": {{
    "subject": "<email subject line>",
    "body": "<professional outreach email body, 3–4 sentences>",
    "target_contact_type": "Customer|Supplier|Distributor"
  }},
  "master_list_updates": {{
    "listing_status": "Live|Pending|Scheduled",
    "leads_count": <number>,
    "days_listed": 0,
    "next_action": "<concrete next action>"
  }},
  "learning_db_event": {{
    "event_type": "listed|enquiry|order|no-response",
    "marketplace": "<platform>",
    "timestamp": "{date.today().isoformat()}"
  }},
  "escalation_trigger": "Strategy Agent|None",
  "timeline": "<suggested completion timeline>",
  "estimated_units_to_clear": <number>
}}"""


def _batch_user_prompt(
    skus_block: str,
    customers: list[dict],
    suppliers: list[dict],
) -> str:
    return f"""Execute the disposal batch for all SKUs below that have a strategy but are not yet Live.

=== AVAILABLE CUSTOMERS (sample) ===
{json.dumps(customers, default=str)}

=== AVAILABLE SUPPLIERS (sample) ===
{json.dumps(suppliers, default=str)}

=== AVAILABLE MARKETPLACES ===
{json.dumps(MARKETPLACE_POOL)}

=== SKU MASTER LIST (strategy assigned, not yet Live) ===
{skus_block}

Return ONLY valid JSON matching this schema:
{{
  "executed_skus": [
    {{
      "sku": "<item code>",
      "marketplace_engine": {{
        "selected_platforms": ["<platform 1>"],
        "reasoning": "<why>"
      }},
      "listing_content": {{
        "title": "<title>",
        "description": "<2–3 sentences>",
        "suggested_price": "<price string>",
        "highlights": ["<point 1>", "<point 2>"]
      }},
      "customer_segmentation": {{
        "confirmed_segment": "EPC|Traders|Retail|Export|Institutional",
        "override_reason": null
      }},
      "lead_generation": {{
        "warm_leads": [],
        "cold_lead_criteria": "<profile>",
        "validated_lead_target": 30
      }},
      "outreach_message": {{
        "subject": "<subject>",
        "body": "<body>",
        "target_contact_type": "Customer|Supplier|Distributor"
      }},
      "master_list_updates": {{
        "listing_status": "Live|Pending|Scheduled",
        "leads_count": 0,
        "days_listed": 0,
        "next_action": "<action>"
      }},
      "learning_db_event": {{
        "event_type": "listed",
        "marketplace": "<platform>",
        "timestamp": "{date.today().isoformat()}"
      }},
      "escalation_trigger": "Strategy Agent|None",
      "timeline": "<timeline>",
      "estimated_units_to_clear": 0
    }}
  ],
  "listings_created": <total number>,
  "leads_generated": <total number>,
  "aed_targeted_this_cycle": <total AED value>,
  "status_summary": "<e.g. 42 listings now Live | 18 enquiries received>",
  "next_actions": ["<action 1>", "<action 2>"]
}}"""


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def generate_execution_plan(
    classification: dict[str, Any],
    strategy: dict[str, Any],
) -> dict[str, Any]:
    """Ad-hoc execution plan for a single SKU (backward-compatible)."""
    customers = run_query(
        """
        SELECT customer_name, outlet_classification, email, phone, primary_contact
        FROM customer_data
        ORDER BY customer_name ASC
        LIMIT 5
        """
    ) or []
    suppliers = run_query(
        """
        SELECT supplier_name, supplier_email, supplier_phone
        FROM supplier_data
        ORDER BY supplier_name ASC
        LIMIT 5
        """
    ) or []

    resp = get_openai().chat.completions.create(
        model=get_llm_model(),
        messages=[
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user",   "content": _single_sku_user_prompt(
                classification, strategy, customers[:3], suppliers[:3]
            )},
        ],
        temperature=0.3,
    )
    result = extract_json(resp.choices[0].message.content)
    if not isinstance(result, dict):
      result = {}
    pricing = strategy.get("pricing_recommendation") if isinstance(strategy.get("pricing_recommendation"), dict) else {}
    list_price = pricing.get("recommended_list_price") or strategy.get("suggested_list_price")
    floor_price = pricing.get("floor_price") or strategy.get("floor_price")
    currency = pricing.get("currency") or "AED"
    result_listing = result.get("listing_content") if isinstance(result, dict) and isinstance(result.get("listing_content"), dict) else {}
    if list_price not in (None, ""):
      result_listing.setdefault(
        "suggested_price",
        f"{currency} {list_price} (floor {currency} {floor_price if floor_price not in (None, '') else 'N/A'})",
      )
    if list_price not in (None, "") or floor_price not in (None, ""):
      result_listing["pricing_recommendation"] = {
        "currency": currency,
        "recommended_list_price": list_price,
        "floor_price": floor_price,
        "review_status": pricing.get("review_status") or "PENDING_REVIEW",
      }
    result["listing_content"] = result_listing
    result["sample_customers"] = customers[:3]
    return result


def save_learning_event(
    classification: dict[str, Any],
    strategy: dict[str, Any],
    execution: dict[str, Any],
) -> None:
    """Persist this call's learning_db_event output to the learning_performance table.

    The system prompt above already tells the model to "Log every event ... to
    Continuous Learning DB" and generate a learning_db_event object on every response,
    but nothing previously wrote that object anywhere. Non-critical — never raises.
    """
    try:
        event = execution.get("learning_db_event") or {}
        sku = str(classification.get("sku") or classification.get("inventory_number") or "")
        strategy_name = str(strategy.get("strategy") or strategy.get("new_assigned_strategy") or "")
        marketplace = event.get("marketplace")
        if not marketplace:
            platforms = (execution.get("marketplace_engine") or {}).get("selected_platforms") or []
            marketplace = platforms[0] if platforms else None
        discount_applied = None
        discount_range = strategy.get("discount_range") or {}
        if discount_range:
            try:
                discount_applied = (
                    float(discount_range.get("min_percent") or 0) + float(discount_range.get("max_percent") or 0)
                ) / 2
            except (TypeError, ValueError):
                discount_applied = None
        run_query(
            """
            INSERT INTO learning_performance (sku, strategy, marketplace, discount_applied, result, notes)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            [
                sku,
                strategy_name,
                marketplace,
                discount_applied,
                str(event.get("event_type") or "listed"),
                str(execution.get("timeline") or ""),
            ],
            fetch=False,
        )
    except Exception:
        pass  # Non-critical — never fail the request over logging


def run_execution_batch(master_list_skus: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Full batch execution for all SKUs that have a strategy but are not yet Live.

    Parameters
    ----------
    master_list_skus : list of SKU dicts, each containing at minimum:
        - sku, classification_tier, new_assigned_strategy, total_cost,
          listing_status (should be non-"Live" to be included)

    Returns
    -------
    Batch-level summary dict as specified in the Execution Agent output schema.
    """
    pending = [s for s in master_list_skus if str(s.get("listing_status", "")).lower() != "live"]
    if not pending:
        return {
            "executed_skus": [],
            "listings_created": 0,
            "leads_generated": 0,
            "aed_targeted_this_cycle": 0,
            "status_summary": "No pending SKUs found.",
            "next_actions": [],
        }

    customers = run_query(
        """
        SELECT customer_name, outlet_classification, email, phone, primary_contact
        FROM customer_data
        ORDER BY customer_name ASC
        LIMIT 10
        """
    ) or []
    suppliers = run_query(
        """
        SELECT supplier_name, supplier_email, supplier_phone
        FROM supplier_data
        ORDER BY supplier_name ASC
        LIMIT 10
        """
    ) or []

    skus_block = json.dumps(pending, indent=2, default=str)

    resp = get_openai().chat.completions.create(
        model=get_llm_model(),
        messages=[
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user",   "content": _batch_user_prompt(
                skus_block, customers[:5], suppliers[:5]
            )},
        ],
        temperature=0.3,
    )
    result = extract_json(resp.choices[0].message.content)
    if not isinstance(result, dict):
        result = {}

    # Ensure required top-level keys are always present
    result.setdefault("executed_skus", [])
    result.setdefault("listings_created", len(result["executed_skus"]))
    result.setdefault("leads_generated", 0)
    result.setdefault("aed_targeted_this_cycle", 0)
    result.setdefault("status_summary", f"{result['listings_created']} listings processed.")
    result.setdefault("next_actions", [])
    return result
