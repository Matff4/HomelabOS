#!/bin/bash
# Install only the dedicated gateway. The private MeshCentral backend must already be configured.
set -euo pipefail
cd "$(dirname "$0")"
: "${KVM_BIND:?Set the Pi management IPv4 address}"
: "${KVM_NETWORK:?Set the allowed management subnet}"
: "${KVM_HOST:=$KVM_BIND}"
: "${KVM_ALIAS:=}"
: "${KVM_HTTP_REDIRECT:=0}"
python3 - "$KVM_BIND" "$KVM_NETWORK" "$KVM_HOST" "$KVM_ALIAS" "$KVM_HTTP_REDIRECT" <<'PY'
import ipaddress, re, sys
ip, net = ipaddress.IPv4Address(sys.argv[1]), ipaddress.IPv4Network(sys.argv[2])
def valid(host):
    return len(host) <= 253 and all(re.fullmatch(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?", label)
                                    for label in host.split("."))
if (not ip.is_private or ip not in net or net.prefixlen < 16 or not valid(sys.argv[3])
        or (sys.argv[4] and not valid(sys.argv[4])) or sys.argv[5] not in ("0", "1")):
    raise SystemExit("Check gateway host and private addresses")
PY
if ! id hos-kvm >/dev/null 2>&1; then
    useradd --system --no-create-home --shell /usr/sbin/nologin hos-kvm
fi
install -d -o root -g hos-kvm -m 750 /etc/hos-kvm
bash install-ider.sh
install -D -m 755 gateway /usr/local/lib/hos-kvm/gateway
umask 077
if [[ ! -e /etc/hos-kvm/console.key && ! -e /etc/hos-kvm/console.crt ]]; then
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
      -subj "/CN=$KVM_HOST" -days 90 -addext "subjectAltName=IP:$KVM_BIND,DNS:$KVM_HOST${KVM_ALIAS:+,DNS:$KVM_ALIAS}" \
      -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' \
      -keyout /etc/hos-kvm/console.key -out /etc/hos-kvm/console.crt
fi
chown root:hos-kvm /etc/hos-kvm/console.{key,crt}
chmod 640 /etc/hos-kvm/console.{key,crt}
openssl x509 -in /etc/hos-kvm/console.crt -noout -fingerprint -sha256 -enddate
printf 'KVM_BIND=%s\nKVM_NETWORK=%s\nKVM_HOST=%s\nKVM_ALIAS=%s\nKVM_HTTP_REDIRECT=%s\n' \
    "$KVM_BIND" "$KVM_NETWORK" "$KVM_HOST" "$KVM_ALIAS" "$KVM_HTTP_REDIRECT" >/etc/hos-kvm/gateway.env
install -m 644 hos-kvm.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable hos-mesh.service hos-kvm.service
systemctl restart hos-kvm.service
