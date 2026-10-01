from fastapi import APIRouter

from . import bind_routes

router = APIRouter()


def register(handlers) -> None:
    bind_routes(router, handlers, (
        ("GET", "/api/inventory", "get_inventory"),
        ("GET", "/api/inventory/subsidiaries", "get_subsidiaries"),
        ("GET", "/api/inventory/export", "export_inventory"),
        ("POST", "/api/inventory", "add_inventory"),
        ("DELETE", "/api/inventory/{item}", "delete_inventory"),
        ("GET", "/api/suppliers", "get_suppliers"),
        ("POST", "/api/suppliers", "add_supplier"),
        ("GET", "/api/customers", "get_customers"),
        ("POST", "/api/customers", "add_customer"),
        ("POST", "/api/leads", "create_lead"),
        ("GET", "/api/leads/opportunities", "list_lead_opportunities"),
        ("GET", "/api/leads", "get_leads"),
        ("GET", "/api/leads/filter-options", "get_lead_filter_options"),
        ("POST", "/api/leads/upload", "upload_leads"),
        ("GET", "/api/dashboard/subsidiary-onhand", "get_subsidiary_onhand"),
        ("GET", "/api/dashboard-stats", "get_dashboard_stats"),
        ("GET", "/api/dashboard/filter-options", "get_filter_options"),
        ("GET", "/api/dashboard/breakdown", "get_breakdown"),
        ("GET", "/api/sales/filter-options", "sales_filter_options"),
        ("GET", "/api/sales", "sales_table"),
        ("GET", "/api/sales/kpis", "sales_kpis"),
        ("GET", "/api/sales/monthly-trend", "sales_monthly_trend"),
        ("GET", "/api/sales/by-division", "sales_by_division"),
        ("GET", "/api/sales/by-rep", "sales_by_rep"),
        ("GET", "/api/sales/by-brand", "sales_by_brand"),
        ("GET", "/api/sales/top-items", "sales_top_items"),
    ))