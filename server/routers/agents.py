from fastapi import APIRouter

from . import bind_routes

router = APIRouter()


def register(handlers) -> None:
    bind_routes(router, handlers, (
        ("POST", "/api/classify", "classify"),
        ("POST", "/api/agent-uploads/{agent_name}", "process_agent_upload"),
        ("GET", "/api/agent-uploads/{agent_name}", "list_agent_uploads"),
        ("GET", "/api/agent-uploads/{agent_name}/{batch_id}", "get_agent_upload_detail"),
        ("POST", "/api/classify/upload", "classify_upload"),
        ("GET", "/api/classify/uploads", "list_classification_uploads"),
        ("GET", "/api/classify/uploads/{batch_id}", "get_classification_upload"),
        ("POST", "/api/classify/brand", "classify_brand"),
        ("POST", "/api/classify/subsidiary", "classify_subsidiary"),
        ("POST", "/api/classify/division", "classify_subsidiary"),
        ("POST", "/api/strategy", "strategy"),
        ("POST", "/api/strategy/weekly-refresh", "strategy_weekly_refresh"),
        ("POST", "/api/pricing-recommendation", "pricing_recommendation"),
        ("POST", "/api/strategy/review-pricing", "review_strategy_pricing"),
        ("POST", "/api/execute", "execute"),
        ("POST", "/api/execute/batch", "execute_batch"),
        ("POST", "/api/responsibilities", "responsibilities"),
        ("POST", "/api/marketplace-recommendation", "marketplace_recommendation"),
        ("GET", "/api/agent-reports/filter-options", "get_agent_report_filter_options"),
        ("GET", "/api/agent-reports", "list_agent_reports"),
        ("POST", "/api/agent-reports", "create_agent_report"),
        ("GET", "/api/agent-reports/{report_id}", "get_agent_report_detail"),
        ("DELETE", "/api/agent-reports/{report_id}", "remove_agent_report"),
        ("GET", "/api/agent-activity", "list_agent_activity"),
    ))