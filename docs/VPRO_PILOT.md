# vPro-KVM 0.1.0 pilot

This is an operator pilot for two pre-provisioned Intel AMT hosts. The marketplace plugin adds no widgets, launchers or settings tiles. MeshCentral owns authentication, device enrollment and remote desktop sessions. A separate HTTPS service on the Pi serves the entry page and proxies only to MeshCentral. There is no new collector or software to install on either hypervisor.

## First sign-in

1. On the management network, open `https://<Pi-management-IP>/plugins/vPro-KVM/`. The case and trailing slash matter. The path without a final slash redirects. The pilot dedicates the rest of **this HTTPS origin** to MeshCentral. Core stays on its existing port. Restrict that dashboard, plugin installation and development VNC to trusted administrators.
2. On the Pi, use the commands below from a trusted terminal. Match the first command's SHA-256 fingerprint with the browser's certificate details before entering anything. The automatically generated leaf certificate is self-signed and expires after 90 days. Replace it with a trusted certificate for regular use.
3. Choose **Sign in to MeshCentral**, enter the administrator name selected at bootstrap and use the password from the second command. Enroll a second factor, save recovery codes privately, change the bootstrap password and verify another sign-in before retiring the initial password file. Do not copy passwords, one-time codes, session cookies or AMT secrets into tickets.

```sh
sudo openssl x509 -in /etc/hos-kvm/console.crt -noout -fingerprint -sha256 -enddate
sudo cat /root/hos-mesh-initial-password
```

## Enroll the two hosts

