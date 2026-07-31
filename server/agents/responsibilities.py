"""
Responsibilities Agent
Implements the screenshot-defined responsibility matrix as one coordinated output.

Responsibilities covered:
1. SKU Analysis
2. Product Classification
3. Marketplace Recommendation
4. Pricing Suggestions
5. Listing Generation
6. WhatsApp Drafting
7. Email Drafting
8. Buyer Segmentation
9. Weekly Strategy Suggestions
"""
from __future__ import annotations

from datetime import date
import re
from typing import Any

try:
    from ..db import run_query
except ImportError:
    from db import run_query

try:
    from .classification import classify_sku
    from .strategy import generate_strategy
    from .execution import generate_execution_plan
except ImportError:
    from agents.classification import classify_sku
    from agents.strategy import generate_strategy
    from agents.execution import generate_execution_plan


RESPONSIBILITY_MATRIX: list[dict[str, str]] = [
    {
        "task": "SKU Analysis",
        "description": "Read inventory data and assess each SKU: age, value, demand signal, category fit",
    },
    {
        "task": "Product Classification",
        "description": "Tag each SKU: Fast / Slow / Dead / Core",
    },
    {
        "task": "Marketplace Recommendation",
        "description": "Match each SKU + category + region to the best 1-3 disposal channels",
    },
    {
        "task": "Pricing Suggestions",
        "description": "Generate price bands based on age bucket, category floor, and buyer segment",
    },
    {
        "task": "Listing Generation",
        "description": "Write buyer-ready listing titles and descriptions per platform and category",
    },
    {
        "task": "WhatsApp Drafting",
        "description": "Write outreach messages per buyer segment and tone",
    },
    {
        "task": "Email Drafting",
        "description": "Write outreach email sequences per segment: cold, warm, follow-up",
    },
    {
        "task": "Buyer Segmentation",
        "description": "Classify leads by segment type (EPC, Trader, MEP, Retailer, Wholesaler, Export)",
    },
    {
        "task": "Weekly Strategy Suggestions",
        "description": "Produce a 4-step weekly action plan from performance signals",
    },
]


def _parse_float(value: Any) -> float:
    return float(re.sub(r"[^0-9.]", "", str(value or "0")) or 0)


def _extract_discount_band(strategy: dict[str, Any]) -> tuple[float, float, str]:
    dr = strategy.get("discount_range") or {}
    if dr.get("min_percent") is not None and dr.get("max_percent") is not None:
        lo = float(dr["min_percent"])
        hi = float(dr["max_percent"])
        return lo, hi, f"{int(lo)}-{int(hi)}%"

    text_band = str(strategy.get("discount_band") or strategy.get("new_discount_band") or "").strip()
    nums = re.findall(r"\d+(?:\.\d+)?", text_band)
    if len(nums) >= 2:
        lo = float(nums[0])
        hi = float(nums[1])
        return lo, hi, f"{int(lo)}-{int(hi)}%"
    if len(nums) == 1:
        val = float(nums[0])
        return val, val, f"{int(val)}%"
    return 20.0, 35.0, "20-35%"


def _get_item_snapshot(sku: str) -> dict[str, Any]:
    rows = run_query(
        """
        SELECT inventory_number, item, display_name, location, subsidiary,
               product_category, product_segment, sum_on_hand, avg_cost, total_cost
        FROM inventory_data
        WHERE item ILIKE %s OR inventory_number ILIKE %s OR display_name ILIKE %s
        ORDER BY item ASC
        LIMIT 1
        """,
        [f"%{sku}%", f"%{sku}%", f"%{sku}%"],
    )
    return rows[0] if rows else {}


