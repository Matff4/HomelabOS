"""Create portable backups of runtime data/."""

from __future__ import annotations

import io
import tarfile
import sqlite3
import tempfile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path


def create_data_backup(data_dir: Path) -> bytes:
    """Tar.gz of config, layout, registry, and user plugins (if present)."""
    buffer = io.BytesIO()
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")

    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name in ("config.json", "layout.json", "registry.json"):
            path = data_dir / name
            if path.is_file():
                archive.add(path, arcname=f"homelabos-data-{stamp}/{name}")

        plugins_dir = data_dir / "plugins"
        if plugins_dir.is_dir():
            for path in sorted(plugins_dir.rglob("*")):
                if path.is_file():
                    rel = path.relative_to(data_dir).as_posix()
                    archive.add(path, arcname=f"homelabos-data-{stamp}/{rel}")

        # SQLite's backup API includes committed WAL pages and produces a
        # consistent single-file snapshot while plugin workers are writing.
        for source in sorted((data_dir / "databases").glob("*.sqlite3")):
            with tempfile.TemporaryDirectory() as tmp:
                snapshot = Path(tmp) / source.name
                with closing(sqlite3.connect(source)) as db, closing(sqlite3.connect(snapshot)) as dest:
                    db.backup(dest)
                archive.add(snapshot, arcname=f"homelabos-data-{stamp}/databases/{source.name}")

    return buffer.getvalue()
