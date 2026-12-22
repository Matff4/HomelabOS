"""Local console management. Agents only connect to the separate TLS socket."""
import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response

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
    hub = request.app.state.agents
    if not hub.server:
        raise HTTPException(503, "Agent listener unavailable")
    return hub


router = APIRouter(prefix="/api/agents", tags=["agents"])


@router.get("")
async def agents(hub=Depends(console)):
    return {"port": hub.port, "devices": hub.list(),
            "pairing": bool(hub.invite and hub.invite[1] > time.monotonic())}


@router.post("/invite")
async def invite(hub=Depends(console)):
    return {"code": hub.create_invite(), "expires_in": 300}


@router.delete("/invite")
async def cancel(hub=Depends(console)):
    hub.invite = None
    return {"ok": True}


@router.delete("/{uid}")
async def revoke(uid: str, hub=Depends(console)):
    if uid not in hub.devices:
        raise HTTPException(404, "Unknown agent")
    hub.remove(uid)
    return {"ok": True}
