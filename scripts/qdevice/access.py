"""One request per private systemd socket connection. No shell or SSH daemon changes."""
import base64
import fcntl
import hashlib
import ipaddress
import json
import os
import re
import stat
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

POLICY = Path("/etc/hos-qdevice-access.json")
KEYS = Path("/root/.ssh/authorized_keys2")
HOST = Path("/etc/ssh/ssh_host_ed25519_key.pub")
MARKER = "hos-qdevice-setup-v1"
CONFLICT = "The secondary SSH key file is already in use. Review it on the Pi."


class Reject(Exception):
    pass


def fingerprint(encoded):
    digest = hashlib.sha256(base64.b64decode(encoded, validate=True)).digest()
    return "SHA256:" + base64.b64encode(digest).decode().rstrip("=")


def approved_nodes(policy):
    nodes = []
    for name, spec in policy.items():
        ip = str(ipaddress.IPv4Address(spec["ip"]))
        pin = spec["fingerprint"]
        if (not re.fullmatch(r"[a-z0-9-]{1,32}", name)
                or not re.fullmatch(r"SHA256:[A-Za-z0-9+/]{43}", pin)
                or any(n["ip"] == ip or n["fingerprint"] == pin for n in nodes)):
            raise ValueError()
        nodes.append(dict(name=name, ip=ip, fingerprint=pin))
    if not 1 <= len(nodes) <= 2:
        raise ValueError()
    return nodes


def parse_key(line):
    if not isinstance(line, str) or not re.fullmatch(
            r"ssh-rsa [A-Za-z0-9+/]{1,2048}={0,2}(?: [ -~]{1,256})?", line):
        raise Reject("Paste one public line starting with ssh-rsa from id_rsa.pub.")
    public = " ".join(line.split(" ")[:2])
    try:
        key = serialization.load_ssh_public_key(public.encode("ascii"))
        if not isinstance(key, rsa.RSAPublicKey) or not 2048 <= key.key_size <= 8192:
            raise ValueError()
        canonical = key.public_bytes(serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH)
        if canonical != public.encode("ascii"):
            raise ValueError()
    except ValueError as exc:
        raise Reject("Invalid RSA public key. Copy the full line from id_rsa.pub.") from exc
    return public, fingerprint(public.split()[1])


def entry(ip, public, expires):
    stamp = datetime.fromtimestamp(expires, timezone.utc).strftime("%Y%m%d%H%M%SZ")
    return f'restrict,from="{ip}",expiry-time="{stamp}" {public} {MARKER}\n'


def current(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_nlink != 1 or info.st_size > 4096 or info.st_mode & 0o077):
        raise Reject(CONFLICT)
    raw = path.read_text(encoding="ascii")
    match = re.fullmatch(
        r'restrict,from="([0-9.]+)",expiry-time="([0-9]{14}Z)" (ssh-rsa [A-Za-z0-9+/=]+) '
        + MARKER + r'\n', raw)
    if not match:
        raise Reject(CONFLICT)
    ip, stamp, key = match.groups()
    expires = int(datetime.strptime(stamp, "%Y%m%d%H%M%SZ").replace(tzinfo=timezone.utc).timestamp())
    return dict(ip=ip, expires=expires, fingerprint=parse_key(key)[1],
                id=hashlib.sha256(raw.encode()).hexdigest())


def handle(request, nodes, path, now):
    action = request.get("action")
    active = current(path)
    if active and active["expires"] <= now:
        path.unlink()
        active = None
    if action == "revoke":
        if not active or request.get("id") != active["id"]:
            raise Reject("Access changed. Refresh and check the active grant.")
        path.unlink()
        active = None
    elif action in ("preview", "grant"):
        if active:
            raise Reject("Revoke the current grant before granting access again.")
        node = next((n for n in nodes if n["name"] == request.get("node")), None)
        if node is None:
            raise Reject("Select a node approved on this Pi.")
        public, pin = parse_key(request.get("key"))
        if pin != node["fingerprint"]:
            raise Reject("This key does not match the approved fingerprint for this node.")
        if action == "preview":
            return {"preview": node}
        if request.get("confirm") != pin or request.get("ip") != node["ip"]:
            raise Reject("Check the fingerprint and source address again.")
        # Exclusive creation. Never append to, truncate or replace an unrelated file.
        with path.open("x", encoding="ascii") as out:
            os.fchmod(out.fileno(), 0o600)
            out.write(entry(node["ip"], public, now + 1800))
        active = current(path)
    elif action != "status":
        raise Reject("Unknown setup action.")
    return dict(nodes=nodes, active=active)


def main():
    os.umask(0o077)
    data = sys.stdin.buffer.readline(4097)
    if len(data) > 4096 or not data.endswith(b"\n"):
        raise ValueError()
    policy = POLICY.stat()
    if policy.st_uid != 0 or policy.st_mode & 0o022:
        raise ValueError()
    nodes = approved_nodes(json.loads(POLICY.read_bytes()))
    host = fingerprint(HOST.read_text().split()[1])
    fd = os.open(KEYS.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        result = handle(json.loads(data), nodes, KEYS, int(time.time()))
    finally:
        os.close(fd)
    return dict(result, hostFingerprint=host)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Reject as exc:
        print(json.dumps({"detail": str(exc)}))
    except Exception:
        print(json.dumps({"detail": "Check the QDevice access helper and its approval file on the Pi."}))
