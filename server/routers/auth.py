from fastapi import APIRouter

from . import bind_routes

router = APIRouter()


def register(handlers) -> None:
    bind_routes(router, handlers, (
        ("POST", "/api/register", "register"),
        ("POST", "/api/login", "login"),
        ("GET", "/api/me", "get_me"),
        ("PUT", "/api/me", "update_me"),
        ("GET", "/api/auth/me", "get_me_legacy"),
        ("POST", "/api/logout", "logout"),
    ))