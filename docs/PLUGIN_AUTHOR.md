# HomelabOS — Plugin author guide

Build widgets and backend routes that run inside the HomelabOS kiosk. This guide covers bundled plugins in `apps/` (shipped with core) and the same layout used for user-installed plugins in Phase 4+.

**Contracts:** [CONTRACTS.md](CONTRACTS.md) · **Roadmap:** [../ROADMAP.md](../ROADMAP.md)

---

## Add a browser page

On core 1.6+, opt in to the [HTTPS management portal](PORTAL.md) with a top-level manifest property. This is independent of kiosk components and `settings_page`.

```json
{
  "web": {
    "icon": "hub",
    "description": "Set up monitoring.",
    "page": "src/web.html",
    "routes": {"connection": ["GET", "PUT"]}
  }
}
```

Enabled pages appear at `/plugins/<id>/` for MFA-enrolled administrators. The gateway owns the native vPro-KVM path. Package the page as a self-contained HTML fragment with inline styles and scripts. Use `--accent` and the root `.light` class. External resources, direct fetches and form navigation are blocked. Handle form submissions with `preventDefault()` and keep secrets out of markup, logs, storage and replies. The underlying kiosk may serve the static file publicly.

The gateway injects `await portal("connection")` for GET or `await portal("connection", "PUT", data)` for JSON changes. The parent restricts calls to the current plugin's declared route names and methods. Implement the corresponding `/api/plugins/<id>/connection` endpoint with `Depends(console)` from `core.console`. Validate inputs again in the backend. Requests carry no query strings and accept at most 8 KiB of JSON for PUT or POST. Return JSON with status 200, 400 or 409, or an empty 204. No redirects, arbitrary target URLs or custom headers are forwarded. See the PVE and QDevice packages for examples.

## Quick start

From the repo root:

```bash
python scripts/create-plugin.py my-sensor --name "My Sensor"
```

This creates `apps/my-sensor/` with `manifest.json`, `main.py`, and `src/widget.html`.

**Local dev:**

```bash
HOMELABOS_DEV=1 python -m core
# open http://localhost:8000 → Edit → + → add your widget
```

**On the Pi:** copy or merge into `/opt/homelabos/apps/`, then `homelabos-update`.

---

## Plugin layout

```
apps/my-sensor/
├── manifest.json       # Required — id, components, api_version
├── main.py             # Optional — FastAPI router mounted at /api/plugins/my-sensor/
└── src/
    └── widget.html     # Widget UI (iframe)
```

Rules:

- Folder name **must match** `manifest.id` (e.g. `tests/fixtures/apps/demo` ↔ `"id": "demo"`).
- Widget HTML is served at `/apps/{plugin_id}/{entry path}`.
- Backend routes mount at `/api/plugins/{plugin_id}/…` when `main.py` exports `router`.

---

## manifest.json

Validated against `PluginManifest` (`core/models/manifest.py`). Minimal example:

```json
{
  "id": "my-sensor",
  "name": "My Sensor",
  "version": "1.0.0",
  "api_version": 1,
  "backend": "main.py",
  "components": [
    {
      "id": "my_sensor_widget",
      "type": "widget",
      "name": "Sensor",
      "icon": "sensors",
      "entry": "src/widget.html",
      "size": { "w": 2, "h": 2 },
      "min_size": { "w": 2, "h": 2 }
    }
  ]
}
```

