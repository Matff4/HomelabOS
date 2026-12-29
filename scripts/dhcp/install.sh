#!/bin/bash
# Install as root from a reviewed checkout. Never start the allocator here.
set -euo pipefail
cd "$(dirname "$0")"
test "$(id -u)" = 0
test -x /usr/sbin/dnsmasq || { echo 'Install dnsmasq-base first'; exit 1; }
id matff >/dev/null
test -f /etc/hos-dhcp/network.json || {
    test "$#" -ge 1 || { echo 'Usage: install.sh STATIC_IP/PREFIX [PROTECTED_IP ...]'; exit 1; }
    /usr/bin/python3 -I control.py --network "$@"
}
getent passwd hos-dhcp >/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin hos-dhcp
install -d -m 755 /usr/local/lib/hos-dhcp
install -m 644 control.py /usr/local/lib/hos-dhcp/
install -m 644 hos-dhcp.service hos-dhcp-control.socket hos-dhcp-control@.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable hos-dhcp.service
systemctl enable --now hos-dhcp-control.socket
echo 'Local controls installed. Server state unchanged.'
