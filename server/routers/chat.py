from fastapi import APIRouter

from . import bind_routes

router = APIRouter()


def register(handlers) -> None:
    bind_routes(router, handlers, (("POST", "/api/chat", "chat"),))