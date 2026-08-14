"""
Classification Agent — Inventory Disposal AI Agent v4.0
Classifies every aged SKU across all five divisions (S01, S12, S15/S28, S24, S25/S26/S27)
into one of five tiers using deterministic Python rules.
The LLM only generates a concise business reasoning explanation.
"""
import re
from datetime import date
from typing import Any

try:
    from ..db import extract_json, get_llm_model, get_openai, run_query, safe_pg_date_expr
except ImportError:
    from db import extract_json, get_llm_model, get_openai, run_query, safe_pg_date_expr

# ---------------------------------------------------------------------------
# Configuration / thresholds (fallback values when DB data is unavailable)
# ---------------------------------------------------------------------------

_FAST_MOVING_VELOCITY_THRESHOLD = 10.0   # units/month
_FAST_MOVING_STOCK_COVER_MAX    = 90     # days
_HIGH_MARGIN_PCT_THRESHOLD      = 30.0   # gross margin %
_SAFETY_STOCK_DEFAULT           = 5      # units fallback

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _parse_float(value: Any) -> float:
    """Safely coerce a value to float, stripping non-numeric characters."""
    return float(re.sub(r"[^0-9.]", "", str(value or "0")) or 0)


def _age_bucket(age_days: int) -> str:
    if age_days >= 1825:
        return "5+ Years"
    if age_days >= 1461:
        return "4 Years"
    if age_days >= 1096:
        return "3 Years"
    if age_days >= 731:
        return "2 Years"
    if age_days >= 366:
        return "1 Year"
    if age_days >= 181:
        return "6 Months"
    return "3 Months"


def _priority_score(age_days: int, value_at_risk: float, monthly_velocity: float) -> float:
    """
    Weighted formula:
      (age_days × 0.4) + (value_at_risk × 0.35) + (inverse_velocity × 0.25)
    Components are each normalised to a 0-100 scale before weighting.
    """
    age_norm   = min(age_days / 1461, 1.0) * 100
    value_norm = min(value_at_risk / 1_000_000, 1.0) * 100
    inv_vel    = max(0.0, 1.0 - min(monthly_velocity / 100, 1.0)) * 100
    score = (age_norm * 0.4) + (value_norm * 0.35) + (inv_vel * 0.25)
    return round(min(score, 100.0), 2)


def _latest_movement_date(
    sale_date: Any,
    purchase_date: Any,
    receipt_date: Any,
    stock_movement_date: Any,
) -> tuple[Any, str | None]:
    """Return (latest_date, field_name_used) from all available movement date columns."""
    candidates: list[tuple[date, str]] = []
    for val, label in [
        (sale_date,           "last_sale_date"),
        (purchase_date,       "last_purchase_date"),
        (receipt_date,        "last_receipt_date"),
        (stock_movement_date, "last_stock_movement_date"),
    ]:
        if val and str(val) not in ("None", ""):
            try:
                d = val if hasattr(val, "toordinal") else date.fromisoformat(str(val)[:10])
                candidates.append((d, label))
            except (ValueError, TypeError):
                pass
    if not candidates:
        return None, None
    return max(candidates, key=lambda x: x[0])


def _determine_tier(
    age_days: int,
    monthly_velocity: float,
    stock_cover_days: float | None,
    on_hand: float,
    gross_margin_pct: float | None,
    core_product_flag: bool,
    safety_stock: float,
    zero_velocity: bool,
) -> str:
    """
    Deterministic Python rules for classification tier.
    Order of evaluation matters — first match wins.
    """
    # Core Products: critical stock regardless of velocity
    if core_product_flag or (on_hand > 0 and on_hand <= safety_stock):
        return "Core Products"

    # Fast-Moving: high velocity + low stock cover + recent movement
    if (
        not zero_velocity
        and monthly_velocity >= _FAST_MOVING_VELOCITY_THRESHOLD
        and stock_cover_days is not None
        and stock_cover_days < _FAST_MOVING_STOCK_COVER_MAX
        and age_days < 181
    ):
        return "Fast-Moving"

    # Dead Stock: no movement, aged over a year, stock on hand
    if zero_velocity and age_days > 365 and on_hand > 0:
        return "Dead Stock"

    # High-Margin: good margin with sales history
    if (
        gross_margin_pct is not None
        and gross_margin_pct >= _HIGH_MARGIN_PCT_THRESHOLD
        and not zero_velocity
    ):
        return "High-Margin"

    # Slow-Moving: default for everything else aged/low-velocity
    return "Slow-Moving"