Follow the [hardware checklist](VPRO_KVM.md#setup-checklist-for-each-ms-01-se). Keep someone at the hardware during first-use tests. Use the actual AMT management identity on the I226-LM port. PVE credentials and the monitoring token are unrelated.

- In **My Devices**, create an [Intel AMT-only group](https://docs.meshcentral.com/intelamt/) per host. Use **Add Local** with the corresponding provisioned controller. Use TLS and distinct credentials per node. Confirm management and redirection certificate identity before granting access. Stop if the configured backend cannot enforce this requirement. Do not silently downgrade transport.
- For TLS-only controllers, explicitly select TLS when adding the device. Use its AMT IP or a name resolvable from the Pi. MeshCentral 1.3.2 checks TCP 16992 when the saved TLS flag is off and 16993 when on. Its manager can retry plaintext after a timeout and direct connections may skip certificate checks. Keep plaintext ports blocked and verify trust enforcement before production use.
- Discovery uses RMCP on UDP 623. The service permits IPv4 UDP binds on any port because MeshCentral asks the kernel for an ephemeral reply port. A journal entry containing `bind EPERM 0.0.0.0` indicates a local socket restriction. Some controllers ignore RMCP even when HTTPS works. Use manual enrollment in that case.
- A working inventory on TCP 16993 does not establish KVM connectivity. Check KVM enablement, consent, the redirection listener and the management network path to TCP 16995 separately.
- Verify login, KVM support and consent on one machine first. Open **Desktop** and select Intel AMT where offered. Follow any on-site consent prompt. Confirm which machine is visible before sending input. Test the second machine separately. Keep power operations out of the pilot.
- Only during an approved maintenance window, test video and keyboard at POST, UEFI and OS handoff with the final headless wiring. Repeat with both sessions open. Record results in the [acceptance matrix](VPRO_KVM.md#assumptions-to-verify-before-development) without private addresses or identifiers.
- MeshCentral's native administrator can access controls beyond KVM. Keep this release administrator-only. Before inviting operators, verify least-privilege rights, denial of unrelated power and provisioning actions, session revocation and host isolation.

## Fresh installation on ARM64 Raspberry Pi OS

This is a manual, privileged host deployment. Installing a marketplace package alone cannot set up system users, services or TLS. Use a reviewed, administrator-owned checkout. Supply your own private wired address and management CIDR. Reserve TCP 443 for the gateway and loopback TCP 4430 for MeshCentral. Check that the selected subnet contains your workstation. The current service expects HomelabOS on loopback TCP 8000.

Prerequisites are systemd, npm with `npm ci`, Python 3, OpenSSL, curl and a current Go toolchain supporting Go 1.23. Run the following in a root shell in `scripts/vpro-kvm` on a fresh machine. Stop on any error. The package lock includes Node 24 for Linux ARM64. Its dependency overrides are specific to this MeshCentral release. Audit and retest them before upgrading.

```sh
set -eu
export KVM_BIND=192.168.10.20 KVM_NETWORK=192.168.10.0/24
admin=kvm-admin
app=/opt/hos-mesh-1.3.2
test ! -e "$app"
useradd --system --home-dir /var/lib/hos-mesh --create-home --shell /usr/sbin/nologin hos-mesh
chmod 700 /var/lib/hos-mesh
install -d -m 700 -o hos-mesh -g hos-mesh /var/lib/hos-mesh/backups
install -d -m 750 -o hos-mesh -g hos-mesh "$app"
install -m 644 package.json package-lock.json "$app/"
(cd "$app" && runuser -u hos-mesh -- npm ci --ignore-scripts --no-fund && npm audit --omit=dev)
python3 bootstrap.py "$KVM_BIND" "$admin"
chown -R root:hos-mesh "$app"
install -m 644 hos-mesh.service /etc/systemd/system/
systemctl daemon-reload
systemctl start hos-mesh
journalctl -u hos-mesh -n 20 --no-pager
```

Allow for key generation and first-start preparation. Confirm that only loopback serves the MeshCentral backend. Check that the login page responds before enabling the front end. Install **vPro-KVM** through the HomelabOS plugin store, then run these commands from the same directory.

```sh
curl -fsS -H "Host: $KVM_BIND" -H 'X-Forwarded-Proto: https' http://127.0.0.1:4430/ -o /dev/null
curl -fsS http://127.0.0.1:8000/api/plugins/vpro-kvm/status
go test ./...
CGO_ENABLED=0 go build -trimpath -o gateway .
bash install-gateway.sh
curl -fsS --cacert /etc/hos-kvm/console.crt "https://$KVM_BIND/plugins/vPro-KVM/" -o /dev/null
```

## Lifecycle and recovery

The gateway polls a loopback-only activation marker every two seconds with a two-second timeout. Removal, replacement, a failed check or a core restart closes connections including upgraded sockets. Systemd restarts the process and it waits for an active plugin before listening again. Reinstalling the plugin restores the route. Removing the plugin does not erase the private service or database. A disconnected browser can still have a valid backend session, so use MeshCentral logout and explicit account revocation when required.

- **Status** â€” `systemctl status hos-mesh hos-kvm` and `journalctl -u hos-mesh -u hos-kvm -n 50`. The plugin health check reflects the loopback socket only. Test HTTPS, login and each physical console separately.
- **Immediate shutdown** â€” `sudo systemctl disable --now hos-kvm hos-mesh`. Core and the LCD remain independent. Re-enable both units after resolving the issue.
- **Backups** â€” protect `/var/lib/hos-mesh` and `/etc/hos-kvm` separately from dashboard backups. MeshCentral automatic backups target the private `backups` directory. They can contain sensitive data. Verify recovery and use encrypted off-machine storage. Do not rerun bootstrap over existing state.
- **Address migration** â€” stop both services, back up their state, and configure the new host IP, DNS, MeshCentral certificate name and approved subnet. Replace the gateway certificate and key with a matching trusted pair. Set `KVM_BIND`, `KVM_NETWORK` and `KVM_HOST` in `/etc/hos-kvm/gateway.env`. Keep the key readable only by root and the gateway group. Restart services and verify DNS, origin checks, WebSockets and both consoles again. The gateway rejects other host headers.

## Console workflow

Sign in through the native MeshCentral tab and return to the console. Choose **Check session** if needed. The selector lists authorized Intel AMT devices, including a second node once enrolled. Select a TLS-enabled device and click **Connect**. Changing targets requires disconnecting first. Sign out in MeshCentral when finished.

- Sessions start in **View only**. Click it to enable input. Click the display to focus physical keys. The on-screen keyboard latches modifiers for the next key. Leaving the window disables input. Ctrl+Alt+Del requires confirmation. Browser and OS shortcuts can intercept physical keys, so use **Shortcuts** for firmware keys.
- Fit preserves aspect ratio. Use **1:1** for native pixels, or fullscreen for more space. Use the MeshCentral link for advanced management and virtual media.
- Power actions require a second confirmation naming the host. A sent command does not prove execution. Verify the actual state before retrying. Reset and hard off can interrupt all guests.
- Soft-off can leave AMT reachable while inventory queries take time. The console refreshes the authorized MeshCentral device list every 20 seconds, shows last reported state and starts KVM independently of inventory. It cancels pending connections after two minutes. This does not speed up the native inventory tree.
- For a headless black screen, check for BIOS display emulation. Otherwise install a permanent 1080p HDMI EDID emulator on the integrated output before a planned boot. Verify the firmware screen, boot menu and running console on each host before production. See [Intel headless KVM guidance](https://www.intel.com/content/www/us/en/support/articles/000102051.html).

The gateway serves the UI directly and uses the pinned MeshCentral browser libraries, control WebSocket and same-origin session. The relative relay alias only accepts KVM requests with TLS and server authentication. MeshCentral owns host authorization, actual AMT transport and credentials. Leave plaintext ports blocked. Retest on every MeshCentral upgrade. No embedding or framing exception is needed.

From `scripts/vpro-kvm`, run `go test ./...`. With Playwright installed, set `MESH_PUBLIC` to the absolute path of the pinned MeshCentral package's public directory and run `node console.test.cjs`. Optionally set `BROWSER_PATH` to a Chromium executable. This uses simulated WebSockets and real upstream browser scripts. Test live video and input separately on a noncritical host.
