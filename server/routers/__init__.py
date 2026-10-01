from fastapi import APIRouter


def bind_routes(router: APIRouter, handlers, routes: tuple[tuple[str, str, str], ...]) -> None:
    for method, path, name in routes:
        router.add_api_route(path, getattr(handlers, name), methods=[method])