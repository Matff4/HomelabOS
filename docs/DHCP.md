# Wired DHCP server

DHCP Server is a fullscreen launcher for one wired IPv4 LAN. It supplies addresses, router, DNS server, optional domain and lease time. Routing and DNS stay on their existing hosts. The separate dnsmasq process keeps serving when the kiosk, core or plugin restarts. Removing the plugin does **not** stop DHCP.

## Installation

Use a Pi with a static IPv4 address on eth0. Install the distribution's `dnsmasq-base` package. The helper uses systemd, Python 3.11+, iproute2 and the existing HomelabOS service account. If the account differs from `matff`, adjust SocketUser in the socket unit before installation. Check your firewall permits DHCPv4 from clients on eth0.

From a reviewed core checkout run the following, substituting the actual Ethernet address with prefix and any infrastructure IPs that must never be in the pool.

```sh
sudo bash scripts/dhcp/install.sh 192.0.2.10/24 192.0.2.1 192.0.2.2 192.0.2.200
```

The installer pins the Ethernet address and exclusions on first use in `/etc/hos-dhcp/network.json`. To change those later, stop DHCP first and edit that file as root. The helper rejects pools spanning an excluded address, the gateway, DNS server or a local interface address. Choose a contiguous free range. These exclusions do not create reservations.

Install **DHCP Server** in Marketplace, add its launcher to a pane, and open it on the kiosk or through a loopback SSH tunnel to port 8000. Only the local console may read leases or configure the server. Enter the first and last address, router, DNS, optional domain and lease time in minutes. Save the pool. On a fresh install this leaves the DHCP server off.

## Cutover and rollback

1. Check static addresses and all outstanding leases on the old server. Its lease database does not transfer. Use a disjoint pool or wait for overlapping leases to expire before serving that range. Document any client reservations separately.
2. Disable the old DHCP service. Leave its router and DNS functions running. Use **Start DHCP** and confirm. Check the **Running** indicator and renew one test client. Verify its IP, default route, DNS, LAN reachability and internet access. Refresh the lease table.
3. Check `systemctl is-active hos-dhcp` and `journalctl -u hos-dhcp -n 40`. A live pool edit restarts the server. Current clients retain their prior configuration until renewal. The lease file lives at `/var/lib/hos-dhcp/leases`.
4. To roll back, **Stop DHCP**, confirm it stopped, and check new outstanding leases before re-enabling the previous server. For emergency stop with the dashboard unavailable, run `sudo rm -f /etc/hos-dhcp/enabled` followed by `sudo systemctl stop hos-dhcp`. The systemd unit is registered at boot but requires that marker and a matching eth0 address. Leave the local control socket running to manage the service.

The helper accepts a fixed set of commands over a local Unix socket. It generates and syntax-checks a standalone configuration with DNS disabled and the DHCP listener restricted to Ethernet. See the [dnsmasq manual](https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html). Review plugin sources before installation since they share the core account.

## Testing

Run `python -m pytest tests/test_dhcp.py` from core. After building shell and SDK run `node shell/test/dhcp.cjs` with Playwright available. On a Linux test host with busybox udhcpc, util-linux and iproute2, run `sudo bash scripts/dhcp/test-isolated.sh`. This creates two disposable network namespaces joined by a virtual Ethernet pair, tests an actual lease, checks the options and verifies DNS stays off. It does not activate the installed server.
