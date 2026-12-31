"""Provision a single random temporary portal account on the Pi as root."""
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil

os.umask(0o077)
password = secrets.token_urlsafe(32)
seed = base64.b32encode(secrets.token_bytes(20)).decode()
target = Path("/etc/hos-kvm/temporary.json")
login = Path("/root/hos-test-admin")
if login.exists() or target.exists():
    raise SystemExit("Temporary account already provisioned")
with login.open("x") as f:
    f.write(f"Username: test-admin\nPassword: {password}\nAuthenticator setup key: {seed}\n")
with target.open("x") as f:
    json.dump(dict(Digest=hashlib.sha256(password.encode()).hexdigest(), Seed=seed), f)
shutil.chown(target, user="root", group="hos-kvm")
target.chmod(0o640)
