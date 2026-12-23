"""Local-only dashboard operations."""
from fastapi import HTTPException, Request, Response

from core.settings import settings


def console(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    host = request.headers.get("host")
    port = request.scope["server"][1] if settings.dev else settings.port
    if (not request.client or request.client.host != "127.0.0.1"
            or host != f"127.0.0.1:{port}"
            or request.headers.get("X-HomelabOS") != "console"
            or (request.method != "GET" and request.headers.get("origin") != f"http://{host}")):
        raise HTTPException(403, "Use the local kiosk or an SSH tunnel")
