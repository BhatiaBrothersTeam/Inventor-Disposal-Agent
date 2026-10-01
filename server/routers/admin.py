from fastapi import APIRouter

from . import bind_routes

router = APIRouter()


def register(handlers) -> None:
    bind_routes(router, handlers, (
        ("GET", "/api/users", "list_users"),
        ("POST", "/api/users", "create_user"),
        ("PUT", "/api/users/{user_id}", "update_user"),
        ("PUT", "/api/users/{user_id}/password", "reset_user_password"),
        ("DELETE", "/api/users/{user_id}", "delete_user"),
        ("GET", "/api/admin/overview", "admin_overview"),
        ("GET", "/api/admin/settings", "get_admin_settings"),
        ("PUT", "/api/admin/settings", "update_admin_setting"),
        ("GET", "/api/admin/activity-logs", "get_admin_activity_logs"),
        ("GET", "/api/divisions", "list_divisions"),
        ("GET", "/api/notifications", "get_notifications"),
    ))