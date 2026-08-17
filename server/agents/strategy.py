"""
Strategy Agent — inventory disposal brain.

This module turns SKU context into a concrete disposal strategy. It accepts the
current classification payload, enriches it with inventory/sales context when
possible, and returns a structured decision that the rest of the app can keep
consuming.

Primary output fields:
  - strategy
  - reason
  - confidence
  - risk

Compatibility fields are still emitted for the existing API and database writes.
"""

from __future__ import annotations

import json
import re
from typing import Any

try:
    from ..db import extract_json, get_llm_model, get_openai, run_query, safe_pg_date_expr
except ImportError:
    from db import extract_json, get_llm_model, get_openai, run_query, safe_pg_date_expr

_STRATEGY_OPTIONS = [
    "Direct Buyer",
    "Exporter",
    "Marketplace",
    "Auction",
    "Scrap",
    "Bundle",
    "Hold Inventory",
    "Internal Transfer",
    "Liquidation",
]

_LEGACY_STRATEGY_MAP = {
    "Direct Buyer": "Direct Sale",
    "Exporter": "Export Clearance",
    "Marketplace": "Marketplace Sale",
    "Auction": "Auction Clearance",
    "Scrap": "Scrap/Write-Off",
    "Bundle": "Bundling",
    "Hold Inventory": "Hold Inventory",
    "Internal Transfer": "Internal Transfer",
    "Liquidation": "Bulk Liquidation",
}

_TARGET_SEGMENT_MAP = {
    "Direct Buyer": "Direct Buyer",
    "Exporter": "Export",
    "Marketplace": "Marketplace",
    "Auction": "Auction",
    "Scrap": "Internal",
    "Bundle": "Mixed",
    "Hold Inventory": "Strategic",
    "Internal Transfer": "Internal Transfer",
    "Liquidation": "Liquidation",
}

_MARKETPLACE_MAP = {
    "Direct Buyer": ["Direct B2B Portal", "Internal CRM"],
    "Exporter": ["Export Marketplace", "Tradeling"],
    "Marketplace": ["Abraa.com", "Tradeling"],
    "Auction": ["Auction Platform"],
    "Scrap": ["Internal Write-Off"],
    "Bundle": ["Abraa.com", "Tradeling"],
    "Hold Inventory": ["Internal CRM"],
    "Internal Transfer": ["Internal Transfer"],
    "Liquidation": ["Abraa.com", "Auction Platform"],
}

_PRICING_STRATEGY_OPTIONS = [
    "discount_tiering",
    "bulk_lot",
    "clearance",
]

_CANONICAL_STRATEGIES = {
        "DIRECT_BUYER",
        "EXPORTER",
        "MARKETPLACE",
        "AUCTION",
        "SCRAP",
        "BUNDLE",
        "HOLD_INVENTORY",
        "INTERNAL_TRANSFER",
        "LIQUIDATION",
}

_TITLE_TO_CANONICAL = {
        "Direct Buyer": "DIRECT_BUYER",
        "Exporter": "EXPORTER",
        "Marketplace": "MARKETPLACE",
        "Auction": "AUCTION",
        "Scrap": "SCRAP",
        "Bundle": "BUNDLE",
        "Hold Inventory": "HOLD_INVENTORY",
        "Internal Transfer": "INTERNAL_TRANSFER",
        "Liquidation": "LIQUIDATION",
}

_CANONICAL_TO_TITLE = {v: k for k, v in _TITLE_TO_CANONICAL.items()}

_PROMPT_OUTPUT_TEMPLATE = {
        "primary_strategy": "",
        "secondary_strategies": [],
        "reason": "",
        "confidence_score": 0,
        "risk_level": "LOW | MEDIUM | HIGH",
        "risk_score": 0,
        "discount_band": {
            "min_pct": 0,
            "max_pct": 0,
        },
        "urgency": "LOW | MEDIUM | HIGH | CRITICAL",
        "escalation_target": "",
        "recommended_marketplaces": [],
        "target_segments": [],
        "next_actions": [],
        "approval_required": True,
        "missing_data": [],
        "warnings": [],
        "csv_row": {
            "sku_number": "",
            "product_description": "",
            "classification": "",
            "priority_score": 0,
            "primary_strategy": "",
            "confidence_score": 0,
            "risk_level": "",
            "risk_score": 0,
            "discount_min_pct": 0,
            "discount_max_pct": 0,
            "urgency": "",
            "approval_required": True,
            "escalation_target": "",
        },
        "pdf_report": {
            "title": "TPC FZE Inventory Disposal Strategy Report",
            "executive_summary": "",
            "sku_details": {},
            "classification_summary": "",
            "priority_summary": "",
            "recommended_strategy": "",
            "strategy_reasoning": "",
            "risk_assessment": "",
            "pricing_guidance": "",
            "recommended_marketplaces": [],
            "target_segments": [],
            "commercial_guardrails": [],
            "next_actions": [],
            "approval_status": "",
        },
}


def _parse_float(value: Any, default: float = 0.0) -> float:
    text = re.sub(r"[^0-9.\-]", "", str(value or "")).strip()
    if not text:
        return default
    try:
        return float(text)
    except ValueError:
        return default


