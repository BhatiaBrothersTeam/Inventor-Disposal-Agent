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
        "description": "Match each SKU + category + region to channels and ranked buyer segments",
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


MARKETPLACE_SEGMENTS: list[str] = [
    "LinkedIn Buyers",
    "Existing Customers",
    "Industrial Traders",
    "Exporters",
    "Scrap Dealers",
    "Marketplace",
    "Regional Dealers",
    "OEM Buyers",
]


BUYER_SCORE_WEIGHTS: dict[str, float] = {
    "past_purchases": 0.20,
    "response_rate": 0.15,
    "moq_match": 0.15,
    "country_match": 0.10,
    "industry_match": 0.15,
    "distance": 0.10,
    "payment_reliability": 0.15,
}


def _clamp_score(value: float, lo: float = 0, hi: float = 100) -> float:
    return max(lo, min(hi, value))


def _segment_alias_key(raw: str) -> str:
    text = (raw or "").strip().lower()
    if not text:
        return ""
    if "linkedin" in text:
        return "LinkedIn Buyers"
    if "existing" in text or "repeat" in text or "key account" in text:
        return "Existing Customers"
    if "industrial" in text or "trader" in text or "wholesale" in text:
        return "Industrial Traders"
    if "export" in text or "overseas" in text:
        return "Exporters"
    if "scrap" in text or "recycle" in text:
        return "Scrap Dealers"
    if "regional" in text or "dealer" in text:
        return "Regional Dealers"
    if "oem" in text or "manufacturer" in text:
        return "OEM Buyers"
    if "marketplace" in text or "online" in text or "ecom" in text:
        return "Marketplace"
    return ""


def _seed_factor_scores(segment: str) -> dict[str, float]:
    # Neutral-to-realistic defaults; tuned by strategy/demand/on-hand and live buyer mix.
    defaults: dict[str, dict[str, float]] = {
        "LinkedIn Buyers": {
            "past_purchases": 35,
            "response_rate": 64,
            "moq_match": 58,
            "country_match": 60,
            "industry_match": 57,
            "distance": 52,
            "payment_reliability": 56,
        },
        "Existing Customers": {
            "past_purchases": 88,
            "response_rate": 78,
            "moq_match": 72,
            "country_match": 82,
            "industry_match": 80,
            "distance": 76,
            "payment_reliability": 84,
        },
        "Industrial Traders": {
            "past_purchases": 62,
            "response_rate": 66,
            "moq_match": 78,
            "country_match": 61,
            "industry_match": 75,
            "distance": 58,
            "payment_reliability": 63,
        },
        "Exporters": {
            "past_purchases": 54,
            "response_rate": 60,
            "moq_match": 74,
            "country_match": 84,
            "industry_match": 70,
            "distance": 42,
            "payment_reliability": 64,
        },
        "Scrap Dealers": {
            "past_purchases": 46,
            "response_rate": 69,
            "moq_match": 81,
            "country_match": 68,
            "industry_match": 77,
            "distance": 65,
            "payment_reliability": 58,
        },
        "Marketplace": {
            "past_purchases": 50,
            "response_rate": 62,
            "moq_match": 63,
            "country_match": 66,
            "industry_match": 64,
            "distance": 54,
            "payment_reliability": 59,
        },
        "Regional Dealers": {
            "past_purchases": 58,
            "response_rate": 68,
            "moq_match": 70,
            "country_match": 74,
            "industry_match": 71,
            "distance": 80,
            "payment_reliability": 67,
        },
        "OEM Buyers": {
            "past_purchases": 60,
            "response_rate": 57,
            "moq_match": 52,
            "country_match": 70,
            "industry_match": 83,
            "distance": 62,
            "payment_reliability": 73,
        },
    }
    return dict(defaults.get(segment, defaults["Marketplace"]))


def _adjust_factor_scores(
    segment: str,
    factors: dict[str, float],
    strategy_name: str,
    demand_signal: str,
    on_hand_qty: float,
    buyer_mix: list[dict[str, Any]],
) -> dict[str, float]:
    strategy_key = (strategy_name or "").strip().lower()
    demand_key = (demand_signal or "").strip().lower()

    if strategy_key in {"exporter", "export"} and segment == "Exporters":
        factors["country_match"] += 10
        factors["moq_match"] += 6
    if strategy_key in {"scrap", "liquidation", "auction"} and segment in {"Scrap Dealers", "Industrial Traders"}:
        factors["industry_match"] += 10
        factors["response_rate"] += 6
    if strategy_key in {"direct buyer"} and segment in {"Existing Customers", "OEM Buyers"}:
        factors["past_purchases"] += 8
        factors["payment_reliability"] += 6
    if strategy_key in {"marketplace", "bundle"} and segment in {"Marketplace", "LinkedIn Buyers", "Regional Dealers"}:
        factors["response_rate"] += 6
        factors["industry_match"] += 4

    if demand_key == "high" and segment in {"Existing Customers", "OEM Buyers", "Marketplace"}:
        factors["response_rate"] += 5
    elif demand_key in {"low", "no demand"} and segment in {"Scrap Dealers", "Industrial Traders", "Exporters"}:
        factors["moq_match"] += 5
        factors["industry_match"] += 4

    if on_hand_qty >= 200 and segment in {"Industrial Traders", "Exporters", "Regional Dealers", "Scrap Dealers"}:
        factors["moq_match"] += 8
    elif on_hand_qty > 0 and on_hand_qty <= 30 and segment in {"Existing Customers", "LinkedIn Buyers", "OEM Buyers"}:
        factors["moq_match"] += 8

    mix_boost = 0.0
    total_buyers = sum(_parse_float(row.get("buyer_count")) for row in buyer_mix)
    for row in buyer_mix:
        mapped = _segment_alias_key(str(row.get("segment") or ""))
        if mapped != segment:
            continue
        share = (_parse_float(row.get("buyer_count")) / total_buyers) if total_buyers > 0 else 0.0
        mix_boost += min(8.0, round(share * 20.0, 2))
    if mix_boost > 0:
        factors["response_rate"] += mix_boost
        factors["distance"] += mix_boost * 0.6

    for key, value in list(factors.items()):
        factors[key] = round(_clamp_score(value), 2)
    return factors


