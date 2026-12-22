#!/usr/bin/env python3
"""Bootstrap one private MeshCentral database before the first network start."""
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import subprocess
import sys

app = Path("/opt/hos-mesh-1.3.2")
data = Path("/var/lib/hos-mesh/data")
password = Path("/root/hos-mesh-initial-password")
node = app / "node_modules/node-linux-arm64/bin/node"
account = pwd.getpwnam("hos-mesh")
ip = str(ipaddress.IPv4Address(sys.argv[1]))
user = sys.argv[2]
if not re.fullmatch("[a-z][a-z0-9-]{0,30}", user):
    raise SystemExit("Use a lowercase local administrator name")
os.umask(0o077)
if password.exists() or data.exists():
    raise SystemExit("Existing state found. Refusing to replace an identity or password.")
data.mkdir()
os.chown(data, account.pw_uid, account.pw_gid)
cfg = {
    "settings": {
        "cert": ip, "port": 4430, "portBind": "127.0.0.1",
        "aliasPort": 443, "exactPorts": True, "redirPort": 0, "mpsPort": 0,
        "LANonly": True, "meshScanner": False,
        "autoBackup": {"backupPath": "/var/lib/hos-mesh/backups"},
        "tlsOffload": "127.0.0.1", "sessionSecure": True, "sessionTime": 30,
        "sessionKey": secrets.token_hex(48), "dbRecordsEncryptKey": secrets.token_hex(32),
        "allowFraming": False, "selfUpdate": False, "plugins": {"enabled": False},
    },
    "domains": {"": {
        "title": "HomelabOS", "title2": "vPro-KVM", "newAccounts": False,
        "passwordRequirements": {"min": 14, "force2factor": True},
    }},
}
path = data / "config.json"
path.write_text(json.dumps(cfg, indent=2) + "\n")
os.chown(path, account.pw_uid, account.pw_gid)
pw = "K9!" + secrets.token_urlsafe(27) + "z"
with password.open("x") as f:
    f.write(pw + "\n")

# Populate argv inside Node so the credential is never a process argument.
bootstrap = """
const fs = require('node:fs');
const args = JSON.parse(fs.readFileSync(0,'utf8'));
// Run the CLI in-process. The supervisor otherwise copies arguments to a child.
Object.defineProperty(process,'stdin',{value:new (require('node:stream').PassThrough)()});
process.argv = [process.execPath,require.resolve('meshcentral/meshcentral.js'), '--launch', ...args];
require('node:module').runMain();
"""
for option in [["--createaccount", user, "--pass", pw], ["--adminaccount", user]]:
    result = subprocess.run(
        ["runuser", "-u", account.pw_name, "--", str(node), "-e", bootstrap],
        input=json.dumps(["--datapath", str(data), *option]), text=True,
        cwd=app, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
    output = result.stdout.replace(pw, "[redacted]")
    if result.returncode or ("Done" not in output and "administrator" not in output):
        print(output[-900:])
        raise SystemExit("Bootstrap incomplete. Do not start the public gateway.")
    print(option[0], "completed")
