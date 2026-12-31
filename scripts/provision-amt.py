"""Run from the installed core directory as the HomelabOS service account."""
import argparse
import getpass
import ipaddress
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.services.credentials import CredentialStore
from core.settings import settings


def main():
    parser = argparse.ArgumentParser(description="Provision one pinned AMT controller")
    parser.add_argument("slot", help="Short host label such as node-01")
    parser.add_argument("--ip", type=ipaddress.IPv4Address)
    parser.add_argument("--user", default="admin")
    parser.add_argument("--fingerprint", help="Expected SHA-256 certificate fingerprint")
    parser.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9-]{1,32}", args.slot):
        parser.error("Use a lowercase host label with digits or hyphens")
    store = CredentialStore(settings.data_dir, "vpro-amt")
    hosts = store.read() or {}
    if args.remove:
        if args.slot not in hosts:
            parser.error("Unknown label")
        del hosts[args.slot]
    else:
        pin = (args.fingerprint or "").lower().replace(":", "")
        if not (args.ip and args.ip.is_private and not args.ip.is_loopback
                and not args.ip.is_link_local and not args.ip.is_reserved
                and not args.ip.is_unspecified and not args.ip.is_multicast
                and re.fullmatch("[a-f0-9]{64}", pin)
                and re.fullmatch("[a-zA-Z0-9_.-]{1,32}", args.user)):
            parser.error("Specify a private IPv4 address, username and verified SHA-256 fingerprint")
        if not sys.stdin.isatty():
            parser.error("Use an interactive terminal")
        password = getpass.getpass("AMT password (hidden): ")
        if not password or password != getpass.getpass("Confirm password (hidden): "):
            parser.error("Passwords must match and cannot be empty")
        hosts[args.slot] = dict(ip=str(args.ip), user=args.user, password=password, fingerprint=pin)
    store.write(hosts)


if __name__ == "__main__":
    main()