| Field | Notes |
|-------|--------|
| `id` | Lowercase slug: `^[a-z][a-z0-9-]*$` |
| `version` | Semver `x.y.z` |
| `api_version` | Must be `1` for HomelabOS 1.0.x (see [api_version](#api_version-compatibility)) |
| `backend` | Python module path relative to plugin root; omit if no API |
| `requires.core` | Optional minimum core semver (enforced on install in Phase 4) |
| `dependencies` | Required plugin IDs, loaded first. See [services and GPIO](GPIO.md). |
| `components[].id` | Globally unique across all plugins |
| `components[].type` | `widget`, `app`, or `action` — see [Component types](#component-types) |
| `components[].entry` | HTML path relative to plugin root |
| `components[].icon` | Material Symbols name (see shell taskbar) |
| `components[].size` | Default grid footprint when added from drawer (`widget` only) |
| `components[].min_size` | Minimum w×h in edit mode (`widget` only) |
| `components[].action_mode` | `momentary`, `toggle` or `confirm` (`action` only) |
| `components[].settings` | Declarative fields for manifest-based settings form (`widget`) |

The shell serves the full [Material Symbols Rounded](https://developers.google.com/fonts/docs/material_symbols) font locally. Manifest icons use ligature names such as `power_settings_new`. No internet connection is required. The bundled Google Fonts v392 WOFF2 uses optical size 24, weight 400, fill 1 and grade 0. Its Apache 2.0 license ships at `/assets/material-symbols-LICENSE.txt`.

Reference plugins live under [tests/fixtures/apps](../tests/fixtures/apps) for integration tests only. See [GPIO](GPIO.md) and [SmartPDU](SMART_PDU.md) for real services and consumers.

---

## Component types

HomelabOS supports three component types. A single plugin may export more than one component (e.g. two shortcut icons in one package).

### Widget (`type: "widget"`)

Dashboard tiles in the GridStack workspace. Users add them via **Edit → +**.

- `size` / `min_size` — grid footprint (cells).
- `settings` — optional declarative fields; the shell renders a form in **Edit → gear** for each widget instance. These fields never register Dashboard Settings tiles.
- Runs in a same-origin iframe with widget chrome (title bar, remove in edit mode).
- See [`tests/fixtures/apps/demo-widget/`](../tests/fixtures/apps/demo-widget/) for SSE stats + manifest settings.

### Backend credentials and plugin-wide settings (core 1.5+)

Set `requires.core` to `1.5.0` or later. Declare `"settings_page": "src/settings.html"` to opt into one Dashboard Settings tile per installed plugin. This iframe receives theme and accent query parameters. Include the SDK. No widget is necessary. For an example see Proxmox VE 2 or Agents.

Declare `"credentials": true` to receive `services["@credentials"]` in backend `setup(services)`. The loader binds the plugin ID. Use `read()` for a dictionary or None, `write(mapping)` to atomically replace it after testing, and `clear()` to forget it. Uninstall clears the record. Update preserves it. See [storage and trust limits](PVE.md).

Protect sensitive routes with `Depends(console)` from `core.console`. Use same-origin requests with header `X-HomelabOS: console`. Mutations require the matching loopback Origin. Never put secrets in widget settings, URLs, logs or API responses. Handle input validation privately so error messages cannot echo a token.

### Action (`type: "action"`)

Homescreen shortcut — a **1×1 launcher icon** on the grid (not the taskbar). Users add via **Edit → +**.

| `action_mode` | Behaviour |
|---------------|-----------|
| `momentary` | Fires on each tap (monostable). |
| `toggle` | Bistable on/off; tile shows `active` styling when on. |

Backend contract (shell → plugin):

```
POST /api/plugins/{plugin_id}/action/{component_id}
Body: { "mode": "momentary" | "toggle" }
Response: { "ok": true, "state": "<plugin-defined>", "active"?: boolean }
```

For `confirm` actions the shell first posts an empty JSON object to the action URL with `/prepare` appended. Return a `message` and a short-lived `token`. Only confirmation sends the action POST with mode `confirm` and that token. The backend must enforce expiry, replay protection and authorization.

Optional state sync for toggle shortcuts:

```
GET /api/plugins/{plugin_id}/action/{component_id}/state
Response: { "ok": true, "state": "on"|"off"|…, "active": boolean }
```

Reference: [`tests/fixtures/apps/demo-buttons/main.py`](../tests/fixtures/apps/demo-buttons/main.py) — `demo_pulse` (momentary) and `demo_lamp` (toggle) in one plugin.

`entry` HTML is optional (dev preview only); the shell draws the grid icon from manifest `name` + `icon`.

### App (`type: "app"`)

Homescreen launcher — a **1×1 icon** on the grid. Tap opens a **fullscreen view** over the workspace (everything below the taskbar), like launching an app on a phone.

- Taskbar shows **Homelab OS › App name** and a close (✕) control; CPU/RAM badges hide while the app is open.
- No iframe on the grid tile — only the launcher icon.
- Fullscreen iframe uses SSE relay (same as widgets).
- Close from taskbar ✕ or `HomelabOS.closeApp()` inside the app.
- Reference: [`tests/fixtures/apps/demo-app/`](../tests/fixtures/apps/demo-app/).

---

## Backend (Python)

`main.py` must expose a FastAPI `APIRouter` named `router`:

```python
from fastapi import APIRouter

router = APIRouter()


@router.get("/status")
async def status() -> dict[str, str]:
    return {"ok": "true"}
```

Call from a widget:

```javascript
HomelabOS.fetch('/api/plugins/my-sensor/status')
  .then((r) => r.json())
  .then(console.log);
```

Use same-origin relative URLs. The kiosk serves shell + API on one origin.

Publish SSE events from backend (optional):

```python
from core.events.bus import get_event_bus
from core.constants import SSEChannel

await get_event_bus().publish(
    SSEChannel.plugin("my-sensor", "reading"),
    {"temp_c": 42.0},
)
```

Widgets subscribe via `HomelabOS.subscribe('plugin.my-sensor.reading', fn)`.

---

## Widget UI (browser)

Widgets run in **sandboxed iframes**. Include the SDK:

```html
<script src="/sdk/homelabos-sdk.js"></script>
```

### SDK surface

```javascript
HomelabOS.version          // "1.0.0"
HomelabOS.platform         // { kiosk, theme, accent, coreVersion, … }
HomelabOS.fetch(url, opts) // same-origin fetch
HomelabOS.subscribe(ch, fn) // SSE relay from shell
HomelabOS.getConfig()      // per-instance config object (widgets)
HomelabOS.saveConfig(obj)  // persist → layout.json via shell
HomelabOS.closeApp()       // close fullscreen app overlay (apps only)
```

### iframe query params (set by shell)

| Param | Purpose |
|-------|---------|
| `kiosk=true` | Hide chrome meant for dev preview |
| `theme` | `dark` or `light` |
| `accent` | Accent color name or `#hex` |
| `instance` | Widget instance id |

### Live stats example

```javascript
HomelabOS.subscribe('system.stats', (data) => {
  cpuEl.textContent = data.cpu_percent.toFixed(1) + '%';
});
```

### Per-instance config

Shell sends initial config on load (`WIDGET_CONFIG`). Users edit via **Edit → gear icon → JSON editor**, or your widget can call `saveConfig`:

```javascript
const cfg = HomelabOS.getConfig();
if (cfg.title) titleEl.textContent = cfg.title;

await HomelabOS.saveConfig({ ...cfg, title: 'Custom title' });
```

Common keys: `title` (shown in widget header when set).

### Styling

- Use `background: transparent` on `body` — the shell draws the card chrome (border, radius, header).
- Set `color-scheme` or listen for `OS_THEME_UPDATE` via CSS variables (`--accent` is updated by the SDK).

---

## Layout grid

When a user adds your widget, the shell stores a `LayoutItem`:

| Field | Meaning |
|-------|---------|
| `instance_id` | Unique on dashboard |
| `component_id` | Your `components[].id` |
| `x`, `y`, `w`, `h` | GridStack cells |
| `pane` | Workspace pane (0 today) |
| `config` | Your per-instance JSON |

Grid capacity comes from the **physical display**; tile pixel size from the **browser viewport**. Design widgets to reflow inside the iframe — avoid fixed pixel layouts.

---

## Testing

### Laptop (no Pi)

```bash
python scripts/dev.py
pytest
curl -s http://localhost:8000/api/plugins
curl -s http://localhost:8000/api/components
curl -s http://localhost:8000/api/plugins/smart-pdu/status
```

Shell dev server (hot reload UI):

```bash
cd shell && npm run dev
```

### Raspberry Pi

1. Deploy plugin under `/opt/homelabos/apps/<id>/`.
2. `homelabos-update` (rebuilds shell, restarts services).
3. Optional: `homelabos-update --dev-vnc` and connect VNC to verify layout.

Check plugin health: `GET /api/plugins/{id}/health`.

---

## api_version compatibility

| HomelabOS core | Supported `manifest.api_version` | SDK |
|----------------|--------------------------------|-----|
| 1.0.x | `1` only | `1.0.0` at `/sdk/homelabos-sdk.js` |

- **`api_version`** describes the manifest + loader contract, not your plugin’s own `version`.
- Core rejects manifests that fail Pydantic validation (wrong `api_version` literal, bad shapes).
- **Phase 4 install** will reject plugins whose `api_version` exceeds what core supports.
- A future **`api_version: 2`** would ship with HomelabOS 2.x and may change manifest fields or SDK messages — bump together and document in CONTRACTS.

Optional `requires.core` (semver) will gate install when the marketplace API lands.

---

## Checklist before shipping

- [ ] `manifest.id` matches folder name
- [ ] `components[].id` is unique across all installed plugins
- [ ] `api_version: 1`
- [ ] Widget works at minimum `min_size`
- [ ] Widget handles missing/empty `config`
- [ ] Action routes return `ok` + sensible `state`; toggle actions expose `/state` if needed
- [ ] Fullscreen apps call `HomelabOS.closeApp()` or provide in-app navigation
- [ ] Backend errors return sensible HTTP status codes
- [ ] No hard-coded `localhost` URLs — use relative paths
- [ ] Tested in kiosk mode (`?kiosk=true`) and edit mode

---

## What’s next (platform)

- **Phase 4** — install/update/delete API (`data/plugins/`, `registry.json`) ✅
- **Phase 5** — in-shell store + [HomelabOS-Plugins](https://github.com/Matff4/HomelabOS-Plugins) catalog
- **Future** — `REQUEST_SETTINGS` iframe protocol (v1 parity)

### After install

Install from the store, then add widgets via **Edit → +**. No service restart is required — static assets and backend routes hot-load after install.
