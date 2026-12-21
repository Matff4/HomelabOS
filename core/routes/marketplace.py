from fastapi import APIRouter

from core.models.marketplace import MarketplaceCatalog
from core.services.marketplace import catalog_for_store, resolve_marketplace_url
from core.storage import config_store

router = APIRouter(tags=["marketplace"])


@router.get("/api/marketplace/catalog")
def marketplace_catalog() -> MarketplaceCatalog:
    config = config_store().read()
    url = resolve_marketplace_url(
        str(config.marketplaceUrl) if config.marketplaceUrl else None
    )
    return catalog_for_store(url)
