"""Dispatch /api/plugins/{id}/… to plugin backends without service restart."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response, WebSocket

from core.plugins.loader import get_plugin_manager
from core.settings import settings

router = APIRouter(include_in_schema=False)

_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]


def _manager():
    assert settings.apps_dir
    assert settings.plugins_dir
    manager = get_plugin_manager(settings.apps_dir, settings.plugins_dir)
    if not manager.plugins:
        manager.discover()
    return manager


@router.websocket("/api/plugins/vpro-amt/screen/{slot}")
@router.websocket("/api/plugins/vpro-amt/ider/{slot}")
async def amt_screen(ws: WebSocket, slot: str):
    if (not ws.client or ws.client.host != "127.0.0.1"
            or ws.headers.get("host") != f"127.0.0.1:{settings.port}"
            or ws.headers.get("origin") is not None
            or ws.headers.get("X-HomelabOS") != "console"):
        await ws.close(code=1008)
        return
    backend = _manager().get_backend_router("vpro-amt")
    if backend is None:
        await ws.close(code=1008)
        return
    channel = ws.url.path.split("/")[-2]
    scope = dict(ws.scope, path=f"/{channel}/{slot}", root_path="", route=None)
    await backend(scope, ws.receive, ws.send)


@router.api_route("/api/plugins/{plugin_id}/{path:path}", methods=_METHODS)
async def plugin_backend_dispatch(plugin_id: str, path: str, request: Request) -> Response:
    plugin_router = _manager().get_backend_router(plugin_id)
    if plugin_router is None:
        raise HTTPException(status_code=404, detail="Plugin backend not found")

    sub_path = f"/{path}" if path else "/"
    scope = dict(request.scope)
    scope["path"] = sub_path
    scope["root_path"] = request.scope.get("root_path", "") + f"/api/plugins/{plugin_id}"
    scope["route"] = None

    body = b""
    status = 500
    headers: list[tuple[bytes, bytes]] = []

    async def receive():
        return await request._receive()

    async def send(message: dict) -> None:
        nonlocal body, status, headers
        if message["type"] == "http.response.start":
            status = message["status"]
            headers = message.get("headers", [])
        elif message["type"] == "http.response.body":
            body += message.get("body", b"")

    await plugin_router(scope, receive, send)
    decoded_headers = {
        key.decode("latin-1"): value.decode("latin-1") for key, value in headers
    }
    return Response(content=body, status_code=status, headers=decoded_headers)
