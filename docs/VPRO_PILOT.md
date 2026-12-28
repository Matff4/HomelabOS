# vPro-KVM 0.1.0 pilot

This is an operator pilot for two pre-provisioned Intel AMT hosts. The marketplace plugin adds no widgets, launchers or settings tiles. MeshCentral owns authentication, device enrollment and remote desktop sessions. A separate HTTPS service on the Pi serves the entry page and proxies only to MeshCentral. There is no new collector or software to install on either hypervisor.

## First sign-in

1. Visit `https://<Pi-management-IP>/` on the management network. The gateway redirects to `/plugins/vPro-KVM/`. Core stays on its existing port. Restrict dashboard access, plugin installation and development VNC to trusted administrators.
2. On the Pi, use the commands below from a trusted terminal. Match the first command's SHA-256 fingerprint with the browser's certificate details before entering anything. The automatically generated leaf certificate is self-signed and expires after 90 days. Replace it with a trusted certificate for regular use.
3. Use the existing administrator username and password. For fresh installs, use the generated password from the second command and store it securely. Supply your current authenticator code if already enrolled. Otherwise leave the code blank and follow the setup prompt. Save the private setup key in your authenticator as a time-based account, then enter its six-digit code. Verify another sign-in before retiring the initial password file. Never put credentials or setup keys into tickets.

```sh
sudo openssl x509 -in /etc/hos-kvm/console.crt -noout -fingerprint -sha256 -enddate
sudo cat /root/hos-mesh-initial-password
```

## Enroll the two hosts

