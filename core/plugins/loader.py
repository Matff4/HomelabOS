"""Plugin discovery and dynamic backend loading."""

from __future__ import annotations

import json
import logging
import sys
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

from fastapi import APIRouter, HTTPException

from core.services.credentials import CredentialStore
from core.settings import settings
from core.constants import HIDDEN_BUNDLED_PLUGINS
from core.models.manifest import PluginManifest
from core.plugins.compatibility import assess_plugin_compatibility

logger = logging.getLogger(__name__)


@dataclass
class LoadedPlugin:
    manifest: PluginManifest
    directory: Path
    backend_loaded: bool = False
    enabled: bool = True
    incompatible_reason: str | None = None


class PluginManager:
    def __init__(self, bundled_dir: Path, user_dir: Path) -> None:
        self.bundled_dir = bundled_dir
        self.user_dir = user_dir
        self.plugins: dict[str, LoadedPlugin] = {}
        self._routers: dict[str, APIRouter] = {}
        self._modules: dict[str, ModuleType] = {}
        self._resources: dict[str, ExitStack] = {}

    def discover(self) -> list[LoadedPlugin]:
        found: dict[str, LoadedPlugin] = {}
        for root in (self.bundled_dir, self.user_dir):
            if not root.is_dir():
                continue
            for entry in sorted(root.iterdir()):
                if entry.name.startswith(".") or not entry.is_dir():
                    continue
                manifest_path = entry / "manifest.json"
                if not manifest_path.is_file():
                    continue
                try:
                    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
                    manifest = PluginManifest.model_validate(raw)
                except (ValueError, OSError) as exc:
                    logger.warning("Skipping plugin %s: invalid manifest (%s)", entry.name, exc)
                    continue
                if manifest.id != entry.name:
                    logger.warning(
                        "Plugin folder %s id mismatch (manifest.id=%s)", entry.name, manifest.id
                    )
                    continue
                enabled, reason = assess_plugin_compatibility(manifest)
                found[manifest.id] = LoadedPlugin(
                    manifest=manifest,
                    directory=entry,
                    backend_loaded=manifest.id in self._routers,
                    enabled=enabled,
                    incompatible_reason=reason,
                )

        for plugin_id in list(self._modules):
            if plugin_id not in found:
                self.unload(plugin_id)
        self.plugins = found
        return list(found.values())

    def dependents(self, plugin_id: str) -> list[str]:
        return [key for key, plugin in self.plugins.items()
                if plugin_id in (plugin.manifest.dependencies or [])]

    def unload(self, plugin_id: str) -> None:
        # Dependencies enter the cache before consumers. Stop consumers first.
        if plugin_id not in self._modules:
            return
        for key in self.dependents(plugin_id):
            self.unload(key)
        try:
            self._resources.pop(plugin_id).close()
        except Exception:
            logger.exception("[%s] cleanup failed", plugin_id)
        self._modules.pop(plugin_id)
        self._routers.pop(plugin_id, None)
        sys.modules.pop(f"homelabos.plugins.{plugin_id}", None)
        if plugin_id in self.plugins:
            self.plugins[plugin_id].backend_loaded = False

    def close(self) -> None:
        for key in reversed(list(self._modules)):
            self.unload(key)

    def warm_backend_cache(self) -> None:
        for plugin_id in self.plugins:
            self._activate(plugin_id, set())

    def _activate(self, key: str, visiting: set[str]) -> None:
        plugin = self.plugins[key]
        if not plugin.enabled or key in self._modules:
            return
        manifest = plugin.manifest
        for dep in manifest.dependencies or []:
            if dep in visiting or dep == key:
                plugin.enabled = False
                plugin.incompatible_reason = f"Circular dependency on {dep}"
                return
            if dep in self.plugins:
                self._activate(dep, visiting | {key})
            if dep not in self.plugins or not self.plugins[dep].enabled:
                plugin.enabled = False
                plugin.incompatible_reason = f"Install or repair dependency: {dep}"
                return

        path = plugin.directory / (manifest.backend or "main.py")
        if not manifest.backend and not path.is_file():
            return

        name = f"homelabos.plugins.{key}"
        module = ModuleType(name)
        module.__file__ = str(path)
        sys.modules[name] = module
        try:
            with ExitStack() as stack:
                # Read fresh source even for same-size, same-mtime package updates.
                exec(compile(path.read_bytes(), str(path), "exec"), module.__dict__)
                if not isinstance(getattr(module, "router", None), APIRouter):
                    raise ValueError("Backend must define an APIRouter named router")
                if hasattr(module, "setup"):
                    services = {}
                    if manifest.credentials:
                        services["@credentials"] = CredentialStore(settings.data_dir, key)
                    for dep in manifest.dependencies or []:
                        provider = self._modules.get(dep)
                        if hasattr(provider, "service_for"):
                            services[dep] = stack.enter_context(provider.service_for(key))
                    cleanup = module.setup(services)
                    if cleanup is not None:
                        if not callable(cleanup):
                            raise TypeError("setup must return a cleanup function or None")
                        stack.callback(cleanup)
                self._resources[key] = stack.pop_all()
        except Exception as exc:
            sys.modules.pop(name, None)
            logger.exception("[%s] backend load failed", key)
            plugin.enabled = False
            plugin.incompatible_reason = f"Backend failed to load: {exc}"
            return
        self._modules[key] = module
        self._routers[key] = module.router
        plugin.backend_loaded = True

    def get_backend_router(self, plugin_id: str) -> APIRouter | None:
        plugin = self.plugins.get(plugin_id)
        return self._routers.get(plugin_id) if plugin and plugin.enabled else None

    def summaries(self) -> list[dict]:
        rows: list[dict] = []
        for plugin in self.plugins.values():
            if self._is_hidden(plugin):
                continue
            message = plugin.incompatible_reason
            if plugin.enabled and plugin.manifest.backend and not plugin.backend_loaded:
                backend_path = plugin.directory / (plugin.manifest.backend or "main.py")
                if backend_path.is_file():
                    message = "Backend failed to load"
            rows.append(
                {
                    "id": plugin.manifest.id,
                    "name": plugin.manifest.name,
                    "version": plugin.manifest.version,
                    "enabled": plugin.enabled,
                    "bundled": self._is_bundled(plugin),
                    "message": message if not plugin.enabled or message else None,
                }
            )
        return rows

    def _is_bundled(self, plugin: LoadedPlugin) -> bool:
        try:
            return plugin.directory.resolve().is_relative_to(self.bundled_dir.resolve())
        except (ValueError, OSError):
            return plugin.directory.parent.resolve() == self.bundled_dir.resolve()

    def _is_hidden(self, plugin: LoadedPlugin) -> bool:
        return self._is_bundled(plugin) and plugin.manifest.id in HIDDEN_BUNDLED_PLUGINS

    def components(self) -> list[dict]:
        rows: list[dict] = []
        for plugin in self.plugins.values():
            if self._is_hidden(plugin) or not plugin.enabled:
                continue
            for component in plugin.manifest.components:
                if component.type not in ("widget", "app", "action"):
                    continue
                rows.append(
                    {
                        "id": component.id,
                        "plugin_id": plugin.manifest.id,
                        "type": component.type,
                        "name": component.name,
                        "icon": component.icon,
                        "entry_url": f"/apps/{plugin.manifest.id}/{component.entry}",
                        "size": component.size.model_dump() if component.size else None,
                        "min_size": component.min_size.model_dump() if component.min_size else None,
                        "settings": [s.model_dump() for s in component.settings] if component.settings else None,
                        "action_mode": component.action_mode,
                    }
                )
        return rows

    def health(self, plugin_id: str) -> dict:
        plugin = self.plugins.get(plugin_id)
        if plugin is None:
            raise HTTPException(status_code=404, detail="Plugin not found")
        if not plugin.enabled:
            return {
                "id": plugin_id,
                "status": "error",
                "message": plugin.incompatible_reason or "Plugin incompatible with this core version",
            }
        if plugin.manifest.backend and not plugin.backend_loaded:
            return {"id": plugin_id, "status": "degraded", "message": "Backend failed to load"}
        backend_path = plugin.directory / (plugin.manifest.backend or "main.py")
        if backend_path.is_file() and not plugin.backend_loaded:
            return {"id": plugin_id, "status": "degraded", "message": "Backend failed to load"}
        module = self._modules.get(plugin_id)
        if hasattr(module, "health_message"):
            message = module.health_message()
            if message:
                return {"id": plugin_id, "status": "degraded", "message": message}
        return {"id": plugin_id, "status": "ok", "message": None}


_manager: PluginManager | None = None


def get_plugin_manager(bundled_dir: Path, user_dir: Path) -> PluginManager:
    global _manager
    if _manager is None:
        _manager = PluginManager(bundled_dir, user_dir)
    return _manager


def reset_plugin_manager() -> None:
    global _manager
    if _manager is not None:
        _manager.close()
    _manager = None
