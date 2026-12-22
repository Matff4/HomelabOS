# Pair an agent and display Proxmox VE

One collector in an unprivileged management LXC or VM can report an entire cluster. The collector reads the PVE HTTPS API and sends snapshots to the Pi. Neither the Pi nor the guests need a host SSH key. If the collector's host stops, reporting stops too.

## 1. Install and pair without a PVE token

1. Prepare Debian with a stable address, working DNS and synchronized clocks. Allow the collector to reach the Pi on TCP 8443 and your PVE HTTPS endpoint on its configured port. Use the [Agent installation commands](https://github.com/Matff4/HomelabOS-Agent#prepare-a-debian-lxc) inside the container. Verify the archive checksums.
2. Set `/etc/homelabos-agent/agent.json` to a JSON object such as the one below. Replace the hostname with a reachable address. Keep the name between 1 and 64 bytes.

```json
{"name":"Rack collector","core":"panel.example.lan:8443"}
```

3. Open **Dashboard Settings → Agents → Pair agent** on the kiosk. For a workstation, use an authorized SSH account to forward the local dashboard and open [the forwarded console](http://127.0.0.1:8000/).

```sh
ssh -N -L 127.0.0.1:8000:127.0.0.1:8000 USER@PI
```

4. In the container, run the following as root. Paste the one-use code at the pairing prompt within five minutes. Keep it out of shell history. Confirm the first report is accepted and verify the last report in **Agents**.

```sh
runuser -u homelabos-agent -- /usr/local/bin/homelabos-agent pair
runuser -u homelabos-agent -- /usr/local/bin/homelabos-agent once
systemctl enable --now homelabos-agent
```

## 2. Grant read-only access

Follow [Add Proxmox VE](https://github.com/Matff4/HomelabOS-Agent#add-proxmox-ve) for the full JSON and file permissions. Use a dedicated account and privilege-separated API token. Grant **both** principals the appropriate propagated Sys.Audit, VM.Audit and Datastore.Audit permissions on the monitored paths. Limit scope to the resources you intend to display.

Use a trusted HTTPS name, including the port if required. Omit `ca_file` for a publicly trusted endpoint. For a private CA, supply its verified public certificate and a matching hostname. Keep only the token secret in `pve.token` on the collector. Set the token ID separately in JSON. Do not copy the token to the Pi.

Run `once` again, restart the service and check the report on the kiosk. A report accepted by core can still carry a PVE error.

```sh
runuser -u homelabos-agent -- /usr/local/bin/homelabos-agent once
systemctl restart homelabos-agent
journalctl -u homelabos-agent -n 30 --no-pager
```

## 3. Build the dashboard

Install **Proxmox VE** in the plugin store. Open **Edit → +** and add the desired components.

- **Cluster** shows online nodes, CPU and RAM usage, running guests and available stores.
- **Node** shows CPU, RAM, root disk and uptime. Leave the pin field blank for a switcher. To compare machines, add a copy per node and set **Pin node by name** to each exact PVE node name. Use **Edit → gear** on the individual copy to change its assignment.
- **Guests** separates QEMU VMs and LXCs and reports stopped and other states.
- **Proxmox VE** opens the read-only inventory. Select Nodes, Guests or Storage and use the agent selector to switch clusters.

When several PVE collectors are paired, set a unique **Agent ID prefix** in each widget. Copy the prefix shown in Agents. This selects the collector independently of the node pin.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Check agent.json and name | Validate JSON locally, including commas and quotes. Check that the service account can read both files. Avoid publishing the configuration or identity. |
| Nodes visible with empty gauges or no guests | Check effective permissions and propagation for the account and its token. Verify that the API endpoint belongs to the intended cluster. |
| View on kiosk | Use the Pi console or SSH tunnel. The plugin clears displayed data on authorization failure. |
| Stale data | The browser missed consecutive core requests. The last visible snapshot is historical. Check core reachability. It clears the notice on the next valid response. |
| Agent offline | Core has received no fresh reports for 60 seconds. Check the LXC service, clock and route to 8443. A reachable collector can separately report a PVE connection error. |

To retire a collector, revoke it in **Agents**, stop its service and retire its PVE token. Revocation removes its latest report. Follow [re-pairing instructions](https://github.com/Matff4/HomelabOS-Agent#pair) before reusing a revoked collector.
