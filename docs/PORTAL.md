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

### Dashboard quorum widget

Add **QDevice** from the widget picker. The 3×2 tile shows the cluster name, quorum, node links and the QNetd client count. A compact 3×1 layout shows the verdict and connection count. Every ten seconds it asks the PVE plugin (2.3 or later) for the cluster’s own quorum flag and separately checks QNetd. The existing PVE connection supplies the read-only request to /cluster/status. No management privileges or separate credentials are needed in QDevice.

**Quorate** and **No quorum** reflect the PVE flag. **Quorum unknown** means the flag is unavailable or the configured cluster does not match. Connected clients alone cannot establish quorum. The widget matches clients by cluster name and Corosync node ID, limiting matches to the saved source addresses if configured. A node may be offline while the cluster retains quorum. Check the separate witness message when a link is missing.

### Optional SSH setup helper

Install QDevice 1.1.0 and the matching gateway. The authenticated gateway alone can call a separate, socket-activated helper. The kiosk API and monitor settings cannot approve nodes. No private key leaves Proxmox.

On each setup candidate, run the following in a trusted root shell. Replace PI_IP with the witness address.

```sh
ssh-keygen -lf /root/.ssh/id_rsa.pub
ip route get PI_IP
```

Record the SHA256 fingerprint and the source address after `src`. Verify them independently for each node. On the Pi check `sshd -T` for public key authentication, key-only root login and the secondary `.ssh/authorized_keys2` path. Confirm that file is unused and that OpenSSH supports [expiry-time](https://man.openbsd.org/sshd.8#AUTHORIZED_KEYS_FILE_FORMAT). The helper leaves the primary authorized_keys file alone.

Install from the core checkout as root on the Pi. Keep the node policy outside Git.

```sh
apt install python3-cryptography
install -D -m 644 scripts/qdevice/access.py /usr/local/lib/hos-qdevice/access.py
install -m 644 scripts/qdevice/hos-qdevice-access.socket scripts/qdevice/hos-qdevice-access@.service /etc/systemd/system/
sudoedit /etc/hos-qdevice-access.json
chown root:root /etc/hos-qdevice-access.json
chmod 600 /etc/hos-qdevice-access.json
systemctl daemon-reload
systemctl enable --now hos-qdevice-access.socket
```

Use one or two entries. Substitute the verified addresses and complete fingerprints. Omit unapproved nodes. Use unique fingerprints and addresses. Edits take effect on the next request. Revoke active access before changing the policy.

```json
{
  "pve-01": {"ip": "192.0.2.1", "fingerprint": "SHA256:REPLACE_WITH_FIRST_FINGERPRINT"},
  "pve-02": {"ip": "192.0.2.2", "fingerprint": "SHA256:REPLACE_WITH_SECOND_FINGERPRINT"}
}
```

Only one node can have an active grant. The helper validates the pasted RSA public key against the selected node, drops the comment and creates a restricted source-specific entry for 30 minutes. The key permits root commands, including file transfers. OpenSSH enforces expiry even while the helper is stopped. The next helper request removes an expired entry. Revoke before removing the plugin or disabling the helper. Established sessions can outlive revocation.

### Pair separately

Check [Proxmox external vote support](https://github.com/proxmox/pve-docs/blob/master/pvecm.adoc#corosync-external-vote-support) before proceeding. Check `pvecm status` on both nodes. Only continue with a healthy, quorate two-member cluster, both online, no existing QDevice. A third offline member still counts. Resolve membership separately first.

1. Install `corosync-qdevice` on both nodes.
2. Choose one approved node in **Temporary SSH access**. [Proxmox uses that node’s root RSA identity](https://github.com/proxmox/pve-cluster/blob/master/src/PVE/CLI/pvecm.pm). Paste the line from `cat /root/.ssh/id_rsa.pub`, select **Check key**, compare the fingerprint and confirm the grant. Follow the portal’s two SSH tests. Verify the Pi host fingerprint before trusting it.
3. Run `pvecm qdevice setup <PI-IP>` once on one PVE node. Use the command shown in the portal.
4. Verify `pvecm status` and `corosync-qdevice-tool -s` on both nodes. Check three expected votes, quorum of two and an active QDevice. The portal's connection count alone cannot prove quorum.
5. Click **Revoke access** after setup, including after a failed attempt. Review any extra keys copied separately by Proxmox into the main authorized_keys file. Only the helper’s own entry is temporary.

Remove the QDevice in Proxmox before changing membership or retiring the witness. Plan maintenance with the cluster healthy.

## Tests

Run the Python suite in core. In `scripts/vpro-kvm`, run `go test ./...` and `go vet ./...`. Set `PLUGIN_ROOT` to the absolute marketplace plugins directory and install Playwright to include the loopback browser test. Set `BROWSER_PATH` if needed. The test uses simulated accounts, PVE data and QNetd reports.
