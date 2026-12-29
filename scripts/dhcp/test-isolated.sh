#!/bin/bash
# Run as root on Linux. No physical NIC is moved or configured.
set -euo pipefail
cd "$(dirname "$0")"
if [[ "${1:-}" != "isolated" ]]; then exec unshare -n bash ./test-isolated.sh isolated; fi
test "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)"
test "$(ip -o link | wc -l)" -eq 1
work=$(mktemp -d)
chmod 755 "$work"
mkdir "$work/state"
chown nobody "$work/state"
export work
unshare -n sleep 45 &
client=$!
server=""
cleanup(){
  if test -n "$server"; then kill "$server" 2>/dev/null || true; fi
  kill "$client" 2>/dev/null || true
  wait || true
  rm -f "$work/event" "$work/scope" "$work/received" "$work/state/leases"
  rmdir "$work/state" "$work"
}
trap cleanup EXIT
ip link add eth0 type veth peer name client0
ip link set client0 netns "$client"
ns=(nsenter -t "$client" -n)
"${ns[@]}" ip link set client0 up
ip addr add 192.0.2.10/24 dev eth0
ip link set eth0 up
python3 - <<'PY'
import control as c
p = c.Path(c.os.environ["work"])
c.LEASES = p / "state/leases"
conf = c.validate(dict(start="192.0.2.100",end="192.0.2.199",gateway="192.0.2.1",
    dns="192.0.2.2",domain="test.home.arpa",minutes=10),
    dict(address="192.0.2.10/24",protected=[]),c.addresses())
(p / "scope").write_text(conf)
PY
cat > "$work/event" <<'SH'
#!/bin/sh
if [ "$1" = bound ]; then echo "$ip $router $dns $lease $domain" > "$work/received"; fi
SH
chmod 755 "$work/event"
setpriv --reuid=nobody --regid=nogroup --clear-groups --inh-caps=+net_bind_service,+net_admin,+net_raw --ambient-caps=+net_bind_service,+net_admin,+net_raw /usr/sbin/dnsmasq -k --log-facility=- --conf-file="$work/scope" &
server=$!
sleep 1
kill -0 "$server"
ss -lun | grep -q ":67 "
if ss -lun | grep -q ":53 "; then exit 1; fi
"${ns[@]}" busybox udhcpc -f -n -q -t 3 -T 3 -i client0 -s "$work/event"
cat "$work/received"
grep -Eq '^192\.0\.2\.1[0-9]{2} 192\.0\.2\.1 192\.0\.2\.2 600 test.home.arpa$' "$work/received"
test -s "$work/state/leases"
echo "Isolated DHCP offer and lease verified"
