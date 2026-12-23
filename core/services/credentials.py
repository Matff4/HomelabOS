"""Backend-only, plugin-scoped secrets. The service and installed Python are trusted."""
import json
import os
import re
import tempfile
from pathlib import Path
from threading import Lock

from cryptography.fernet import Fernet

_lock = Lock()


class CredentialStore:
    """One encrypted JSON object per plugin, outside assets and dashboard backups."""

    def __init__(self, data_dir: Path, owner: str):
        if not re.fullmatch(r"[a-z][a-z0-9-]*", owner):
            raise ValueError("Invalid credential owner")
        self._root = data_dir / "credentials"
        self._owner = owner
        self._file = self._root / (owner + ".enc")

    def _replace(self, path: Path, payload: bytes):
        with tempfile.NamedTemporaryFile(dir=self._root, delete=False) as tmp:
            name = Path(tmp.name)
            try:
                tmp.write(payload)
                tmp.flush()
                os.fsync(tmp.fileno())
            except BaseException:
                tmp.close()
                name.unlink(missing_ok=True)
                raise
        try:
            name.replace(path)
        finally:
            name.unlink(missing_ok=True)

    def _cipher(self, create=False):
        root = self._root
        root.mkdir(parents=True, mode=0o700, exist_ok=True)
        if root.is_symlink() or (os.name == "posix" and root.stat().st_mode & 0o077):
            raise PermissionError("Credential directory must be private")
        key = root / "master.key"
        if create and not key.exists() and not any(root.glob("*.enc")):
            self._replace(key, Fernet.generate_key())
        return Fernet(key.read_bytes())

    def read(self) -> dict | None:
        with _lock:
            if not self._file.exists():
                return None
            record = json.loads(self._cipher().decrypt(self._file.read_bytes()))
            if record["owner"] != self._owner:
                raise ValueError("Credential owner mismatch")
            return record["value"]

    def write(self, value: dict):
        payload = json.dumps({"owner": self._owner, "value": value}).encode()
        with _lock:
            self._replace(self._file, self._cipher(create=True).encrypt(payload))

    def clear(self):
        with _lock:
            if self._root.is_symlink():
                raise PermissionError("Invalid credential directory")
            self._file.unlink(missing_ok=True)
