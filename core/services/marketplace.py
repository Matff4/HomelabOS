"""Fetch and validate marketplace catalog JSON."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import url2pathname, urlopen

from fastapi import HTTPException
from pydantic import ValidationError

from core.constants import DEFAULT_MARKETPLACE_URL
from core.models.marketplace import MarketplaceCatalog
from core.plugins.compatibility import semver_tuple
from core.settings import settings

logger = logging.getLogger(__name__)


def resolve_marketplace_url(configured: str | None) -> str:
    if configured:
        return configured
    return DEFAULT_MARKETPLACE_URL


def fetch_marketplace_catalog(url: str) -> MarketplaceCatalog:
    try:
        payload = _download(url)
    except OSError as exc:
        logger.warning("Marketplace fetch failed for %s: %s", url, exc)
        raise HTTPException(status_code=502, detail=f"Failed to fetch marketplace catalog: {exc}") from exc

    try:
        raw = json.loads(payload)
        return MarketplaceCatalog.model_validate(raw)
    except (json.JSONDecodeError, ValidationError) as exc:
        logger.warning("Invalid marketplace catalog from %s: %s", url, exc)
        raise HTTPException(status_code=502, detail="Marketplace catalog is invalid") from exc


def _download(url: str) -> bytes:
    parsed = urlparse(url)
    if parsed.scheme == "file":
        path = url2pathname(parsed.path)
        with open(path, "rb") as handle:
            return handle.read()

    if parsed.scheme not in ("http", "https"):
        raise OSError(f"Unsupported URL scheme: {parsed.scheme or '(none)'}")

    with urlopen(url, timeout=5) as response:
        return response.read()


def offline_catalog() -> MarketplaceCatalog:
    index = settings.root_dir / "marketplace" / "index.json"
    if not index.is_file():
        return MarketplaceCatalog()
    return MarketplaceCatalog.model_validate_json(index.read_bytes())


def local_package(url: str) -> Path | None:
    for item in offline_catalog().plugins:
        if str(item.tarball_url) == url:
            return settings.root_dir / "marketplace" / "releases" / f"{item.id}-{item.version}.tar.gz"
    return None


def catalog_for_store(url: str) -> MarketplaceCatalog:
    if url != DEFAULT_MARKETPLACE_URL:
        return fetch_marketplace_catalog(url)
    local = offline_catalog()
    try:
        catalog = fetch_marketplace_catalog(url)
    except HTTPException:
        if not local.plugins:
            raise
        return local
    entries = {item.id: item for item in catalog.plugins}
    for item in local.plugins:
        if item.id not in entries or semver_tuple(item.version) > semver_tuple(entries[item.id].version):
            entries[item.id] = item
    catalog.plugins = list(entries.values())
    if local.updated_at and (not catalog.updated_at or local.updated_at.timestamp() > catalog.updated_at.timestamp()):
        catalog.updated_at = local.updated_at
    return catalog
