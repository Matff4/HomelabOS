from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from core.console import console

from core.models.api import ComponentInfo, PluginHealth, PluginInstallRequest, PluginSummary
from core.plugins.installer import (
    PluginInstallError,
    download_package,
    install_error_to_http,
    install_plugin as install_package,
    remove_installed_plugin,
)
from core.plugins.loader import get_plugin_manager
from core.settings import settings

router = APIRouter(tags=["plugins"])


def _manager():
    assert settings.apps_dir
    assert settings.plugins_dir
    return get_plugin_manager(settings.apps_dir, settings.plugins_dir)


def _paths():
    assert settings.apps_dir
    assert settings.plugins_dir
    return settings.apps_dir, settings.plugins_dir


@router.get("/api/portal", dependencies=[Depends(console)])
async def web_apps() -> list[dict]:
    return [dict(id=key, name=item.manifest.name, **item.manifest.web.model_dump())
            for key, item in sorted(_manager().plugins.items())
            if item.enabled and item.manifest.web]


@router.get("/api/plugin-settings", dependencies=[Depends(console)])
async def plugin_settings() -> list[dict]:
    return [{"id": key, "name": item.manifest.name,
             "url": f"/apps/{key}/{item.manifest.settings_page}"}
            for key, item in sorted(_manager().plugins.items())
            if item.enabled and item.manifest.settings_page]


def local_install(request: Request):
    # Package changes execute Python with access to the service account.
    if settings.dev:
        return
    host = f"127.0.0.1:{settings.port}"
    if (not request.client or request.client.host != "127.0.0.1"
            or request.headers.get("host") != host
            or request.headers.get("origin") not in (None, "http://" + host)):
        raise HTTPException(403, "Manage plugins on the kiosk or via a local SSH tunnel")


@router.get("/api/components")
async def list_components() -> list[ComponentInfo]:
    return [ComponentInfo.model_validate(row) for row in _manager().components()]


@router.get("/api/plugins")
async def list_plugins() -> list[PluginSummary]:
    return [PluginSummary.model_validate(row) for row in _manager().summaries()]


@router.get("/api/plugins/{plugin_id}/health")
async def plugin_health(plugin_id: str) -> PluginHealth:
    return PluginHealth.model_validate(_manager().health(plugin_id))


@router.post("/api/plugins/install", dependencies=[Depends(local_install)])
async def install_plugin(body: PluginInstallRequest) -> dict:
    bundled_dir, user_dir = _paths()
    try:
        payload = await run_in_threadpool(download_package, body.url)
        entry = install_package(body.url, payload=payload, bundled_dir=bundled_dir, user_dir=user_dir)
    except PluginInstallError as exc:
        raise install_error_to_http(exc) from exc
    return {
        "id": entry.id,
        "version": entry.version,
        "restart_required": False,
        "message": "Plugin installed.",
    }


@router.post("/api/plugins/{plugin_id}/update", dependencies=[Depends(local_install)])
async def update_plugin(plugin_id: str, body: PluginInstallRequest) -> dict:
    bundled_dir, user_dir = _paths()
    try:
        payload = await run_in_threadpool(download_package, body.url)
        entry = install_package(
            body.url,
            payload=payload,
            expected_id=plugin_id,
            bundled_dir=bundled_dir,
            user_dir=user_dir,
        )
    except PluginInstallError as exc:
        raise install_error_to_http(exc) from exc
    return {
        "id": entry.id,
        "version": entry.version,
        "restart_required": False,
        "message": "Plugin updated.",
    }


@router.delete("/api/plugins/{plugin_id}", dependencies=[Depends(local_install)])
async def delete_plugin(plugin_id: str) -> dict:
    bundled_dir, user_dir = _paths()
    try:
        remove_installed_plugin(plugin_id, bundled_dir=bundled_dir, user_dir=user_dir)
    except PluginInstallError as exc:
        raise install_error_to_http(exc) from exc
    return {
        "id": plugin_id,
        "restart_required": False,
        "message": "Plugin removed.",
    }
