"""Small, fixed-operation console helper. No shell, arbitrary paths or raw options."""
import json
import os
import re
import stat
import subprocess
import sys
import time
from ipaddress import IPv4Address, IPv4Interface
from pathlib import Path

ETC = Path("/etc/hos-dhcp")
POLICY = ETC / "network.json"
CONF = ETC / "dnsmasq.conf"
ENABLED = ETC / "enabled"
LEASES = Path("/var/lib/hos-dhcp/leases")
UNIT = "hos-dhcp.service"


def run(*args, check=True):
    return subprocess.run(args, check=check, capture_output=True, timeout=7, text=True)


def addresses():
    devices = json.loads(run("/usr/sbin/ip", "-j", "-4", "addr").stdout)
    return {d["ifname"]: [IPv4Interface(f"{a['local']}/{a['prefixlen']}")
                          for a in d["addr_info"]] for d in devices}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate(cfg, policy, ips):
    keys = {"start", "end", "gateway", "dns", "domain", "minutes"}
    require(isinstance(cfg, dict) and set(cfg) == keys, "Missing or unexpected DHCP fields.")
    require(all(type(cfg[k]) is str for k in keys - {"minutes"}), "Expected text fields.")
    require(type(cfg["minutes"]) is int and 2 <= cfg["minutes"] <= 10080,
            "Lease must be between 2 and 10080 minutes.")
    domain = cfg["domain"]
    require(not domain or (len(domain) <= 253 and all(
        re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", part)
        for part in domain.split("."))), "Invalid LAN domain.")
    nic = IPv4Interface(policy["address"])
    require(nic in ips.get("eth0", []), "Pinned Ethernet address is missing. Check eth0.")
    lan = nic.network
    try:
        start, end, router, dns = [IPv4Address(cfg[k]) for k in ("start", "end", "gateway", "dns")]
    except ValueError:
        raise ValueError("Use dotted IPv4 addresses.") from None
    require(lan.network_address < start <= end < lan.broadcast_address,
            "Pool must be ordered and inside the wired subnet.")
    require(lan.network_address < router < lan.broadcast_address, "Gateway must be on the wired LAN.")
    require(not (dns.is_unspecified or dns.is_loopback or dns.is_multicast or dns.is_reserved
                 or dns in (lan.network_address, lan.broadcast_address)), "Invalid DNS server.")
    protected = {router, dns, nic.ip, *map(IPv4Address, policy["protected"])}
    protected.update(a.ip for group in ips.values() for a in group)
    for ip in sorted(protected):
        require(not start <= ip <= end, f"Pool overlaps protected address {ip}.")
    lines = ["# " + json.dumps(cfg, sort_keys=True), "port=0", "no-resolv", "no-hosts",
             "interface=eth0", "except-interface=lo", "except-interface=wlan0",
             "bind-interfaces", "pid-file=", "dhcp-leasefile=" + str(LEASES),
             f"dhcp-range={start},{end},{lan.netmask},{cfg['minutes']}m",
             f"dhcp-option=option:router,{router}", f"dhcp-option=option:dns-server,{dns}"]
    if domain:
        lines.append("dhcp-option=option:domain-name," + domain)
    return "\n".join(lines) + "\n"


def replace(path, text):
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="ascii") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    temp.chmod(0o644)
    os.replace(temp, path)


def active():
    return run("/usr/bin/systemctl", "is-active", "--quiet", UNIT, check=False).returncode == 0


def service(action):
    run("/usr/bin/systemctl", action, UNIT)
    if action != "stop":
        time.sleep(0.6)
        require(active(), "DHCP failed to start.")


def leases():
    rows = []
    if LEASES.exists():
        fd = os.open(LEASES, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, errors="replace") as stream:
            require(stat.S_ISREG(os.fstat(fd).st_mode), "Invalid lease file.")
            content = stream.read(524288)
        for line in content.splitlines():
            parts = line.split()
            if len(parts) != 5 or not parts[0].isdigit():
                continue
            expires = int(parts[0])
            if expires == 0 or expires > time.time():
                rows.append(dict(expires=expires, mac=parts[1], ip=parts[2], host=parts[3]))
    return rows


def handle(data):
    require(isinstance(data, dict), "Invalid command.")
    action = data.get("action")
    require(action in ("status", "save", "start", "stop"), "Unknown DHCP operation.")
    policy = json.loads(POLICY.read_text())
    old = CONF.read_text() if CONF.exists() else ""
    cfg = json.loads(old.splitlines()[0][2:]) if old else None
    enabled = ENABLED.exists()
    running = active()
    if action == "stop":
        ENABLED.unlink(missing_ok=True)
        service("stop")
    elif action in ("save", "start"):
        require(data.get("previous") == cfg and data.get("enabled") is enabled,
                "State changed. Refresh before applying.")
        if action == "start":
            require(cfg and not running, "Save a pool first or check the running server.")
            require(data.get("confirmed") is True, "Confirm the previous server is off.")
        if action == "save":
            require(not (enabled or running) or data.get("confirmed") is True,
                    "Confirm the live configuration change.")
            cfg = data.get("config")
        text = validate(cfg, policy, addresses())
        candidate = ETC / "candidate.conf"
        replace(candidate, text)
        try:
            require(run("/usr/sbin/dnsmasq", "--test", "--conf-file=" + str(candidate),
                        check=False).returncode == 0, "dnsmasq rejected the proposed settings.")
            os.replace(candidate, CONF)
        finally:
            candidate.unlink(missing_ok=True)
        if action == "start" or enabled or running:
            try:
                replace(ENABLED, "enabled\n")
                service("restart")
            except (subprocess.SubprocessError, OSError, ValueError):
                if not enabled:
                    ENABLED.unlink(missing_ok=True)
                if old:
                    replace(CONF, old)
                else:
                    CONF.unlink(missing_ok=True)
                service("restart" if enabled and running else "stop")
                raise ValueError("DHCP failed to start. Restored prior settings. Check UDP 67.") from None
    return dict(config=cfg, enabled=ENABLED.exists(), running=active(), network=policy["address"],
                protected=policy["protected"], leases=leases())


def main():
    import fcntl

    if sys.argv[1:2] == ["--network"]:
        nic = IPv4Interface(sys.argv[2])
        require(nic in addresses().get("eth0", []) and nic.network.is_private,
                "Use the static private address and prefix assigned to eth0.")
        protected = [str(IPv4Address(ip)) for ip in sys.argv[3:]]
        ETC.mkdir(mode=0o755, exist_ok=True)
        require(not POLICY.exists(), "Network already provisioned.")
        replace(POLICY, json.dumps(dict(address=str(nic), protected=protected)))
    elif sys.argv[1:] == ["--check"]:
        text = CONF.read_text()
        cfg = json.loads(text.splitlines()[0][2:])
        require(text == validate(cfg, json.loads(POLICY.read_text()), addresses()),
                "Server configuration does not match the saved scope.")
    else:
        try:
            data = json.loads(sys.stdin.buffer.readline(4096))
            with (ETC / "lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                result = handle(data)
        except ValueError as exc:
            result = {"error": str(exc)}
        except BlockingIOError:
            result = {"error": "Another change is in progress. Try again."}
        except (OSError, subprocess.SubprocessError):
            result = {"error": "Check the DHCP service and its journal on the Pi."}
        print(json.dumps(result))


if __name__ == "__main__":
    main()