Follow the [hardware checklist](VPRO_KVM.md#setup-checklist-for-each-ms-01-se). Keep someone at the hardware during first-use tests. Use the actual AMT management identity on the I226-LM port. PVE credentials and the monitoring token are unrelated.

- Choose **Add host** and select an existing AMT group or **Create group**. Enter a unique display name, the provisioned controller's IPv4 address in the management subnet, and its MEBx admin password. TLS is selected automatically. Do not enroll an existing device twice.
- MeshCentral 1.3.2 checks TCP 16992 when the saved TLS flag is off and 16993 when on. Its manager can retry plaintext after a timeout and direct connections may skip certificate checks. Keep plaintext ports blocked and verify trust enforcement before production use.
- Discovery uses RMCP on UDP 623. The service permits IPv4 UDP binds on any port because MeshCentral asks the kernel for an ephemeral reply port. A journal entry containing `bind EPERM 0.0.0.0` indicates a local socket restriction. Some controllers ignore RMCP even when HTTPS works. Use manual enrollment in that case.
- A working inventory on TCP 16993 does not establish KVM connectivity. Check KVM enablement, consent, the redirection listener and the management network path to TCP 16995 separately.
- Select a host and choose **Connect**. Confirm its identity and any local consent prompt before enabling input. Test the second machine separately.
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

The gateway polls a loopback-only activation marker every two seconds with a two-second timeout. Removal, replacement, a failed check or a core restart closes connections including upgraded sockets. Systemd restarts the process and it waits for an active plugin before listening again. Reinstalling the plugin restores the route. Removing the plugin does not erase the private service or database. Sign out explicitly before leaving a shared workstation. Closing a tab alone leaves the session usable until expiration.

- **Status** — `systemctl status hos-mesh hos-kvm` and `journalctl -u hos-mesh -u hos-kvm -n 50`. The plugin health check reflects the loopback socket only. Test HTTPS, login and each physical console separately.
- **Immediate shutdown** — `sudo systemctl disable --now hos-kvm hos-mesh`. Core and the LCD remain independent. Re-enable both units after resolving the issue.
- **Backups** — protect `/var/lib/hos-mesh` and `/etc/hos-kvm` separately from dashboard backups. MeshCentral automatic backups target the private `backups` directory. They can contain sensitive data. Verify recovery and use encrypted off-machine storage. Do not rerun bootstrap over existing state.
- **Address migration** — stop both services, back up their state, and configure the new host IP, DNS, MeshCentral certificate name and approved subnet. Replace the gateway certificate and key with a matching trusted pair. Set `KVM_BIND`, `KVM_NETWORK` and `KVM_HOST` in `/etc/hos-kvm/gateway.env`. Keep the key readable only by root and the gateway group. Restart services and verify DNS, origin checks, WebSockets and both consoles again. The gateway rejects other host headers.

## Console workflow

The host selector lists authorized Intel AMT devices. Choose a TLS-enabled device and click **Connect**. Disconnect video before changing targets. **Sign out** ends the web session and closes video and serial connections. The Pi keeps serving any attached ISO.

- Input starts in **View only**. Switch to **Input on** once to remember that choice in this browser for this account, host and mode. Switching back saves view-only. Focus the display for physical keys. Losing focus releases keys and stops repeats. The on-screen keyboard latches modifiers for one chord. Ctrl+Alt+Del requires confirmation.
- For a powered-off host choose **Power → Power on to BIOS**. For a running host **Reset to BIOS** immediately interrupts guests and can lose data. Verify the name and address before confirming. Both request one-time BIOS/UEFI setup through Intel AMT and initiate the power action immediately. There is no deferred setting or automatic keypress. Video opens automatically in Video mode. The request can be sent in view-only mode and while video is disconnected. A sent request does not confirm firmware acceptance. Check the console before retrying. **Shortcuts → Repeat Del** is a manual fallback that sends keys for up to 12 seconds. Stop it as soon as setup appears.
- **Fit** tracks the available viewport. Select **100%** for native dimensions or **150%** or **200%** for larger text. The default 8-bit mode prioritizes 4K detail. **Settings → Use 16-bit color** reconnects video with richer color for lower resolutions. Switch back with **Use 8-bit detail**. Refresh video requests a full frame. Reconnect video opens a fresh relay.
- The footer gives the incoming framebuffer dimensions, zoom, requested depth and AMT downsampling status. **Detail unknown** means firmware has not reported its state. A 2048 × 1080 stream can be a downsampled 4096 × 2160 desktop. Zoom cannot restore missing strokes. Check the active Linux framebuffer with `cat /sys/class/graphics/fb0/virtual_size` when available. If downsampling persists, try a 1080p host mode or 1080p-only HDMI emulator. See [Intel KVM limits](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/WordDocuments/kvmandintelamt.htm) and [RFB extensions](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/WordDocuments/RFB_Extensions.htm).
- After power-on or reset with video open, or when live video drops, recovery allows up to ten video retries in two minutes. It stays armed after the splash screen. Power remains available during recovery. Disconnect or cancel recovery to stop. No power command, keystroke or ISO operation is replayed. A blank display alone cannot distinguish an idle console from a missing monitor.
- **Settings** groups video recovery, ISO management and host enrollment. **Account** groups password, MFA status and sign-out. Recovery or replacement of an authenticator requires backend administration.
- Power actions require a second confirmation naming the host. A sent command does not prove execution. Verify the actual state before retrying. Reset and hard off can interrupt all guests.
- Soft-off can leave AMT reachable while inventory queries take time. The console refreshes the authorized MeshCentral device list every 20 seconds, shows last reported state and starts KVM independently of inventory. It cancels pending connections after two minutes. This does not speed up the native inventory tree.
- For a headless black screen, check for BIOS display emulation. Otherwise install a permanent 1080p HDMI EDID emulator on the integrated output before a planned boot. Verify the firmware screen, boot menu and running console on each host before production. See [Intel headless KVM guidance](https://www.intel.com/content/www/us/en/support/articles/000102051.html).

The gateway sends login fields to MeshCentral on loopback and checks the authenticated control socket. The browser receives an HTTP-only session cookie and the signed-in account name for local preferences. The gateway keeps the private cookies and control socket in memory. Public routes are limited to console assets, specific commands and authorized redirection. The native interface and arbitrary control commands are unavailable. This pilot supports authenticator apps. Forgotten password recovery and advanced account management still require backend administration. MeshCentral owns host authorization, transport and credentials. Leave plaintext ports blocked and retest after upgrades.

From `scripts/vpro-kvm`, run `go test ./...`. With Playwright installed, set `MESH_PUBLIC` to the absolute path of the pinned MeshCentral package's public directory and run `node console.test.cjs`. Optionally set `BROWSER_PATH` to a Chromium executable. This uses simulated WebSockets and real upstream browser scripts. Test live video and input separately on a noncritical host.

## Recovery media

In **Settings → Manage ISO**, choose a local image and click **Save to Pi** once. Administrators share an 8 GiB library in `/var/lib/hos-kvm`. The service accepts sector-aligned ISO 9660 images smaller than 2 GiB and never overwrites a name. Verify the publisher's checksum before uploading. A format check does not establish authenticity. Use **Delete** only when other administrators no longer need the image.

Choose a saved image, select **8 hours** (default) or **48 hours**, then **Attach ISO**. Wait for the attached status. The Pi serves the disc for the next boot. It never restarts the host or changes boot order. Closing the tab, signing out or reaching the 30-minute web session limit leaves the disc attached.

An authorized administrator can sign back in, select the host and open **Settings → Manage ISO** to check the deadline, detach early or choose **Extend to 48 hours**. Extension sets the deadline to 48 hours from now. Each host can have one disc. Images in use cannot be deleted.

The deadline is an upper limit. Losing the AMT connection, restarting the gateway or MeshCentral, or rebooting the Pi can interrupt reads. There is no automatic remount. Check both hosts and finish installations before service maintenance.

## Changing a password

**Account → Change password** changes the signed-in console user's password using the current password and the backend's password policy. Use at least 14 characters. Success signs out the user's gateway sessions, including video and serial. It leaves MEBx, Proxmox and Pi accounts unchanged. A stored bootstrap password becomes obsolete.

## Serial over LAN

Choose **Serial** beside the host and connect. Switch from **View only** to **Input on** to send keys. Serial text is independent of HDMI and requires a host-side producer. For firmware output, enable serial console redirection to AMT if the firmware offers that option. Linux can present a login separately.

Run these read-only checks from the Proxmox host shell. Match the PCI serial controller to the device path. Never assume a fixed ttyS number.

```sh
lspci -nnk | grep -A3 -i 'serial controller'
for p in /sys/class/tty/ttyS*/device; do printf '%s -> %s\n' "$p" "$(readlink -f "$p")"; done
cat /proc/cmdline
systemctl list-units 'serial-getty@*'
```

Only after confirming the AMT port and checking that it is unused, start `serial-getty@ttySN.service` with the actual number for a temporary login test. Enable it at boot only after testing. Kernel boot messages require a serial console parameter and boot-menu output requires separate bootloader configuration. Preserve the existing local console. See the [Linux serial console guide](https://www.kernel.org/doc/html/latest/admin-guide/serial-console.html) and [systemd getty documentation](https://www.freedesktop.org/software/systemd/man/257/systemd-getty-generator.html).
