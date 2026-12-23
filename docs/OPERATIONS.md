# HomelabOS operator guide

Start with the [Pi installation and update commands](../README.md). On a new panel, get Uptime working first. Then add the integrations that match your hardware. The dashboard, VNC and plugin installation interface belong on a trusted administration network. Installed plugins run code on the Pi.

## Set up the panel

1. Open the gear on the taskbar. **Appearance** controls the theme, accent and bar sizes. **System** controls clock format, RAM units and the plugin store URL. Leave the URL blank for the default catalog. **Display** controls [dimming, sleep and wake](DISPLAY.md). Installed plugins may add settings pages on the local console. Save changes in each section before leaving it.
2. Open **Plugin store** on the kiosk or through a [loopback SSH tunnel](PVE.md). Install providers before their consumers using the table below. Backend services run without a dashboard tile. Use the Installed view to check versions or remove plugins. Remove consumers before their providers.
3. Choose a pane with the arrows. Tap the pencil, then **+** and select a component. Drag by the tile header or use its resize handle. Adding tries the default size first, then a smaller permitted size. If there is no space, resize existing tiles or use the add-pane control in edit mode. There are up to eight panes. When an older layout contains overlapping tiles, core tries another free location on that pane, then another pane. If all eight panes lack room, it preserves the existing entries.
4. Configure a widget using its gear in edit mode. Each copy saves its own settings. Adding a widget leaves Dashboard Settings unchanged.
5. Exit edit mode with the pencil. Open a fullscreen app by tapping its launcher. The taskbar hides editing, store and settings controls while the app is open. Close it with **×** to return to the dashboard.

## Plugin directory

| Store entry | Install first | How to use it | First check |
| --- | --- | --- | --- |
| [vPro-KVM pilot](VPRO_PILOT.md) | Private MeshCentral service and fixed HTTPS gateway | Open `/plugins/vPro-KVM/` on the management HTTPS origin. It has no LCD components. | Check backend status, certificate fingerprint and sign-in separately. |
| Uptime | None | Add **Uptime**. Set a custom title on each copy if needed. | Host uptime and CPU usage refresh from the Pi's system statistics. This measures the Pi, even when viewing from another computer. |
| [GPIO Core](GPIO.md) | Prepare the Pi's pin and PWM configuration | Install once. Other plugins request GPIO resources through it. There is no launcher. | Inspect `/api/plugins/gpio-core/pins` for ownership. Stop conflicting pin controllers before handover. |
| [CPU Fan](GPIO.md#operation) | GPIO Core and the PWM boot service | Add **CPU Fan**. Start in Auto and verify temperature, RPM and duty. Manual presets last until Auto or plugin restart. | A missing tach reading can trigger full duty. Check the physical fan and pin routing. Removing a tile leaves cooling active. |
| [Database Core](SMART_PDU.md#database-core) | None | Install once. Each consumer creates and manages its own SQLite database. No tile or database credentials are required. | After the first sample, check the consumer's history. A plugin update or removal preserves the database. |
| [SmartPDU](SMART_PDU.md) | Database Core and a compatible USB controller | Add **Rack Power** and **Power History**. Tap a history range to change the chart. The **Cycle rack** shortcut is optional. | Check Live and a progressing timestamp. Wait for two 15-second sample intervals. Never use Cycle rack to test communication. |
| [Proxmox VE](PVE.md) | Read-only API token in Dashboard Settings → Proxmox VE | Add **PVE Cluster**, **PVE Node**, **PVE Guests** or the fullscreen **Proxmox VE** inventory. | Compare totals with the resources the API token can view. |
| Agents (optional) | None | Pair or revoke collectors under **Dashboard Settings → Agents**. | Verify the last report and restrict TCP 8443 to collectors. |

For a 12-column dashboard, try a 6×2 power chart beside a 4×2 meter on one pane. Use three 4×2 PVE tiles on another. Place the inventory launcher in the remaining row. Keep destructive actions away from frequently tapped controls.

## Operating checks

Run these on the Pi. The dashboard health response checks core availability. The plugin endpoints distinguish a running service from a missing sensor or collector.

```sh
curl -fsS http://127.0.0.1:8000/api/health
curl -fsS http://127.0.0.1:8000/api/plugins
systemctl is-active homelabos homelabos-kiosk
journalctl -u homelabos -u homelabos-kiosk -n 60 --no-pager
```

- **Dashboard works but one plugin fails.** Check its dependencies and `/api/plugins/<id>/health`. For PVE, follow the local console instructions in the [collector guide](PVE.md).
- **Screen is black.** Tap once and wait for wake. Follow [display recovery](DISPLAY.md#recovery) if it stays dark. A kiosk restart discards temporary selections.
- **Before updates.** Back up configuration, layout and databases. Protect `data/credentials` and `data/agents` separately. The former contains local encrypted tokens and the key. Both are excluded from dashboard backups. Keep agent identities and PVE secrets private. The clear-panes action removes layout data.
- **After updates.** Check plugin versions, verify the expected tiles on each pane and wait for fresh sensor and agent timestamps. Test a sleep and wake with a nondefault history range.

For contributors, see the [marketplace format](MARKETPLACE.md), [plugin author guide](PLUGIN_AUTHOR.md) and [web-only vPro console requirements](VPRO_KVM.md).
