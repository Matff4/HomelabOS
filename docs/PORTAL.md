# HTTPS management portal

For the independent [vPro AMT pilot](DIRECT_AMT.md) use the local test administrator, password and authenticator. The following MeshCentral account instructions apply to the original gateway mode only.

Open the management IP over HTTPS on the management LAN. Verify the configured certificate before signing in. Use the existing MeshCentral account, password and six-digit authenticator code. A new account without an authenticator must finish enrollment before accessing apps. Administrators see integration setup. Other users only see the native KVM tile when installed, with console access subject to their MeshCentral permissions.

The gateway serves the launcher at `/`. The current deployment builds the gateway in [scripts/vpro-kvm](../scripts/vpro-kvm) and runs it as `hos-kvm`. Provision the [private identity service and gateway](VPRO_PILOT.md) even if the KVM plugin is absent. Rebuild the gateway when upgrading from a pre-portal release. The service uses `KVM_BIND`, `KVM_HOST` and `KVM_NETWORK` for the private listener, canonical Host and allowed subnet. Use the exact configured Host. Changing the IP also requires updating the identity service, TLS certificate and the witness bind address.

The gateway holds the private MeshCentral session on the Pi. A Secure, HttpOnly, SameSite=Strict cookie identifies a single 30-minute session across apps. Signing out ends the shared session. A change to KVM activation or a gateway restart ends sessions and can interrupt Pi-hosted media. Check for active redirection first. Removing KVM leaves the launcher available. Keep the identity service on loopback. The portal does not secure the separate kiosk HTTP service on port 8000. Restrict its network access to trusted systems.

## Reverse proxy and HTTP redirects

The gateway accepts the primary `KVM_HOST` and an optional exact DNS name. To retain direct access and support a proxy, keep the primary host matching the private MeshCentral configuration. Pass these variables to the installer or edit `/etc/hos-kvm/gateway.env` and restart `hos-kvm` after checking for active sessions and mounts.

```ini
KVM_BIND=192.168.10.20
KVM_NETWORK=192.168.10.0/24
KVM_HOST=192.168.10.20
KVM_ALIAS=panel.example.net
KVM_HTTP_REDIRECT=1
```

Port 80 is opt-in. The Pi binds only the configured address. GET and HEAD receive a 308 redirect to the same host over HTTPS, including path and query. Use HTTPS directly for API calls and credentials. If DNS points at a proxy, that proxy also needs its own HTTP redirect. Existing certificates are preserved during installation. Check the names on the certificate before using a new alias.

Forward HTTPS requests to the Pi's TLS listener on 443. Preserve Host, Origin and WebSocket upgrades. The gateway checks Origin against the specific browser host. Each hostname has a separate session cookie. Do not rewrite the public Host to the Pi IP. Forwarded headers cannot authorize a different host or subnet. The Pi checks the TCP peer, so restrict client access at the proxy to trusted management networks. Configure [backend certificate verification](https://www.haproxy.com/documentation/haproxy-configuration-tutorials/security/ssl-tls/server-side-encryption/) with a trusted CA and the correct backend identity.

## Applications

- **Proxmox VE** at `/plugins/pve/` uses [the direct connection](PVE.md). Expand Configuration Instructions for the user and API token roles. The Pi verifies inventory before saving and never returns stored secrets to the page.
- **QDevice** at `/plugins/qdevice/` shows the independent QNetd service, client connections and pairing instructions. Save the exact cluster name and two Corosync client source IPv4 addresses to compare expected peers with reported clients. These may differ from management addresses. Saving changes monitoring only.
- **vPro-KVM** at `/plugins/vPro-KVM/` shares the session. Use the launcher after sign-in. Account changes and KVM-specific actions remain in the console.

## Provision a witness on a dedicated Pi

Use a static address and a trusted management network. Ensure the Pi can stay online independently of the two cluster members. On Debian Trixie, install `corosync-qnetd` and `libnss3-tools`. Preserve the existing NSS database if already provisioned. Check that the package initialized it. See [QNetd](https://manpages.debian.org/trixie/corosync-qnetd/corosync-qnetd.8.en.html) for database management. Restrict TCP 5403 to the cluster network.

For a new deployment, create `/etc/systemd/system/corosync-qnetd.service.d/hos.conf` with the following content, replacing the example address with the Pi address. This build accepts `req` for required TLS.

```ini
[Service]
StandardError=journal
ExecStart=
ExecStart=/usr/bin/corosync-qnetd -f -4 -l 192.0.2.3 -s req -c on
Restart=on-failure
RestartSec=10
```

From the core checkout, adjust `SocketUser` to match the HomelabOS service account and check the package service user is `coroqnetd`. For a new, unpaired witness run as root

```sh
install -m 644 scripts/qdevice/hos-qdevice.socket scripts/qdevice/hos-qdevice@.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable corosync-qnetd
systemctl restart corosync-qnetd
systemctl enable --now hos-qdevice.socket
corosync-qnetd-tool -s
```

Confirm required TLS and client certificates, the correct bind address and a working status report. Install **QDevice** from Marketplace. The socket supplies read-only reports. Removing the plugin does not stop QNetd.

### Pair separately

Check [Proxmox external vote support](https://github.com/proxmox/pve-docs/blob/master/pvecm.adoc#corosync-external-vote-support) before proceeding. Check `pvecm status` on both nodes. Only continue with a healthy, quorate two-member cluster, both online, no existing QDevice. A third offline member still counts. Resolve membership separately first.

1. Install `corosync-qdevice` on both nodes.
2. In QDevice, save the setup node’s route source IPv4 address first. Follow **Configuration Instructions** steps 3–5 in two root shells. [Proxmox uses the setup node’s RSA identity](https://github.com/proxmox/pve-cluster/blob/master/src/PVE/CLI/pvecm.pm) to set up QDevice. Copy only its /root/.ssh/id_rsa.pub line into the Pi shell. Compare the node key fingerprint before appending the entry and the Pi host fingerprint on the first SSH connection. The generated entry grants root commands from that one address for 30 minutes on OpenSSH with [expiry-time support](https://man.openbsd.org/sshd.8#AUTHORIZED_KEYS_FILE_FORMAT). Existing keys and password policy stay in place. Both SSH tests should print the Pi hostname.
3. Run `pvecm qdevice setup <PI-IP>` once on one PVE node. Use the command shown in the portal.
4. Verify `pvecm status` and `corosync-qdevice-tool -s` on both nodes. Check three expected votes, quorum of two and an active QDevice. The portal's connection count alone cannot prove quorum.
5. On the Pi follow step 8 to remove the tagged setup entry and check for additional keys copied by Proxmox, including after a failed attempt. Expiry only applies to the tagged entry and only to new logins.

Remove the QDevice in Proxmox before changing membership or retiring the witness. Plan maintenance with the cluster healthy.

## Tests

Run the Python suite in core. In `scripts/vpro-kvm`, run `go test ./...` and `go vet ./...`. Set `PLUGIN_ROOT` to the absolute marketplace plugins directory and install Playwright to include the loopback browser test. Set `BROWSER_PATH` if needed. The test uses simulated accounts, PVE data and QNetd reports.