def _parse_age_days(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip()
    if not text:
        return None
    match = re.search(r"(\d+(?:\.\d+)?)", text)
    if not match:
        return None
    return int(float(match.group(1)))


def _parse_percent_band(text: str) -> tuple[int, int]:
    nums = [int(round(_parse_float(match))) for match in re.findall(r"\d+(?:\.\d+)?", text or "")]
    if len(nums) >= 2:
        return min(nums[0], nums[1]), max(nums[0], nums[1])
    if len(nums) == 1:
        return nums[0], nums[0]
    return 0, 0


def _clamp_int(value: Any, low: int, high: int, default: int) -> int:
    try:
        n = int(round(float(value)))
    except (TypeError, ValueError):
        return default
    return max(low, min(high, n))


def _coerce_confidence_ratio(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    if n > 1.0:
        n = n / 100.0
    return max(0.0, min(1.0, n))


def _round_money(value: Any) -> float:
    return round(_parse_float(value), 2)


def _condition_multiplier(condition: str) -> float:
    text = (condition or "").lower()
    if any(token in text for token in ["damaged", "obsolete", "scrap", "write-off", "bad"]):
        return 0.72
    if any(token in text for token in ["slow", "aging", "old"]):
        return 0.86
    if any(token in text for token in ["new", "active", "good"]):
        return 1.0
    return 0.92


def _clearance_factor(age_days: int | None) -> float:
    if not isinstance(age_days, int):
        return 0.90
    if age_days >= 730:
        return 0.70
    if age_days >= 365:
        return 0.80
    if age_days >= 180:
        return 0.88
    return 0.95


def _safe_floor_from_cost(avg_cost: float) -> float:
    if avg_cost <= 0:
        return 0.0
    return _round_money(avg_cost * 0.82)


def _build_pricing_recommendation(
    inputs: dict[str, Any],
    strategy_name: str,
    discount_min: int,
    discount_max: int,
) -> dict[str, Any]:
    historical_unit_price = _parse_float(inputs.get("historical_unit_price"))
    comparable_unit_price = _parse_float(inputs.get("comparable_unit_price"))
    avg_cost = _parse_float(inputs.get("avg_cost"))
    on_hand = _parse_float(inputs.get("on_hand"))
    age_days = inputs.get("age_days")
    condition = str(inputs.get("condition") or "Unknown")

    anchors = [v for v in [historical_unit_price, comparable_unit_price, avg_cost] if v > 0]
    baseline = sum(anchors) / len(anchors) if anchors else 0.0
    if baseline <= 0:
        baseline = avg_cost

    condition_factor = _condition_multiplier(condition)
    discount_mid_factor = 1.0 - ((discount_min + discount_max) / 200.0)
    weighted_base = baseline * condition_factor * discount_mid_factor

    discount_tier_price = max(_safe_floor_from_cost(avg_cost), _round_money(weighted_base))
    bulk_lot_price = max(_safe_floor_from_cost(avg_cost), _round_money(discount_tier_price * (0.88 if on_hand >= 50 else 0.93)))
    clearance_price = max(_safe_floor_from_cost(avg_cost), _round_money(discount_tier_price * _clearance_factor(age_days)))

    floor_anchor = _safe_floor_from_cost(avg_cost)
    floor_discount_tier = max(0.0, _round_money(discount_tier_price * 0.90), floor_anchor)
    floor_bulk_lot = max(0.0, _round_money(bulk_lot_price * 0.90), floor_anchor)
    floor_clearance = max(0.0, _round_money(clearance_price * 0.90), floor_anchor)

    strategy_key = (strategy_name or "").strip().lower()
    selected_strategy = "discount_tiering"
    if strategy_key in {"liquidation", "scrap", "auction"}:
        selected_strategy = "clearance"
    elif strategy_key in {"bundle", "exporter"} or on_hand >= 75:
        selected_strategy = "bulk_lot"

    strategy_map = {
        "discount_tiering": {
            "name": "Discount Tiering",
            "recommended_list_price": discount_tier_price,
            "floor_price": floor_discount_tier,
            "tiers": [
                {"quantity_min": 1, "discount_pct": discount_min},
                {"quantity_min": 10, "discount_pct": min(100, discount_min + 5)},
                {"quantity_min": 25, "discount_pct": min(100, discount_max)},
            ],
        },
        "bulk_lot": {
            "name": "Bulk Lot",
            "recommended_list_price": bulk_lot_price,
            "floor_price": floor_bulk_lot,
            "lot_size_hint": max(10, int(round(on_hand * 0.15))) if on_hand > 0 else 10,
            "bulk_discount_pct": min(100, discount_max + 8),
        },
        "clearance": {
            "name": "Clearance",
            "recommended_list_price": clearance_price,
            "floor_price": floor_clearance,
            "clearance_window_days": 14 if isinstance(age_days, int) and age_days >= 365 else 21,
            "markdown_pct": min(100, discount_max + 12),
        },
    }

    selected_block = strategy_map[selected_strategy]
    return {
        "currency": "AED",
        "review_required": True,
        "review_status": "PENDING_REVIEW",
        "selected_strategy": selected_strategy,
        "recommended_list_price": selected_block["recommended_list_price"],
        "floor_price": selected_block["floor_price"],
        "historical_reference_price": _round_money(historical_unit_price),
        "comparable_reference_price": _round_money(comparable_unit_price),
        "cost_reference_price": _round_money(avg_cost),
        "basis": {
            "age_days": age_days,
            "condition": condition,
            "discount_range_percent": {"min": discount_min, "max": discount_max},
            "quantity_on_hand": _round_money(on_hand),
        },
        "strategies": strategy_map,
    }


def _to_canonical_strategy(value: Any, default_value: str = "MARKETPLACE") -> str:
    raw = str(value or "").strip()
    if not raw:
        return default_value
    upper = raw.upper()
    if upper in _CANONICAL_STRATEGIES:
        return upper

    title_normalized = " ".join(part.capitalize() for part in re.split(r"[_\s]+", raw) if part)
    if title_normalized in _TITLE_TO_CANONICAL:
        return _TITLE_TO_CANONICAL[title_normalized]
    return default_value


def _safe_list_strings(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _required_input_gaps(payload: dict[str, Any], inputs: dict[str, Any]) -> list[str]:
    missing: list[str] = []
    checks = {
        "demand_signal": inputs.get("demand"),
        "stock_condition": inputs.get("condition"),
        "age_days": inputs.get("age_days"),
        "market_trend": inputs.get("market_trend"),
        "storage_cost": inputs.get("storage_cost"),
        "margin": inputs.get("margin"),
        "competitor_demand": inputs.get("competitor_demand"),
        "customer_history": inputs.get("customer_history"),
        "available_quantity": inputs.get("on_hand"),
        "classification": payload.get("classification_tier"),
        "priority_score": payload.get("priority_score"),
    }
    for key, value in checks.items():
        if value in (None, "", [], {}):
            missing.append(key)
    return missing


def _strategy_prompt(payload: dict[str, Any], inputs: dict[str, Any]) -> tuple[str, str]:
    system_prompt = """You are the TPC FZE Inventory Disposal Strategy Agent.

Analyze the verified SKU data and recommend one disposal strategy using only these allowed values:

DIRECT_BUYER, EXPORTER, MARKETPLACE, AUCTION, SCRAP, BUNDLE, HOLD_INVENTORY, INTERNAL_TRANSFER, LIQUIDATION.

Consider:
- Demand signal
- Stock condition
- Age in days
- Market trend
- Storage cost
- Margin
- Competitor demand
- Customer history
- Available quantity
- Classification
- Priority score

Rules:
- Do not invent buyers, prices, demand, approvals, stock condition, or availability.
- Default commercial term is EXW Dubai or EXW Jebel Ali.
- Do not recommend releasing goods before payment confirmation.
- Pricing below cost requires Division Head and Finance approval.
- Export sales require advance payment or confirmed LC unless otherwise approved.
- SCRAP, AUCTION, and LIQUIDATION always require human approval.
- If important data is missing or confidence is below 0.70, require manual review.

Return valid JSON only.

The output must include data suitable for:
1. Saving to PostgreSQL.
2. Generating a downloadable CSV report.
3. Generating a professional downloadable PDF report.
"""

    verified_data = {
        "sku": payload.get("sku") or payload.get("inventory_number") or payload.get("item") or inputs.get("sku"),
        "display_name": payload.get("display_name") or payload.get("item_name") or inputs.get("display_name"),
        "classification_tier": payload.get("classification_tier"),
        "priority_score": payload.get("priority_score"),
        "demand_signal": inputs.get("demand"),
        "stock_condition": inputs.get("condition"),
        "age_days": inputs.get("age_days"),
        "market_trend": inputs.get("market_trend"),
        "storage_cost": inputs.get("storage_cost"),
        "margin": inputs.get("margin"),
        "competitor_demand": inputs.get("competitor_demand"),
        "customer_history": inputs.get("customer_history"),
        "available_quantity": inputs.get("on_hand"),
        "historical_sales": inputs.get("historical_sales"),
        "subsidiary": inputs.get("subsidiary"),
    }

    user_prompt = (
        "Use this exact JSON structure and return JSON only:\n"
        f"{json.dumps(_PROMPT_OUTPUT_TEMPLATE, ensure_ascii=True)}\n\n"
        "For the PDF, format the report with these sections:\n"
        "Title\nSKU Details\nClassification and Priority\nRecommended Strategy\nReasoning\n"
        "Risk Assessment\nDiscount Band\nRecommended Marketplaces\nTarget Buyer Segments\n"
        "Commercial Guardrails\nNext Actions\nApproval Requirement\n\n"
        "Verified SKU data:\n"
        f"{json.dumps(verified_data, ensure_ascii=True)}"
    )
    return system_prompt, user_prompt


def _build_structured_strategy_with_prompt(payload: dict[str, Any], inputs: dict[str, Any], base: dict[str, Any]) -> dict[str, Any]:
    missing_data = _required_input_gaps(payload, inputs)

    system_prompt, user_prompt = _strategy_prompt(payload, inputs)
    response = get_openai().chat.completions.create(
        model=get_llm_model(),
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.1,
    )
    parsed = extract_json(response.choices[0].message.content)
    if isinstance(parsed, list):
        parsed = parsed[0] if parsed else {}
    if not isinstance(parsed, dict):
        parsed = {}

    fallback_canonical = _to_canonical_strategy(base.get("strategy"), "MARKETPLACE")
    primary_strategy = _to_canonical_strategy(parsed.get("primary_strategy"), fallback_canonical)
    secondary_strategies = [
        _to_canonical_strategy(item, "MARKETPLACE")
        for item in _safe_list_strings(parsed.get("secondary_strategies"))
    ]

    confidence_ratio = _coerce_confidence_ratio(parsed.get("confidence_score"), (base.get("confidence") or 0) / 100.0)
    risk_level = str(parsed.get("risk_level") or base.get("risk") or "MEDIUM").upper()
    if risk_level not in {"LOW", "MEDIUM", "HIGH"}:
        risk_level = "MEDIUM"
    risk_score = _clamp_int(parsed.get("risk_score"), 0, 100, int(base.get("risk_score") or 50))

    discount_band = parsed.get("discount_band") if isinstance(parsed.get("discount_band"), dict) else {}
    min_pct = _clamp_int(discount_band.get("min_pct"), 0, 100, int((base.get("discount_range") or {}).get("min_percent") or 0))
    max_pct = _clamp_int(discount_band.get("max_pct"), 0, 100, int((base.get("discount_range") or {}).get("max_percent") or 0))
    if min_pct > max_pct:
        min_pct, max_pct = max_pct, min_pct

    urgency = str(parsed.get("urgency") or base.get("urgency") or "MEDIUM").upper()
    if urgency not in {"LOW", "MEDIUM", "HIGH", "CRITICAL"}:
        urgency = "MEDIUM"

    escalation_target = str(parsed.get("escalation_target") or base.get("escalation") or "Sales Manager").strip() or "Sales Manager"
    reason = str(parsed.get("reason") or base.get("reason") or "Strategy selected based on available demand and risk signals.").strip()
    recommended_marketplaces = _safe_list_strings(parsed.get("recommended_marketplaces")) or list(base.get("new_marketplaces") or [])
    target_segments = _safe_list_strings(parsed.get("target_segments"))
    next_actions = _safe_list_strings(parsed.get("next_actions")) or list(base.get("action_steps") or [])

    warnings = _safe_list_strings(parsed.get("warnings"))
    if confidence_ratio < 0.70 or missing_data:
        if "Manual review required due to missing inputs or low confidence." not in warnings:
            warnings.append("Manual review required due to missing inputs or low confidence.")

    approval_required = bool(parsed.get("approval_required", False))
    if primary_strategy in {"SCRAP", "AUCTION", "LIQUIDATION"}:
        approval_required = True
    if confidence_ratio < 0.70 or missing_data:
        approval_required = True

    csv_row = parsed.get("csv_row") if isinstance(parsed.get("csv_row"), dict) else {}
    csv_row_out = {
        "sku_number": str(csv_row.get("sku_number") or payload.get("sku") or payload.get("inventory_number") or payload.get("item") or inputs.get("sku") or ""),
        "product_description": str(csv_row.get("product_description") or payload.get("display_name") or payload.get("item_name") or inputs.get("display_name") or ""),
        "classification": str(csv_row.get("classification") or payload.get("classification_tier") or ""),
        "priority_score": float(csv_row.get("priority_score") or payload.get("priority_score") or 0),
        "primary_strategy": primary_strategy,
        "confidence_score": round(confidence_ratio, 4),
        "risk_level": risk_level,
        "risk_score": risk_score,
        "discount_min_pct": min_pct,
        "discount_max_pct": max_pct,
        "urgency": urgency,
        "approval_required": approval_required,
        "escalation_target": escalation_target,
    }

    pdf_report = parsed.get("pdf_report") if isinstance(parsed.get("pdf_report"), dict) else {}
    pdf_report_out = {
        "title": str(pdf_report.get("title") or "TPC FZE Inventory Disposal Strategy Report"),
        "executive_summary": str(pdf_report.get("executive_summary") or reason),
        "sku_details": pdf_report.get("sku_details") if isinstance(pdf_report.get("sku_details"), dict) else {
            "sku": csv_row_out["sku_number"],
            "product_description": csv_row_out["product_description"],
            "subsidiary": inputs.get("subsidiary"),
            "available_quantity": inputs.get("on_hand"),
        },
        "classification_summary": str(pdf_report.get("classification_summary") or f"Classification: {csv_row_out['classification'] or 'Unknown'}"),
        "priority_summary": str(pdf_report.get("priority_summary") or f"Priority score: {csv_row_out['priority_score']}"),
        "recommended_strategy": str(pdf_report.get("recommended_strategy") or primary_strategy),
        "strategy_reasoning": str(pdf_report.get("strategy_reasoning") or reason),
        "risk_assessment": str(pdf_report.get("risk_assessment") or f"Risk level {risk_level} with score {risk_score}."),
        "pricing_guidance": str(pdf_report.get("pricing_guidance") or "Pricing below cost requires Division Head and Finance approval."),
        "recommended_marketplaces": _safe_list_strings(pdf_report.get("recommended_marketplaces")) or recommended_marketplaces,
        "target_segments": _safe_list_strings(pdf_report.get("target_segments")) or target_segments,
        "commercial_guardrails": _safe_list_strings(pdf_report.get("commercial_guardrails")) or [
            "Default commercial term is EXW Dubai or EXW Jebel Ali.",
            "Do not release goods before payment confirmation.",
            "Export sales require advance payment or confirmed LC unless otherwise approved.",
        ],
        "next_actions": _safe_list_strings(pdf_report.get("next_actions")) or next_actions,
        "approval_status": str(pdf_report.get("approval_status") or ("Approval required" if approval_required else "No special approval required")),
    }

    return {
        "primary_strategy": primary_strategy,
        "secondary_strategies": secondary_strategies,
        "reason": reason,
        "confidence_score": round(confidence_ratio, 4),
        "risk_level": risk_level,
        "risk_score": risk_score,
        "discount_band": {
            "min_pct": min_pct,
            "max_pct": max_pct,
        },
        "urgency": urgency,
        "escalation_target": escalation_target,
        "recommended_marketplaces": recommended_marketplaces,
        "target_segments": target_segments,
        "next_actions": next_actions,
        "approval_required": approval_required,
        "missing_data": list(sorted(set(missing_data + _safe_list_strings(parsed.get("missing_data"))))),
        "warnings": warnings,
        "csv_row": csv_row_out,
        "pdf_report": pdf_report_out,
    }


def _merge_prompt_and_legacy(prompt_out: dict[str, Any], base: dict[str, Any], payload: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    canonical = _to_canonical_strategy(prompt_out.get("primary_strategy"), _to_canonical_strategy(base.get("strategy")))
    title_strategy = _CANONICAL_TO_TITLE.get(canonical, "Marketplace")
    confidence_ratio = _coerce_confidence_ratio(prompt_out.get("confidence_score"), 0.0)
    risk_level = str(prompt_out.get("risk_level") or "MEDIUM").upper()
    risk_title = risk_level.capitalize()
    min_pct = _clamp_int((prompt_out.get("discount_band") or {}).get("min_pct"), 0, 100, 0)
    max_pct = _clamp_int((prompt_out.get("discount_band") or {}).get("max_pct"), 0, 100, 0)
    if min_pct > max_pct:
        min_pct, max_pct = max_pct, min_pct

    out = dict(base)
    out.update(prompt_out)
    out.update({
        "sku": inputs.get("sku") or payload.get("sku") or payload.get("inventory_number") or payload.get("item") or "",
        "item_name": inputs.get("display_name") or payload.get("display_name") or payload.get("item_name") or "",
        "strategy": title_strategy,
        "Strategy": title_strategy,
        "reason": str(prompt_out.get("reason") or base.get("reason") or ""),
        "Reason": str(prompt_out.get("reason") or base.get("reason") or ""),
        "confidence": _clamp_int(round(confidence_ratio * 100), 0, 100, int(base.get("confidence") or 0)),
        "Confidence": _clamp_int(round(confidence_ratio * 100), 0, 100, int(base.get("confidence") or 0)),
        "risk": risk_title,
        "Risk": risk_title,
        "risk_score": _clamp_int(prompt_out.get("risk_score"), 0, 100, int(base.get("risk_score") or 0)),
        "new_assigned_strategy": title_strategy,
        "legacy_assigned_strategy": _LEGACY_STRATEGY_MAP.get(title_strategy, "Marketplace Sale"),
        "new_target_segment": (prompt_out.get("target_segments") or [base.get("new_target_segment") or _TARGET_SEGMENT_MAP.get(title_strategy, "Marketplace")])[0],
        "new_marketplaces": prompt_out.get("recommended_marketplaces") or base.get("new_marketplaces") or _MARKETPLACE_MAP.get(title_strategy, []),
        "marketplaces": prompt_out.get("recommended_marketplaces") or base.get("marketplaces") or _MARKETPLACE_MAP.get(title_strategy, []),
        "discount_band": f"{min_pct}-{max_pct}%",
        "new_discount_band": f"{min_pct}-{max_pct}%",
        "discount_range": {
            "min_percent": min_pct,
            "max_percent": max_pct,
        },
        "urgency": str(prompt_out.get("urgency") or "MEDIUM").capitalize(),
        "escalation": str(prompt_out.get("escalation_target") or base.get("escalation") or "Sales Manager"),
        "action_steps": prompt_out.get("next_actions") or base.get("action_steps") or [],
        "next_action": (prompt_out.get("next_actions") or [base.get("next_action") or "Manual review required."])[0],
        "approval_required": bool(prompt_out.get("approval_required")),
    })
    out["available_pricing_strategies"] = list(_PRICING_STRATEGY_OPTIONS)
    out["pricing_recommendation"] = _build_pricing_recommendation(
        inputs=inputs,
        strategy_name=title_strategy,
        discount_min=min_pct,
        discount_max=max_pct,
    )
    out["suggested_list_price"] = out["pricing_recommendation"]["recommended_list_price"]
    out["floor_price"] = out["pricing_recommendation"]["floor_price"]
    return out


def _coalesce(*values: Any, default: Any = None) -> Any:
    for value in values:
        if value not in (None, "", [], {}):
            return value
    return default


def _fetch_inventory_context(payload: dict[str, Any]) -> dict[str, Any]:
    sku = str(
        _coalesce(
            payload.get("sku"),
            payload.get("inventory_number"),
            payload.get("item"),
            payload.get("display_name"),
            payload.get("item_name"),
            default="",
        )
    ).strip()
    if not sku:
        return {}

    inventory_rows = run_query(
        """
        SELECT inventory_number, item, display_name, location, subsidiary,
               status, sum_on_hand, avg_cost, total_cost,
               product_category, product_segment
        FROM inventory_data
        WHERE item = %s OR inventory_number = %s OR display_name ILIKE %s
        ORDER BY item ASC
        LIMIT 1
        """,
        [sku, sku, f"%{sku}%"],
    )
    inventory = inventory_rows[0] if inventory_rows else {}

    sales_date_expr = safe_pg_date_expr("sales_date")
    sales_rows = run_query(
        f"""
        WITH sales_source AS (
            SELECT
                {sales_date_expr} AS parsed_sales_date,
                qty,
                amount
            FROM sales_data
            WHERE item ILIKE %s
        )
        SELECT
            COUNT(*) AS transaction_count,
            SUM(
                CASE
                    WHEN parsed_sales_date >= CURRENT_DATE - INTERVAL '90 days'
                    THEN COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(qty,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC
                    ELSE 0
                END
            ) AS qty_90,
            SUM(
                CASE
                    WHEN parsed_sales_date >= CURRENT_DATE - INTERVAL '365 days'
                    THEN COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(qty,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC
                    ELSE 0
                END
            ) AS qty_365,
            SUM(
                COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(qty,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC
            ) AS qty_total,
            SUM(
                COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(amount,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC
            ) AS amount_total,
            MAX(parsed_sales_date) AS last_sale_date
        FROM sales_source
        """,
        [f"%{sku}%"],
    )
    sales = sales_rows[0] if sales_rows else {}

    comparables_rows = []
    product_category = inventory.get("product_category")
    product_segment = inventory.get("product_segment")
    if product_category or product_segment:
        comparables_rows = run_query(
            """
            SELECT AVG(NULLIF(REGEXP_REPLACE(COALESCE(avg_cost::text, '0'), '[^0-9.]', '', 'g'), '')::NUMERIC) AS comparable_avg_cost
            FROM inventory_data
            WHERE (
                (product_category = %s AND %s IS NOT NULL)
                OR (product_segment = %s AND %s IS NOT NULL)
            )
              AND item <> %s
            """,
            [product_category, product_category, product_segment, product_segment, inventory.get("item") or sku],
        )
    comparables = comparables_rows[0] if comparables_rows else {}

    return {
        "inventory": inventory,
        "sales": sales,
        "comparables": comparables,
    }


def _normalise_inputs(payload: dict[str, Any]) -> dict[str, Any]:
    context = _fetch_inventory_context(payload)
    inventory = context.get("inventory") or {}
    sales = context.get("sales") or {}
    comparables = context.get("comparables") or {}
    metrics = payload.get("metrics") or {}

    qty_90 = _parse_float(_coalesce(sales.get("qty_90"), metrics.get("qty_90"), payload.get("qty_90")))
    qty_365 = _parse_float(_coalesce(sales.get("qty_365"), metrics.get("qty_365"), payload.get("qty_365")))
    qty_total = _parse_float(_coalesce(sales.get("qty_total"), metrics.get("qty_total"), payload.get("qty_total")))
    amount_total = _parse_float(_coalesce(sales.get("amount_total"), metrics.get("amount_total"), payload.get("amount_total")))
    last_sale_date = _coalesce(sales.get("last_sale_date"), metrics.get("last_sale_date"), payload.get("last_sale_date"))
    transaction_count = int(_parse_float(_coalesce(sales.get("transaction_count"), metrics.get("transaction_count"), payload.get("transaction_count"))))

    age_value = _coalesce(payload.get("age_days"), metrics.get("age_days"), payload.get("age"), payload.get("age_bucket"))
    parsed_age_days = _parse_age_days(age_value)

    demand = _coalesce(payload.get("demand"), payload.get("demand_signal"))
    if not demand:
        if qty_90 >= 20:
            demand = "High"
        elif qty_90 >= 5:
            demand = "Medium"
        elif qty_365 > 0:
            demand = "Low"
        else:
            demand = "None"

    if qty_90 > qty_365 * 0.75 and qty_90 > 0:
        market_trend = "Rising"
    elif qty_90 < qty_365 * 0.25 and qty_365 > 0:
        market_trend = "Declining"
    elif qty_365 > 0:
        market_trend = "Stable"
    else:
        market_trend = "Unknown"

    avg_cost = _parse_float(_coalesce(inventory.get("avg_cost"), payload.get("avg_cost"), metrics.get("avg_cost")))
    historical_unit_price = _parse_float(payload.get("historical_unit_price"))
    if historical_unit_price <= 0 and qty_total > 0 and amount_total > 0:
        historical_unit_price = _round_money(amount_total / qty_total)
    comparable_unit_price = _parse_float(
        _coalesce(
            payload.get("comparable_unit_price"),
            comparables.get("comparable_avg_cost"),
            metrics.get("comparable_avg_cost"),
        )
    )
    total_cost = _parse_float(_coalesce(inventory.get("total_cost"), payload.get("total_cost"), metrics.get("value_at_risk")))
    on_hand = _parse_float(_coalesce(inventory.get("sum_on_hand"), payload.get("on_hand"), metrics.get("on_hand")))
    location = _coalesce(payload.get("warehouse_location"), inventory.get("location"), default="Unknown")
    subsidiary = _coalesce(payload.get("subsidiary"), inventory.get("subsidiary"), default="Unknown")

    margin_value = _coalesce(
        payload.get("margin"),
        payload.get("margin_pct"),
        payload.get("gross_margin_pct"),
        metrics.get("gross_margin_pct"),
    )
    margin_pct_value: float | None = None
    if margin_value not in (None, ""):
        margin_pct_value = _parse_float(margin_value)
    elif amount_total > 0 and avg_cost > 0 and qty_total > 0:
        average_selling_price = amount_total / qty_total
        if average_selling_price > 0:
            margin_pct_value = round(((average_selling_price - avg_cost) / average_selling_price) * 100, 2)

    storage_cost = _coalesce(payload.get("storage_cost"), payload.get("holding_cost"), total_cost)
    storage_cost_value = _parse_float(storage_cost)

    moq = _coalesce(payload.get("moq"), payload.get("minimum_order_qty"), payload.get("min_order_qty"))
    moq_value = _parse_float(moq) if moq not in (None, "") else None

    customer_history = _coalesce(payload.get("customer_history"), payload.get("buyer_history"), payload.get("repeat_buyers"))
    competitor_demand = _coalesce(payload.get("competitor_demand"), payload.get("competitor_demand_score"))

    condition = _coalesce(
        payload.get("condition"),
        payload.get("status"),
        payload.get("classification_tier"),
        payload.get("tier"),
        inventory.get("status"),
        default="Unknown",
    )

    return {
        "sku": _coalesce(payload.get("sku"), payload.get("inventory_number"), payload.get("item"), inventory.get("item"), default=""),
        "display_name": _coalesce(payload.get("display_name"), payload.get("item_name"), inventory.get("display_name"), default=""),
        "historical_sales": {
            "qty_90": qty_90,
            "qty_365": qty_365,
            "qty_total": qty_total,
            "amount_total": amount_total,
            "last_sale_date": last_sale_date,
            "transaction_count": transaction_count,
        },
        "demand": str(demand),
        "condition": str(condition),
        "age_days": parsed_age_days,
        "market_trend": market_trend,
        "warehouse_location": str(location),
        "margin": margin_pct_value,
        "moq": moq_value,
        "storage_cost": storage_cost_value,
        "customer_history": customer_history,
        "competitor_demand": competitor_demand,
        "subsidiary": str(subsidiary),
        "on_hand": on_hand,
        "avg_cost": avg_cost,
        "historical_unit_price": historical_unit_price,
        "comparable_unit_price": comparable_unit_price,
        "raw_payload": payload,
    }


def _risk_score(inputs: dict[str, Any]) -> tuple[str, int]:
    score = 0
    age_days = inputs.get("age_days")
    demand = str(inputs.get("demand") or "").lower()
    condition = str(inputs.get("condition") or "").lower()
    storage_cost = _parse_float(inputs.get("storage_cost"))
    margin = inputs.get("margin")

    if isinstance(age_days, int):
        if age_days >= 731:
            score += 45
        elif age_days >= 366:
            score += 30
        elif age_days >= 181:
            score += 18

    if demand in {"none", "low", "declining"}:
        score += 25
    elif demand == "medium":
        score += 10

    if any(token in condition for token in ["damaged", "obsolete", "scrap", "dead", "write-off"]):
        score += 35
    elif any(token in condition for token in ["slow", "aging"]):
        score += 15

    if storage_cost >= 100000:
        score += 10
    elif storage_cost >= 25000:
        score += 5

    if isinstance(margin, (int, float)) and margin >= 35:
        score -= 10
    elif isinstance(margin, (int, float)) and margin <= 10:
        score += 10

    score = max(0, min(score, 100))
    if score >= 65:
        return "High", score
    if score >= 35:
        return "Medium", score
    return "Low", score


def _choose_strategy(inputs: dict[str, Any]) -> dict[str, Any]:
    demand = str(inputs.get("demand") or "").lower()
    condition = str(inputs.get("condition") or "").lower()
    market_trend = str(inputs.get("market_trend") or "").lower()
    location = str(inputs.get("warehouse_location") or "").lower()
    margin = inputs.get("margin")
    age_days = inputs.get("age_days")
    competitor_demand = str(inputs.get("competitor_demand") or "").lower()
    customer_history = str(inputs.get("customer_history") or "").lower()
    on_hand = _parse_float(inputs.get("on_hand"))
    storage_cost = _parse_float(inputs.get("storage_cost"))
    raw_payload = inputs.get("raw_payload") if isinstance(inputs.get("raw_payload"), dict) else {}

    if any(token in condition for token in ["damaged", "obsolete", "scrap", "write-off"]):
        strategy = "Scrap"
        reason = "Condition signals make recovery unlikely, so the item should be written off or scrapped."
    elif any(token in raw_payload for token in ["target_location", "transfer_to", "internal_transfer"]):
        strategy = "Internal Transfer"
        reason = "The payload indicates an internal move is needed before external disposal."
    elif ("transfer" in location or "warehouse" in location) and demand in {"none", "low"} and on_hand > 0:
        strategy = "Internal Transfer"
        reason = "Stock can be rebalanced internally before discounting externally."
    elif isinstance(age_days, int) and age_days >= 731 and demand in {"none", "low"}:
        strategy = "Scrap" if storage_cost >= 50000 or any(token in condition for token in ["bad", "poor"]) else "Liquidation"
        reason = "The item is very old with weak demand, so the model prioritises cash recovery or disposal."
    elif (isinstance(age_days, int) and age_days >= 366 and demand in {"low", "medium"}) or storage_cost >= 25000:
        if competitor_demand in {"high", "rising", "strong"} or market_trend == "rising":
            strategy = "Exporter"
            reason = "Age and demand patterns favour a cross-border channel where demand is stronger."
        elif on_hand > 1 and "bundle" not in condition:
            strategy = "Bundle"
            reason = "The SKU is slow-moving but still saleable, so bundling can improve conversion."
        else:
            strategy = "Liquidation"
            reason = "The item is aging and holding cost is material, so liquidation is the fastest recovery path."
    elif demand in {"high", "medium"} and (market_trend in {"rising", "stable"} or (isinstance(margin, (int, float)) and margin >= 20)):
        if "repeat" in customer_history or "direct" in customer_history:
            strategy = "Direct Buyer"
            reason = "Existing customer history supports a direct buyer push with less channel friction."
        else:
            strategy = "Marketplace"
            reason = "The SKU has healthy demand and can move efficiently through active marketplace listings."
    elif competitor_demand in {"high", "rising", "strong"} and demand in {"low", "medium"}:
        strategy = "Exporter"
        reason = "External demand appears stronger than internal demand, so export channels are preferred."
    elif demand == "medium" and on_hand > 1:
        strategy = "Bundle"
        reason = "The item is still saleable, and bundling improves conversion for moderate demand stock."
    elif isinstance(age_days, int) and age_days >= 181 and demand == "low":
        strategy = "Auction"
        reason = "The SKU is aging with limited pull, so auction recovery is more practical than holding."
    elif isinstance(margin, (int, float)) and margin >= 35 and demand in {"low", "medium"}:
        strategy = "Hold Inventory"
        reason = "Margin is strong enough to justify patience while demand improves."
    else:
        strategy = "Marketplace"
        reason = "The SKU still has enough commercial potential to stay in active selling channels."

    return {
        "strategy": strategy,
        "reason": reason,
    }


def _confidence_score(inputs: dict[str, Any], strategy: str) -> int:
    score = 50
    demand = str(inputs.get("demand") or "").lower()
    condition = str(inputs.get("condition") or "").lower()
    age_days = inputs.get("age_days")
    margin = inputs.get("margin")

    if demand in {"high", "low", "none"}:
        score += 12
    if condition not in {"", "unknown"}:
        score += 10
    if isinstance(age_days, int):
        score += 10
    if isinstance(margin, (int, float)):
        score += 8
    if strategy in {"Scrap", "Internal Transfer", "Hold Inventory"}:
        score += 5
    if strategy == "Marketplace" and demand == "medium":
        score += 5
    if strategy == "Auction" and demand in {"none", "low"}:
        score += 8
    return max(30, min(score, 98))


def _discount_band(strategy: str, inputs: dict[str, Any]) -> str:
    age_days = inputs.get("age_days")
    demand = str(inputs.get("demand") or "").lower()
    if strategy == "Hold Inventory":
        return "0-10%"
    if strategy == "Direct Buyer":
        return "0-15%"
    if strategy == "Internal Transfer":
        return "0-5%"
    if strategy == "Marketplace":
        return "10-25%"
    if strategy == "Exporter":
        return "15-35%"
    if strategy == "Bundle":
        return "20-40%"
    if strategy == "Auction":
        return "35-60%"
    if strategy == "Liquidation":
        return "40-70%"
    if strategy == "Scrap":
        return "80-100%"
    if isinstance(age_days, int) and age_days >= 731 and demand in {"none", "low"}:
        return "40-70%"
    return "10-30%"


def _urgency_and_escalation(strategy: str, risk: str, inputs: dict[str, Any]) -> tuple[str, str]:
    age_days = inputs.get("age_days")
    demand = str(inputs.get("demand") or "").lower()

    if strategy == "Scrap":
        return "High", "CEO"
    if strategy == "Internal Transfer":
        return "Medium", "None"
    if strategy == "Auction":
        return "High", "CEO" if risk == "High" else "Sales Manager"
    if strategy == "Liquidation":
        return "High", "CEO" if isinstance(age_days, int) and age_days >= 731 else "Sales Manager"
    if demand in {"none", "low"} and strategy in {"Bundle", "Marketplace", "Exporter"}:
        return "Medium", "Sales Manager"
    if strategy == "Hold Inventory":
        return "Low", "None"
    if strategy == "Direct Buyer":
        return "Low", "None"
    return "Medium", "None"


def _next_action(strategy: str) -> str:
    return {
        "Direct Buyer": "Prioritise direct outreach to repeat and high-fit buyers.",
        "Exporter": "Push the SKU to export-facing channels and review cross-border pricing.",
        "Marketplace": "Refresh listings and keep the item active on the highest-converting marketplaces.",
        "Auction": "Prepare auction lot details and set a short selling window.",
        "Scrap": "Move the SKU to write-off approval and disposal processing.",
        "Bundle": "Group the SKU with complementary stock and publish a bundle offer.",
        "Hold Inventory": "Hold the SKU and monitor demand before discounting further.",
        "Internal Transfer": "Move stock to the better-fit warehouse or branch.",
        "Liquidation": "Launch a rapid clearance campaign with aggressive pricing.",
    }.get(strategy, "Review the SKU and apply the selected strategy.")


def _build_strategy_record(payload: dict[str, Any]) -> dict[str, Any]:
    inputs = _normalise_inputs(payload)
    decision = _choose_strategy(inputs)
    strategy = decision["strategy"]
    reason = decision["reason"]
    risk, risk_score = _risk_score(inputs)
    confidence = _confidence_score(inputs, strategy)
    discount_band = _discount_band(strategy, inputs)
    discount_min, discount_max = _parse_percent_band(discount_band)
    urgency, escalation = _urgency_and_escalation(strategy, risk, inputs)
    pricing_recommendation = _build_pricing_recommendation(
        inputs=inputs,
        strategy_name=strategy,
        discount_min=discount_min,
        discount_max=discount_max,
    )
    storage_cost_text = f"{inputs.get('storage_cost'):.2f}" if inputs.get("storage_cost") is not None else "unknown"
    age_text = inputs.get("age_days") if inputs.get("age_days") is not None else "unknown"

    output_reason = (
        f"{reason} Inputs considered: demand={inputs.get('demand')}, condition={inputs.get('condition')}, "
        f"age={age_text}, market_trend={inputs.get('market_trend')}, "
        f"margin={inputs.get('margin') if inputs.get('margin') is not None else 'unknown'}, "
        f"storage_cost={storage_cost_text}."
    )

    result = {
        "sku": inputs.get("sku") or payload.get("sku") or payload.get("inventory_number") or payload.get("item") or "",
        "item_name": inputs.get("display_name") or payload.get("display_name") or payload.get("item_name") or "",
        "strategy": strategy,
        "Strategy": strategy,
        "reason": reason,
        "Reason": reason,
        "confidence": confidence,
        "Confidence": confidence,
        "risk": risk,
        "Risk": risk,
        "risk_score": risk_score,
        "inputs": {
            "sku": inputs.get("sku"),
            "historical_sales": inputs.get("historical_sales"),
            "demand": inputs.get("demand"),
            "condition": inputs.get("condition"),
            "age": inputs.get("age_days"),
            "market_trend": inputs.get("market_trend"),
            "warehouse_location": inputs.get("warehouse_location"),
            "margin": inputs.get("margin"),
            "moq": inputs.get("moq"),
            "storage_cost": inputs.get("storage_cost"),
            "customer_history": inputs.get("customer_history"),
            "competitor_demand": inputs.get("competitor_demand"),
        },
        "new_assigned_strategy": strategy,
        "legacy_assigned_strategy": _LEGACY_STRATEGY_MAP[strategy],
        "new_target_segment": _TARGET_SEGMENT_MAP[strategy],
        "new_marketplaces": _MARKETPLACE_MAP[strategy],
        "marketplaces": _MARKETPLACE_MAP[strategy],
        "available_strategies": _STRATEGY_OPTIONS,
        "available_pricing_strategies": _PRICING_STRATEGY_OPTIONS,
        "discount_band": discount_band,
        "new_discount_band": discount_band,
        "discount_range": {
            "min_percent": discount_min,
            "max_percent": discount_max,
        },
        "pricing_recommendation": pricing_recommendation,
        "suggested_list_price": pricing_recommendation["recommended_list_price"],
        "floor_price": pricing_recommendation["floor_price"],
        "urgency": urgency,
        "escalation": escalation,
        "expected_recovery_percent": max(15, min(95, confidence + 5 - (20 if risk == "High" else 0))),
        "action_steps": [
            _next_action(strategy),
            f"Validate pricing against the {risk.lower()}-risk profile and recent demand signals.",
        ],
        "next_action": _next_action(strategy),
        "reasoning": output_reason,
    }
    return result


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def generate_strategy(classification: dict[str, Any]) -> dict[str, Any]:
    """Generate a single-SKU strategy record from classification plus live context."""
    base = _build_strategy_record(classification)
    inputs = _normalise_inputs(classification)
    try:
        prompt_out = _build_structured_strategy_with_prompt(classification, inputs, base)
        return _merge_prompt_and_legacy(prompt_out, base, classification, inputs)
    except Exception:
        return base


def run_weekly_strategy(
    master_list: list[dict[str, Any]],
    target_results: dict[str, Any] | None = None,
    learning_db: dict[str, Any] | None = None,
    history_analysis: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Batch strategy run that returns one structured decision per SKU."""
    context = {
        "target_results": target_results or {},
        "learning_db": learning_db or {},
        "history_analysis": history_analysis or {},
    }
    results: list[dict[str, Any]] = []
    for item in master_list:
        payload = dict(item)
        if context["target_results"]:
            payload.setdefault("target_results", context["target_results"])
        if context["learning_db"]:
            payload.setdefault("learning_db", context["learning_db"])
        if context["history_analysis"]:
            payload.setdefault("history_analysis", context["history_analysis"])
        results.append(generate_strategy(payload))
    return results