def _weighted_buyer_score(factors: dict[str, float]) -> float:
    total = 0.0
    for key, weight in BUYER_SCORE_WEIGHTS.items():
        total += factors.get(key, 0.0) * weight
    return round(_clamp_score(total), 2)


def _build_marketplace_segment_ranks(
    strategy_name: str,
    demand_signal: str,
    on_hand_qty: float,
    buyer_mix: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for segment in MARKETPLACE_SEGMENTS:
        factors = _seed_factor_scores(segment)
        factors = _adjust_factor_scores(segment, factors, strategy_name, demand_signal, on_hand_qty, buyer_mix)
        rows.append(
            {
                "segment": segment,
                "buyer_score": _weighted_buyer_score(factors),
                "past_purchases": factors["past_purchases"],
                "response_rate": factors["response_rate"],
                "moq_match": factors["moq_match"],
                "country_match": factors["country_match"],
                "industry_match": factors["industry_match"],
                "distance": factors["distance"],
                "payment_reliability": factors["payment_reliability"],
            }
        )

    ranked = sorted(rows, key=lambda row: row["buyer_score"], reverse=True)
    for idx, row in enumerate(ranked, start=1):
        row["rank"] = idx
    return ranked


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
    pricing_rec = s.get("pricing_recommendation") if isinstance(s.get("pricing_recommendation"), dict) else {}
    selected_strategy_key = str(pricing_rec.get("selected_strategy") or "discount_tiering")
    selected_strategy = pricing_rec.get("strategies", {}).get(selected_strategy_key, {}) if isinstance(pricing_rec.get("strategies"), dict) else {}
    min_price = float(selected_strategy.get("floor_price") or pricing_rec.get("floor_price") or round(avg_cost * (1 - (disc_high / 100.0)), 2))
    max_price = float(selected_strategy.get("recommended_list_price") or pricing_rec.get("recommended_list_price") or round(avg_cost * (1 - (disc_low / 100.0)), 2))
    if min_price > max_price:
        min_price, max_price = max_price, min_price

    buyer_mix = _buyer_segment_stats()
    demand = _demand_signal(qty_90, qty_365)
    strategy_name = str(s.get("strategy") or s.get("new_assigned_strategy") or "")
    ranked_segments = _build_marketplace_segment_ranks(
        strategy_name=strategy_name,
        demand_signal=demand,
        on_hand_qty=on_hand,
        buyer_mix=buyer_mix,
    )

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
                "demand_signal": demand,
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
                "marketplace_recommendation_agent": {
                    "rank_model": {
                        "segments": MARKETPLACE_SEGMENTS,
                        "factors": [
                            "buyer_score",
                            "past_purchases",
                            "response_rate",
                            "moq_match",
                            "country_match",
                            "industry_match",
                            "distance",
                            "payment_reliability",
                        ],
                        "weights": BUYER_SCORE_WEIGHTS,
                    },
                    "ranks": ranked_segments,
                    "top_3": ranked_segments[:3],
                },
            },
            "pricing_suggestions": {
                "discount_band": disc_band,
                "pricing_strategy": selected_strategy.get("name") or selected_strategy_key,
                "suggested_unit_price_band": {
                    "min": min_price,
                    "max": max_price,
                    "currency": "AED",
                },
                "recommended_list_price": round(max_price, 2),
                "floor_price": round(min_price, 2),
                "review_status": pricing_rec.get("review_status") or "PENDING_REVIEW",
                "review_required": bool(pricing_rec.get("review_required", True)),
                "strategy_options": pricing_rec.get("strategies") if isinstance(pricing_rec.get("strategies"), dict) else {},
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


def build_marketplace_recommendation_agent(
    sku: str,
    classification: dict[str, Any] | None = None,
    strategy: dict[str, Any] | None = None,
    execution: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return only marketplace recommendation and buyer ranking payload for one SKU."""
    bundle = build_responsibility_bundle(
        sku=sku,
        classification=classification,
        strategy=strategy,
        execution=execution,
    )
    if "error" in bundle:
        return bundle

    responsibilities = bundle.get("responsibilities") or {}
    return {
        "sku": bundle.get("sku") or sku,
        "classification": bundle.get("classification") or {},
        "strategy": bundle.get("strategy") or {},
        "execution": bundle.get("execution") or {},
        "marketplace_recommendation": responsibilities.get("marketplace_recommendation") or {},
        "buyer_segmentation": responsibilities.get("buyer_segmentation") or {},
    }