def _get_sales_snapshot(item_code: str) -> dict[str, Any]:
    if not item_code:
        return {"qty_90": 0.0, "qty_365": 0.0, "last_sale_date": None}

    rows = run_query(
        """
        SELECT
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
            MAX(sales_date) AS last_sale_date
        FROM sales_data
        WHERE item ILIKE %s
        """,
        [f"%{item_code}%"],
    )
    return rows[0] if rows else {"qty_90": 0.0, "qty_365": 0.0, "last_sale_date": None}


def _demand_signal(qty_90: float, qty_365: float) -> str:
    if qty_90 >= 20:
        return "High"
    if qty_90 >= 5:
        return "Medium"
    if qty_365 > 0:
        return "Low"
    return "No demand"


def _buyer_segment_stats(limit: int = 8) -> list[dict[str, Any]]:
    rows = run_query(
        """
        SELECT COALESCE(NULLIF(TRIM(outlet_classification), ''), 'Unclassified') AS segment,
               COUNT(*) AS buyer_count
        FROM customer_data
        GROUP BY COALESCE(NULLIF(TRIM(outlet_classification), ''), 'Unclassified')
        ORDER BY buyer_count DESC
        LIMIT %s
        """,
        [limit],
    )
    return rows or []


def _tone_for_segment(segment: str) -> str:
    s = (segment or "").lower()
    if "epc" in s or "mep" in s:
        return "project-oriented"
    if "retail" in s:
        return "consumer-friendly"
    if "trader" in s or "wholesale" in s:
        return "deal-focused"
    if "export" in s:
        return "cross-border and compliance-aware"
    return "professional"


def _build_whatsapp_drafts(sku: str, segment: str, listing_title: str, price_text: str) -> dict[str, str]:
    tone = _tone_for_segment(segment)
    subject = listing_title or f"Inventory offer for {sku}"
    return {
        "tone": tone,
        "trader_message": (
            f"Hi, we have ready stock for {subject}. "
            f"Current offer is {price_text}. Quick close possible for immediate pickup."
        ),
        "retail_message": (
            f"Hello, we are running a limited offer on {subject}. "
            f"Offer band: {price_text}. Reply if you want full specs and delivery timeline."
        ),
    }


def _build_email_drafts(sku: str, segment: str, listing_title: str, price_text: str) -> dict[str, dict[str, str]]:
    line_item = listing_title or f"SKU {sku}"
    intro = f"{line_item} is available now for {segment or 'qualified buyers'} at {price_text}."
    return {
        "cold": {
            "subject": f"Availability Notice: {line_item}",
            "body": f"Hello,\n\n{intro} We can share stock position, lead time, and commercial terms on request.\n\nRegards,",
        },
        "warm": {
            "subject": f"Priority Allocation: {line_item}",
            "body": f"Hello,\n\nFollowing our earlier interaction, {intro} We can reserve quantity for your team this week.\n\nRegards,",
        },
        "follow_up": {
            "subject": f"Follow-Up: {line_item}",
            "body": f"Hello,\n\nSharing a quick follow-up on {line_item}. {intro} Please confirm interest and target quantity.\n\nRegards,",
        },
    }


def _build_weekly_plan(strategy: dict[str, Any], execution: dict[str, Any]) -> dict[str, Any]:
    listing_status = (
        execution.get("master_list_updates", {}) or {}
    ).get("listing_status") or "Pending"
    next_action = (
        execution.get("master_list_updates", {}) or {}
    ).get("next_action") or strategy.get("next_action") or "Review performance"
    return {
        "cycle": f"Week of {date.today().isoformat()}",
        "steps": [
            "Review lead volume and conversion per marketplace by Monday 11:00 AM.",
            f"Push listing updates and pricing refresh for non-Live SKUs (current status: {listing_status}).",
            "Run targeted outreach to the top two buyer segments from buyer mix analytics.",
            f"Close the week with corrective action: {next_action}.",
        ],
        "owner": "Strategy Agent",
    }


