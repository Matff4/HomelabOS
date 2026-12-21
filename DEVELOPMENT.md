# HomelabOS — Platform Development Guide

See [ROADMAP.md](ROADMAP.md) for architecture and phases.

**Frozen contracts (Phase 0):** [docs/CONTRACTS.md](docs/CONTRACTS.md)

**Plugin authoring (Phase 3):** [docs/PLUGIN_AUTHOR.md](docs/PLUGIN_AUTHOR.md)

**Marketplace (Phase 5):** [docs/MARKETPLACE.md](docs/MARKETPLACE.md)

## Local development

On your **laptop** (not the Pi), run the API without kiosk hardware:

```bash
python3 -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
pip install pytest httpx
HOMELABOS_DEV=1 python -m core
```

Or: `python scripts/dev.py` (sets `HOMELABOS_DEV=1` and creates `.venv` if missing).

`HOMELABOS_DEV=1` means:
- **`dev: true`** in `/api/health`
- **`mock_hal: true`** — no GPIO / Pi hardware required
- **Uvicorn auto-reload** when Python files change

Open http://localhost:8000

Quick API checks:

```bash
curl -s http://localhost:8000/api/health
curl -s http://localhost:8000/api/system/stats
curl -s http://localhost:8000/api/plugins
pytest
```

## Regression checks

Run `python -m pytest` for API tests including real release archives, mock GPIO, rollback, cold starts and cleanup. After building the shell and SDK, run the browser checks from `shell/`.

```bash
npm run typecheck
npx playwright install chromium
npm test
```

The test launches a temporary local API with isolated data and simulated hardware, exercises the dashboard at 1280 × 400, and checks both close paths and cursor behavior. Set `BROWSER_CHANNEL=msedge` to use an installed Edge browser.

The kiosk launcher uses `?kiosk=true`. The Cage service sets `XCURSOR_PATH` to a private theme containing a one-pixel transparent Xcursor named `left_ptr`. This hides the startup pointer even before the first motion event. Verify the compositor layer with `grim -c` from the kiosk session.

## JSON schemas

Pydantic models in `core/models/` are the source of truth. Regenerate after model changes:

```bash
python scripts/generate_schemas.py
pytest
```

## Shell development

```bash
cd shell && npm install && npm run dev
# Proxies /api and /apps to :8000
```

Production build (also builds plugin SDK into `shell/dist/sdk/`):

```bash
cd shell && npm install && npm run build
```

Scaffold a new plugin:

```bash
python scripts/create-plugin.py my-sensor --name "My Sensor"
```

After deploy (`homelabos-update`), the kiosk serves the built shell from `/`.

## Fresh Pi install (production)

One-liner — first install only:

```bash
curl -fsSL https://raw.githubusercontent.com/Matff4/HomelabOS/refs/heads/master/install.sh | sudo bash
```

Updates:

```bash
homelabos-update
homelabos-update --dev-vnc
```

Dev VNC status: `sudo /opt/homelabos/scripts/dev-vnc.sh status`

The installer detects the user who ran `sudo` and installs to `/opt/homelabos`.

Developer options (only when running from a local clone):

```bash
sudo bash install.sh --in-place   # skip copy to /opt
sudo bash install.sh --skip-kiosk # API only (no Cage/Chromium)
sudo bash install.sh --skip-build # skip npm build
```
