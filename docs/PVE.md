# Direct Proxmox VE monitoring and guest management

## Touchscreen controls in 2.2

Open the HTTPS portal, choose Proxmox VE and expand **Configuration Instructions**. Existing connections remain monitoring-only until an administrator enables **Enable touchscreen management** and saves the connection again. Anyone with local kiosk access can then confirm guest operations. The HTTPS settings page deliberately exposes only the connection endpoints.

Create a dedicated PVE user and a privilege-separated token. Under Datacenter → Permissions → Roles, create the roles below. Under Permissions → Add, assign each role twice, once as a User Permission and again as an API Token Permission on the same path. The effective rights of a separated token are limited by the user.

| Role | Privileges | Path |
|---|---|---|
| HOSView | Sys.Audit, VM.Audit, Datastore.Audit | / with propagation |
| HOSGuest | VM.PowerMgmt for guest controls, VM.Backup for backups | /vms/VMID per managed guest, or /vms with propagation for all |
| HOSBackupTarget | Datastore.AllocateSpace | /storage/STORE_ID for each permitted target |

Omit unused privileges. No host power or administrator permission is required. The connection test reads inventory. It never submits tasks to check write permissions.

Use Edit → + to place **PVE Overview**, **PVE Management** and **PVE Backups**. Overview retains the original inventory component ID. Choose an online node and a guest. Reboot and shutdown are graceful requests. Starting or rebooting can apply pending configuration changes. A manual backup requests snapshot mode with compression and no pruning. Storage must be active on that node and support backup content. A container may pause briefly. Check available space and independent retention policies.

Confirmations expire after 45 seconds. The plugin checks the guest and backup destination again before submitting. If a timeout occurs, check the Proxmox task history before retrying. Recent task status is kept in memory and resets on reconfiguration or plugin restart. Closing the display app does not cancel Proxmox jobs.

References include the upstream [VM controls](https://github.com/proxmox/qemu-server/blob/master/src/PVE/API2/Qemu.pm), [container controls](https://github.com/proxmox/pve-container/blob/master/src/PVE/API2/LXC/Status.pm) and [backup permissions](https://github.com/proxmox/pve-manager/blob/master/PVE/API2/VZDump.pm).

With core 1.6+, Proxmox VE 2.1+ and the [management gateway](PORTAL.md), sign in at the Pi's HTTPS root and select **Proxmox VE**. Follow steps 3–5 below using the browser form instead of Dashboard Settings. Both interfaces manage the same encrypted connection. No collector or SSH tunnel is required for the portal.

## Connect or migrate

1. Install core 1.5+ and update **Proxmox VE** in place to 2.x. Keep your layout and existing node pins. Version 1.x required the old core agent API. The new plugin monitors one cluster directly. It ignores old agent ID filters. No token is copied automatically.
2. Use the kiosk or run `ssh -N -L 127.0.0.1:8000:127.0.0.1:8000 USER@PI` and open [the forwarded console](http://127.0.0.1:8000/). Use this exact loopback address. Keep the token out of chat, URLs, shell history and plain LAN HTTP.
3. In PVE create a dedicated read-only account and privilege-separated token. Grant both the account and token propagated Sys.Audit, VM.Audit and Datastore.Audit on the intended paths. No SSH or power rights are needed.
4. Open **Dashboard Settings → Proxmox VE**. Enter a cluster label, the HTTPS origin (for example `https://pve.example.net:8006`), token ID such as `homelabos@pve!monitor` and the secret alone. The Pi must trust the certificate and the hostname must match. Use a trusted reverse proxy or install a verified private CA in the Pi trust store. Redirects are rejected.
5. Choose **Test & save**. The Pi reads `/api2/json/cluster/resources` and requires at least one visible node before replacing the encrypted record. Check reported node and guest counts, usage gauges and inventory. Partial access can leave gauges empty even when authentication succeeds.
6. After confirming direct readings, stop a dedicated legacy collector with `systemctl disable --now homelabos-agent` inside its LXC if no longer needed. Do not revoke a token reused by the new plugin. Remove redundant secret copies securely when retiring the collector.

## Dashboard

Use **Edit → +** to add components.

- **Storage** shows available stores, the fullest measured store and the number at least 85% full. Capacity is per store to avoid adding overlapping storage pools.
- **Tasks** counts recent actions submitted from this Pi, including active, completed and review-needed jobs. The latest status appears below the dials.

- **Cluster** shows online nodes, CPU and RAM usage, running guests and available stores.
- **Node** shows CPU, RAM, root disk and uptime. Leave the pin field blank for a switcher. To compare machines, add a copy per node and set **Pin node by name** to each exact PVE node name. Use **Edit → gear** on the individual copy to change its assignment.
- **Guests** separates QEMU VMs and LXCs and reports stopped and other states.
- **Proxmox VE** opens the read-only inventory. Select Nodes, Guests or Storage. Polling is shared by all tiles and runs every 15 seconds.

## Storage and trust

The Pi stores encrypted records and a local key under `data/credentials/` with owner-only permissions. Both are excluded from standard backups. Keep a separate protected backup or re-enter credentials after restore. A local key protects against accidental exposure of an individual record. Anyone controlling the service account, root, or installed Python plugins can access these secrets. Review plugins before installing. The local console is trusted. Use **Forget connection** to remove a saved record. This does not revoke the token upstream.

## Optional Agents plugin

Install **Agents** only when a collector is required. Restrict its listener to trusted collectors on TCP 8443 (HOMELABOS_AGENT_PORT). Use **Dashboard Settings → Agents** to pair, view last report times or revoke. Follow the [collector guide](https://github.com/Matff4/HomelabOS-Agent#pair). The plugin reuses the CA and registry in `data/agents`, excluded from normal backups. Uninstall closes the listener and removes the settings tile while preserving enrollment files for reuse. Direct PVE works independently. Set AGENT_BIN to a native collector build to include the TLS interoperability test in pytest.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Nodes visible with empty gauges or no guests | Check effective permissions and propagation for the account and its token. Verify that the API endpoint belongs to the intended cluster. |
| View on kiosk | Use the Pi console or SSH tunnel. The plugin clears displayed data on authorization failure. |
| Stale data | The browser missed consecutive core requests. The last visible snapshot is historical. Check core reachability. It clears the notice on the next valid response. |
| Stale PVE response | Check connectivity and TLS. Transient errors retain the last reading for up to 60 seconds. HTTP 401 and 403 clear it immediately. |