def _classify_inventory_item(item: dict[str, Any], *, exact_match_found: bool = True) -> dict[str, Any]:
    today = date.today()
    item_code = str(item.get("item") or item.get("inventory_number") or "").strip()
    sales_date_expr = safe_pg_date_expr("sales_date")

    sales = run_query(
        f"""
        WITH sales_source AS (
            SELECT
                {sales_date_expr} AS parsed_sales_date,
                qty
            FROM sales_data
            WHERE item ILIKE %s
        )
        SELECT
            COUNT(*) AS transaction_count,
            SUM(COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(qty,'0'),'[^0-9.]','','g'),''),'0')::NUMERIC) AS total_qty_sold,
            MAX(parsed_sales_date) AS last_sale_date,
            MIN(parsed_sales_date) AS first_sale_date
        FROM sales_source
        """,
        [f"%{item_code}%"],
    )
    sale = sales[0] if sales else {}
    total_qty_sold = _parse_float(sale.get("total_qty_sold"))
    transaction_count = int(sale.get("transaction_count") or 0)
    last_sale_date = sale.get("last_sale_date")
    first_sale_date = sale.get("first_sale_date")

    latest_movement, movement_field_used = _latest_movement_date(
        last_sale_date, None, None, None
    )
    movement_data_available = latest_movement is not None
    age_days = (today - latest_movement).days if latest_movement else 9999

    on_hand = _parse_float(item.get("sum_on_hand"))
    avg_cost = _parse_float(item.get("avg_cost"))
    total_cost = _parse_float(item.get("total_cost")) or (on_hand * avg_cost)

    if first_sale_date and last_sale_date and str(first_sale_date) not in ("None", ""):
        try:
            fs = (
                first_sale_date
                if hasattr(first_sale_date, "toordinal")
                else date.fromisoformat(str(first_sale_date)[:10])
            )
            window_months = max((today - fs).days / 30.44, 1)
        except (ValueError, TypeError):
            window_months = 1
    else:
        window_months = 1

    monthly_velocity = total_qty_sold / window_months
    zero_velocity = monthly_velocity == 0.0
    daily_velocity = monthly_velocity / 30.44
    stock_cover_days: float | None = round(on_hand / daily_velocity, 1) if daily_velocity > 0 else None
    value_at_risk = total_cost

    gross_margin_pct: float | None = None
    margin_data_available = False
    core_product_flag = False
    safety_stock = float(_SAFETY_STOCK_DEFAULT)
    safety_stock_data_available = False

    effective_age = age_days if age_days < 9999 else 9999
    age_bkt = _age_bucket(min(effective_age, 1461))
    pri_score = _priority_score(min(effective_age, 1461), value_at_risk, monthly_velocity)
    tier = _determine_tier(
        age_days=effective_age,
        monthly_velocity=monthly_velocity,
        stock_cover_days=stock_cover_days,
        on_hand=on_hand,
        gross_margin_pct=gross_margin_pct,
        core_product_flag=core_product_flag,
        safety_stock=safety_stock,
        zero_velocity=zero_velocity,
    )

    return {
        "sku": item_code,
        "item": item.get("item") or item_code,
        "inventory_number": item.get("inventory_number") or item_code,
        "display_name": item.get("display_name") or "",
        "brand": item.get("agency_brand") or "Unknown",
        "agency_brand": item.get("agency_brand") or "Unknown",
        "division": item.get("subsidiary") or "Unknown",
        "subsidiary": item.get("subsidiary") or "Unknown",
        "classification_tier": tier,
        "age_bucket": age_bkt,
        "priority_score": pri_score,
        "metrics": {
            "on_hand": on_hand,
            "monthly_velocity": round(monthly_velocity, 4),
            "stock_cover_days": stock_cover_days,
            "age_days": effective_age if effective_age < 9999 else None,
            "value_at_risk": round(value_at_risk, 2),
            "gross_margin_pct": gross_margin_pct,
            "zero_velocity": zero_velocity,
            "last_sale_date": str(last_sale_date) if last_sale_date else None,
            "last_movement_date_used": str(latest_movement) if latest_movement else None,
            "last_movement_field_used": movement_field_used,
        },
        "data_quality": {
            "exact_match_found": exact_match_found,
            "movement_data_available": movement_data_available,
            "margin_data_available": margin_data_available,
            "safety_stock_data_available": safety_stock_data_available,
        },
    }


def classify_inventory_record(item: dict[str, Any]) -> dict[str, Any]:
    return _classify_inventory_item(item)


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

