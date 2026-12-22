"""HomelabOS FastAPI application."""

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from core import __version__
from core.events.bus import get_bus, reset_bus
from core.hal import get_hal, reset_hal
from core.models.api import HealthResponse
from core.plugins.loader import get_plugin_manager, reset_plugin_manager
from core.routes import api_router
from core.services.agents import AgentHub
from core.services.display_power import DisplayPower
from core.services.layout_cleanup import retire_demo_tiles
from core.services.tasks import run_publishers
from core.settings import settings
from core.storage.json_store import JsonStoreError

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    get_hal(mock=settings.mock_hal)
    manager = get_plugin_manager(settings.apps_dir, settings.plugins_dir)
    manager.discover()
    try:
        retire_demo_tiles(manager.plugins)
    except (OSError, JsonStoreError):
        logger.exception("Could not migrate demo tiles. Keeping plugin services available.")
    manager.warm_backend_cache()
    bus = get_bus()
    bus._running = True
    logger.info(
        "HomelabOS v%s starting (dev=%s mock_hal=%s)",
        __version__,
        settings.dev,
        settings.mock_hal,
    )
    panel = DisplayPower(settings.data_dir, "" if settings.mock_hal or settings.dev else settings.ddc_edid)
    app.state.panel = panel
    hub = app.state.agents = AgentHub(settings.data_dir)
    try:
        await hub.start("127.0.0.1" if settings.dev else settings.host,
                        0 if settings.dev else settings.agent_port)
    except (OSError, ValueError):
        logger.exception("Agent listener unavailable. Kiosk will remain available.")
    watchdog = asyncio.create_task(panel.watchdog(), name="display-wake")
    publisher = asyncio.create_task(run_publishers(bus), name="homelabos-publishers")
    try:
        yield
    finally:
        hub.close()
        watchdog.cancel()
        await asyncio.gather(watchdog, return_exceptions=True)
        await asyncio.to_thread(panel.transition, "wake")
        publisher.cancel()
        try:
            await asyncio.wait_for(asyncio.gather(publisher, return_exceptions=True), timeout=5.0)
        except asyncio.TimeoutError:
            logger.warning("Background publishers did not exit within 5s")
        bus.stop()
        manager.close()
        get_hal(mock=settings.mock_hal).cleanup_all()
        logger.info("HomelabOS shutting down")


def create_app() -> FastAPI:
    app = FastAPI(title="HomelabOS", version=__version__, lifespan=lifespan)

    @app.get("/api/health")
    async def health():
        return HealthResponse(
            version=__version__,
            dev=settings.dev,
            mock_hal=settings.mock_hal,
            time=datetime.now(UTC),
        ).model_dump(mode="json")

    app.include_router(api_router)

    dist = settings.shell_dist_dir
    if dist and dist.is_dir() and (dist / "index.html").is_file():
        assets_dir = dist / "assets"
        sdk_dir = dist / "sdk"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="shell_assets")
        if sdk_dir.is_dir():
            app.mount("/sdk", StaticFiles(directory=sdk_dir), name="shell_sdk")

        @app.get("/")
        async def index():
            return FileResponse(dist / "index.html", media_type="text/html")

        @app.get("/favicon.ico", include_in_schema=False)
        async def favicon():
            icon = dist / "favicon.ico"
            if icon.is_file():
                return FileResponse(icon)
            return FileResponse(dist / "index.html")
    else:

        @app.get("/")
        async def placeholder():
            return JSONResponse(
                {
                    "message": "HomelabOS core is running. Build the shell: cd shell && npm install && npm run build",
                    "health": "/api/health",
                }
            )

    return app


def reset_runtime() -> None:
    """Reset process-global singletons (tests)."""
    reset_bus()
    reset_plugin_manager()
    reset_hal()