def build_responsibility_bundle(
    sku: str,
    classification: dict[str, Any] | None = None,
    strategy: dict[str, Any] | None = None,
    execution: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run and aggregate all screenshot responsibilities for one SKU."""
    if not sku.strip():
        return {"error": "sku is required"}

    c = classification or classify_sku(sku)
    if "error" in c:
        return c

    s = strategy or generate_strategy(c)
    e = execution or generate_execution_plan(c, s)

    resolved_sku = str(c.get("sku") or sku)
    item = _get_item_snapshot(resolved_sku)
    item_code = str(item.get("item") or resolved_sku)
    sales = _get_sales_snapshot(item_code)

    qty_90 = _parse_float(sales.get("qty_90"))
    qty_365 = _parse_float(sales.get("qty_365"))
    total_cost = _parse_float(item.get("total_cost"))
    avg_cost = _parse_float(item.get("avg_cost"))
    on_hand = _parse_float(item.get("sum_on_hand"))

    segment = (
        (e.get("customer_segmentation", {}) or {}).get("confirmed_segment")
        or s.get("new_target_segment")
        or "Mixed"
    )
    platforms = (e.get("marketplace_engine", {}) or {}).get("selected_platforms") or []
    listing = e.get("listing_content", {}) or {}

    disc_low, disc_high, disc_band = _extract_discount_band(s)
    min_price = round(avg_cost * (1 - (disc_high / 100.0)), 2)
    max_price = round(avg_cost * (1 - (disc_low / 100.0)), 2)
    if min_price > max_price:
        min_price, max_price = max_price, min_price

    buyer_mix = _buyer_segment_stats()

    return {
        "sku": resolved_sku,
        "responsibility_matrix": RESPONSIBILITY_MATRIX,
        "classification": c,
        "strategy": s,
        "execution": e,
        "responsibilities": {
            "sku_analysis": {
                "age_bucket": c.get("age_bucket"),
                "value_at_risk": round(total_cost, 2),
                "demand_signal": _demand_signal(qty_90, qty_365),
                "category_fit": {
                    "category": item.get("product_category") or "Unknown",
                    "segment": item.get("product_segment") or "Unknown",
                    "division": item.get("subsidiary") or c.get("division") or "Unknown",
                },
                "on_hand_qty": on_hand,
                "last_sale_date": sales.get("last_sale_date"),
            },
            "product_classification": {
                "tier": c.get("classification_tier") or c.get("classification") or "Unknown",
                "mirf_flag": bool(c.get("mirf_flag", False)),
                "priority_score": c.get("priority_score"),
            },
            "marketplace_recommendation": {
                "recommended_channels": platforms[:3],
                "reasoning": (e.get("marketplace_engine", {}) or {}).get("reasoning"),
            },
            "pricing_suggestions": {
                "discount_band": disc_band,
                "suggested_unit_price_band": {
                    "min": min_price,
                    "max": max_price,
                    "currency": "AED",
                },
                "pricing_basis": {
                    "age_bucket": c.get("age_bucket"),
                    "buyer_segment": segment,
                    "category_floor_used": round(avg_cost, 2),
                },
            },
            "listing_generation": {
                "title": listing.get("title"),
                "description": listing.get("description"),
                "highlights": listing.get("highlights") or [],
                "platform_variants": [
                    {
                        "platform": p,
                        "title": listing.get("title"),
                        "description": listing.get("description"),
                    }
                    for p in platforms[:3]
                ],
            },
            "whatsapp_drafting": _build_whatsapp_drafts(
                resolved_sku,
                segment,
                str(listing.get("title") or ""),
                str(listing.get("suggested_price") or disc_band),
            ),
            "email_drafting": _build_email_drafts(
                resolved_sku,
                segment,
                str(listing.get("title") or ""),
                str(listing.get("suggested_price") or disc_band),
            ),
            "buyer_segmentation": {
                "primary_segment": segment,
                "buyer_mix": buyer_mix,
            },
            "weekly_strategy_suggestions": _build_weekly_plan(s, e),
        },
    }