def classify_sku(sku: str) -> dict[str, Any]:
    # ── 1. Inventory lookup: exact → prefix → suggestions ─────────────────
    sku_clean = sku.strip()

    # Exact match on item code or inventory_number
    inv = run_query(
        """
        SELECT inventory_number, item, display_name, location, subsidiary,
               status, sum_on_hand, avg_cost, total_cost,
               product_category, agency_brand, product_segment
        FROM inventory_data
        WHERE item = %s OR inventory_number = %s
        LIMIT 1
        """,
        [sku_clean, sku_clean],
    )
    exact_match_found = bool(inv)

    # Prefix match if no exact match
    if not inv:
        inv = run_query(
            """
            SELECT inventory_number, item, display_name, location, subsidiary,
                   status, sum_on_hand, avg_cost, total_cost,
                   product_category, agency_brand, product_segment
            FROM inventory_data
            WHERE item ILIKE %s OR inventory_number ILIKE %s
            ORDER BY item ASC
            LIMIT 2
            """,
            [f"{sku_clean}%", f"{sku_clean}%"],
        )
        # If prefix returns multiple results, force the caller to be more specific
        if len(inv) > 1:
            return {
                "error": f"Multiple items match '{sku}'. Please use the exact item code.",
                "suggestions": [
                    {"item": r.get("item") or "", "display_name": r.get("display_name") or ""}
                    for r in inv
                ],
            }

    if not inv:
        # Fuzzy suggestions only — do not classify
        suggestions = run_query(
            """
            SELECT item, display_name
            FROM inventory_data
            WHERE item ILIKE %s OR inventory_number ILIKE %s OR display_name ILIKE %s
            ORDER BY item ASC
            LIMIT 5
            """,
            [f"%{sku_clean}%", f"%{sku_clean}%", f"%{sku_clean}%"],
        )
        sales_hits = run_query(
            """
            SELECT item, COUNT(*) AS occurrences
            FROM sales_data
            WHERE item ILIKE %s
            GROUP BY item
            ORDER BY occurrences DESC, item ASC
            LIMIT 5
            """,
            [f"%{sku_clean}%"],
        )
        if sales_hits and not suggestions:
            return {
                "error": (
                    f"SKU '{sku}' was found in sales history but not in inventory master. "
                    "Please sync/refresh inventory_data."
                ),
                "suggestions": [
                    {"item": r.get("item") or "", "display_name": "Found in sales_data"}
                    for r in sales_hits
                ],
            }
        return {
            "error": f"No inventory item found matching '{sku}'",
            "suggestions": [
                {"item": r.get("item") or "", "display_name": r.get("display_name") or ""}
                for r in (suggestions or [])
            ],
        }

    item = inv[0]
    result = _classify_inventory_item(item, exact_match_found=exact_match_found)
    metrics = result.get("metrics") or {}
    tier = result.get("classification_tier") or "Slow-Moving"
    age_bkt = result.get("age_bucket") or "Not Available"
    pri_score = result.get("priority_score") or 0
    on_hand = metrics.get("on_hand", 0)
    monthly_velocity = metrics.get("monthly_velocity", 0)
    stock_cover_days = metrics.get("stock_cover_days")
    effective_age = metrics.get("age_days") if metrics.get("age_days") is not None else 9999
    value_at_risk = metrics.get("value_at_risk", 0)
    zero_velocity = bool(metrics.get("zero_velocity"))
    latest_movement = metrics.get("last_movement_date_used")
    movement_field_used = metrics.get("last_movement_field_used")

    # ── 8. LLM — reasoning only ────────────────────────────────────────────
    last_movement_str = str(latest_movement) if latest_movement else "No movement recorded"

    system_prompt = """You are the CLASSIFICATION AGENT of the Inventory Disposal AI Agent v4.0.

The classification tier, age bucket, and priority score have already been determined by
deterministic Python business rules. Your ONLY responsibility is to write a concise
2-3 sentence business explanation that justifies the classification using the metrics provided.

Do NOT suggest a different tier. Do NOT change any numeric values.
OUTPUT: Return ONLY a single valid JSON object — no markdown fences, no commentary."""

    user_prompt = f"""Write the business reasoning for this SKU classification.

SKU              : {item['item']}
Display Name     : {item['display_name']}
Division         : {item.get('subsidiary', 'Unknown')}

=== FINAL CLASSIFICATION (already determined — do not change) ===
Tier             : {tier}
Age Bucket       : {age_bkt}
Priority Score   : {pri_score}

=== METRICS ===
On Hand          : {on_hand}
Monthly Velocity : {monthly_velocity:.2f} units/month
Stock Cover      : {f"{stock_cover_days} days" if stock_cover_days is not None else "N/A (zero velocity)"}
Age (days)       : {effective_age if effective_age < 9999 else "Unknown / No movement recorded"}
Value at Risk    : {value_at_risk:.2f} AED
Zero Velocity    : {zero_velocity}
Last Movement    : {last_movement_str} (field: {movement_field_used or "N/A"})

Return ONLY valid JSON:
{{
  "division": "<subsidiary mapped to S01|S12|S15/S28|S24|S25/S26/S27>",
  "reasoning": "<2-3 sentence business explanation>"
}}"""

    resp = get_openai().chat.completions.create(
        model=get_llm_model(),
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user",   "content": user_prompt},
        ],
        temperature=0.1,
    )
    llm_out = extract_json(resp.choices[0].message.content)
    if isinstance(llm_out, list):
        llm_out = llm_out[0] if llm_out else {}

    # ── 9. Final structured response ───────────────────────────────────────
    result["division"] = llm_out.get("division") or item.get("subsidiary") or "Unknown"
    result["reasoning"] = llm_out.get("reasoning") or ""
    return result
