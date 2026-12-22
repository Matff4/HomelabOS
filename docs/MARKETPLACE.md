# HomelabOS Marketplace

The **HomelabOS-Plugins** repository hosts the public plugin catalog. HomelabOS fetches `index.json` from a configurable URL (default: GitHub raw on `master`).

## Catalog format (`index.json`)

```json
{
  "version": 1,
  "updated_at": "2026-06-30T12:00:00+00:00",
  "plugins": [
    {
      "id": "uptime",
      "name": "Uptime Widget",
      "version": "1.0.0",
      "description": "Shows system uptime on the dashboard.",
      "icon": "schedule",
      "tarball_url": "https://github.com/Matff4/HomelabOS-Plugins/releases/download/uptime-1.0.0/uptime-1.0.0.tar.gz",
      "api_version": 1,
      "homelabos_min": "1.0.0"
    }
  ]
}
```

| Field | Required | Notes |
|-------|----------|--------|
| `version` | yes | Catalog schema version (`1`) |
| `plugins[].id` | yes | Must match plugin `manifest.json` id |
| `plugins[].tarball_url` | yes | HTTPS URL to `.tar.gz` (root contains `manifest.json`) |
| `plugins[].version` | yes | Latest release semver |
| `plugins[].api_version` | yes | Must be `1` for HomelabOS 1.0.x |
| `plugins[].homelabos_min` | no | Minimum core version |

## HomelabOS API

```
GET /api/marketplace/catalog     → validated catalog (proxied from config marketplaceUrl)
GET /api/plugins                 → installed plugins (includes bundled flag)
POST /api/plugins/install        → { "url": "<tarball_url>" }
POST /api/plugins/{id}/update      → { "url": "<tarball_url>" }
DELETE /api/plugins/{id}         → remove user-installed plugin
```

Configure the catalog URL in **Settings → System → Plugin store URL**, or set `marketplaceUrl` in `data/config.json`.

## Plugin package layout

Tarballs must unpack to a directory containing `manifest.json` at the root (see [PLUGIN_AUTHOR.md](PLUGIN_AUTHOR.md)).

Example repo layout for **HomelabOS-Plugins**:

```
HomelabOS-Plugins/
├── index.json
├── plugins/
│   └── uptime/
│       ├── manifest.json
│       ├── main.py
│       └── src/widget.html
└── .github/workflows/
    └── release.yml          # build tarballs + update index.json
```

## Local development

Point `marketplaceUrl` at a local file URL in `data/config.json`:

```json
{
  "marketplaceUrl": "file:///opt/homelabos/tests/fixtures/marketplace-index.json"
}
```

The catalog accepts HTTP(S) package URLs. An install request can also use a local file URL for testing.

## Offline catalog

The default store merges the remote catalog with the packaged copy in `marketplace/`, preferring the higher version. It uses local packages for matching release URLs and keeps the packaged catalog available when the network fails. Custom catalog URLs retain their own selection. The Installed tab also works with no catalog response.

After rebuilding a release in an adjacent `HomelabOS-Plugins` checkout, run `python scripts/sync-marketplace.py` from HomelabOS to refresh the bundled catalog and tarballs. Use a new version for each published release.

Install dependencies first. The store rejects missing dependencies, protects providers still in use, and rolls back a failed backend activation. [GPIO Core and CPU Fan](GPIO.md) provide a working service and consumer.

## After install

Install from the shell store, then **Edit → +** to add a widget. If a widget was already on the dashboard with a load error, remove it and add again (or refresh the page).

Plugin static files and backend routes load without restarting `homelabos.service`.
