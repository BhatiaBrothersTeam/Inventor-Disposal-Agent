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

import re
from typing import Any

try:
    from ..db import run_query
except ImportError:
    from db import run_query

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

    sales_rows = run_query(
        """
        SELECT
            COUNT(*) AS transaction_count,
            SUM(
                CASE
                    WHEN sales_date::date >= CURRENT_DATE - INTERVAL '90 days'
                    THEN COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(qty,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC
                    ELSE 0
                END
            ) AS qty_90,
            SUM(
                CASE
                    WHEN sales_date::date >= CURRENT_DATE - INTERVAL '365 days'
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
            MAX(sales_date) AS last_sale_date
        FROM sales_data
        WHERE item ILIKE %s
        """,
        [f"%{sku}%"],
    )
    sales = sales_rows[0] if sales_rows else {}

    return {
        "inventory": inventory,
        "sales": sales,
    }


def _normalise_inputs(payload: dict[str, Any]) -> dict[str, Any]:
    context = _fetch_inventory_context(payload)
    inventory = context.get("inventory") or {}
    sales = context.get("sales") or {}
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
    urgency, escalation = _urgency_and_escalation(strategy, risk, inputs)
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
        "discount_band": discount_band,
        "new_discount_band": discount_band,
        "discount_range": {
            "min_percent": _parse_percent_band(discount_band)[0],
            "max_percent": _parse_percent_band(discount_band)[1],
        },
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
    return _build_strategy_record(classification)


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
        results.append(_build_strategy_record(payload))
    return results
