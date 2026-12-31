"""Install user plugins from tarballs into data/plugins/."""

from __future__ import annotations

import json
import logging
import shutil
import tarfile
import tempfile
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from urllib.parse import urlparse
from urllib.request import url2pathname, urlopen

from fastapi import HTTPException
from pydantic import ValidationError

from core import __version__
from core.constants import PLUGIN_API_VERSION
from core.models.manifest import PluginManifest
from core.models.registry import RegistryEntry
from core.plugins.loader import get_plugin_manager
from core.plugins.compatibility import core_meets_requirement
from core.services.credentials import CredentialStore
from core.settings import settings
from core.services.layout_cleanup import component_ids_for_plugin, remove_layout_items_for_components
from core.services.marketplace import local_package
from core.storage import config_store
from core.storage.registry_store import registry_store

logger = logging.getLogger(__name__)


class PluginInstallError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def download_package(url: str) -> bytes:
    package = local_package(url)
    if package and package.is_file():
        return package.read_bytes()
    parsed = urlparse(url)
    if parsed.scheme == "file":
        path = Path(url2pathname(parsed.path))
        if not path.is_file():
            raise PluginInstallError(f"File not found: {path}", status_code=404)
        return path.read_bytes()

    if parsed.scheme not in ("http", "https"):
        raise PluginInstallError(f"Unsupported URL scheme: {parsed.scheme or '(none)'}")

    try:
        with urlopen(url, timeout=60) as response:
            return response.read()
    except OSError as exc:
        raise PluginInstallError(f"Download failed: {exc}", status_code=502) from exc


def _find_manifest_root(extracted: Path) -> Path:
    direct = extracted / "manifest.json"
    if direct.is_file():
        return extracted

    candidates = [path.parent for path in extracted.rglob("manifest.json")]
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        raise PluginInstallError("Tarball contains multiple manifest.json files")
    raise PluginInstallError("manifest.json not found in package")


def _validate_manifest(raw: dict) -> PluginManifest:
    try:
        manifest = PluginManifest.model_validate(raw)
    except ValidationError as exc:
        raise PluginInstallError(f"Invalid manifest.json: {exc}") from exc

    if manifest.api_version > PLUGIN_API_VERSION:
        raise PluginInstallError(
            f"Plugin requires api_version {manifest.api_version}; "
            f"core supports up to {PLUGIN_API_VERSION}",
            status_code=409,
        )

    if not core_meets_requirement(manifest.requires.core if manifest.requires else None):
        required = manifest.requires.core if manifest.requires else "?"
        raise PluginInstallError(
            f"Plugin requires HomelabOS core >={required}; running {__version__}",
            status_code=409,
        )
    return manifest


def install_plugin(
    url: str,
    *,
    bundled_dir: Path,
    user_dir: Path,
    payload: bytes,
    expected_id: str | None = None,
) -> RegistryEntry:
    manager = get_plugin_manager(bundled_dir, user_dir)
    user_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix=".staging-", dir=user_dir) as tmp:
        tmp_path = Path(tmp)
        archive_path = tmp_path / "package.tgz"
        archive_path.write_bytes(payload)

        try:
            with tarfile.open(archive_path, mode="r:*") as archive:
                for member in archive.getmembers():
                    target = PurePosixPath(member.name)
                    if (target.is_absolute() or ".." in target.parts or "\\" in member.name
                            or ":" in member.name or not (member.isfile() or member.isdir())):
                        raise PluginInstallError("Unsafe path in plugin tarball")
                archive.extractall(tmp_path / "extract", filter="data")
        except tarfile.TarError as exc:
            raise PluginInstallError(f"Invalid tarball: {exc}") from exc

        plugin_root = _find_manifest_root(tmp_path / "extract")
        manifest_path = plugin_root / "manifest.json"
        try:
            raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        except ValueError as exc:
            raise PluginInstallError("Invalid manifest JSON") from exc
        manifest = _validate_manifest(raw)

        if (bundled_dir / manifest.id).is_dir():
            raise PluginInstallError(
                f"Plugin id {manifest.id!r} is bundled with core and cannot be installed",
                status_code=409,
            )

        key = manifest.id
        dest = user_dir / key
        if expected_id and key != expected_id:
            raise PluginInstallError("Update package id does not match installed plugin", 409)
        if expected_id and not dest.is_dir():
            raise PluginInstallError(f"Plugin {key!r} is not installed", 404)
        for dependency in manifest.dependencies or []:
            dep = manager.plugins.get(dependency)
            if not dep or not dep.enabled or dependency == key:
                raise PluginInstallError(f"Install or repair {dependency} first", 409)
        for relative in [manifest.backend, manifest.settings_page, manifest.web.page if manifest.web else None,
                         *(item.entry for item in manifest.components)]:
            if relative and not (plugin_root / relative).is_file():
                raise PluginInstallError(f"Missing package file: {relative}")

        entry = RegistryEntry(id=key, version=manifest.version, source=url,
                              installed_at=datetime.now(UTC))
        registry = registry_store().read()
        registry.plugins = [row for row in registry.plugins if row.id != key] + [entry]
        previous = tmp_path / "previous"
        active = {k for k, plugin in manager.plugins.items() if plugin.enabled}
        manager.unload(key)
        try:
            if dest.exists():
                dest.rename(previous)
            plugin_root.rename(dest)
            manager.discover()
            manager.warm_backend_cache()
            for plugin_id in active | {key}:
                plugin = manager.plugins[plugin_id]
                if not plugin.enabled:
                    raise PluginInstallError(f"{plugin_id}: {plugin.incompatible_reason}", 409)
            registry_store().write(registry)
        except Exception:
            manager.unload(key)
            if dest.exists() and not plugin_root.exists():
                dest.rename(plugin_root)
            if previous.exists():
                previous.rename(dest)
            manager.discover()
            manager.warm_backend_cache()
            raise
    logger.info("Installed plugin %s v%s", key, manifest.version)
    return entry


def remove_installed_plugin(plugin_id: str, *, bundled_dir: Path, user_dir: Path) -> None:
    manager = get_plugin_manager(bundled_dir, user_dir)
    if plugin_id not in manager.plugins:
        raise PluginInstallError("Unknown plugin", 404)
    dependents = manager.dependents(plugin_id)
    if dependents:
        raise PluginInstallError(f"Required by: {', '.join(dependents)}", 409)
    if (bundled_dir / plugin_id).is_dir():
        raise PluginInstallError(
            f"Plugin {plugin_id!r} is bundled with core and cannot be removed",
            status_code=409,
        )

    dest = user_dir / plugin_id
    if not dest.is_dir():
        raise PluginInstallError(f"Plugin {plugin_id!r} is not installed", status_code=404)

    component_ids = component_ids_for_plugin(dest)
    manager.unload(plugin_id)
    try:
        shutil.rmtree(dest)
    finally:
        manager.discover()
        manager.warm_backend_cache()
    CredentialStore(settings.data_dir, plugin_id).clear()
    remove_layout_items_for_components(component_ids)
    if component_ids:
        config = config_store().read()
        config.taskbarActions = [row for row in config.taskbarActions if row not in component_ids]
        config_store().write(config)
    registry = registry_store().read()
    registry.plugins = [row for row in registry.plugins if row.id != plugin_id]
    registry_store().write(registry)
    logger.info("Removed plugin %s", plugin_id)


def install_error_to_http(exc: PluginInstallError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))
