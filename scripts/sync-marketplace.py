"""Refresh the kiosk's offline packages from the adjacent catalog checkout."""
import json
import shutil
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = root.parent / "HomelabOS-Plugins"
dest = root / "marketplace"
(dest / "releases").mkdir(parents=True, exist_ok=True)
for entry in json.loads((source / "index.json").read_text(encoding="utf-8"))["plugins"]:
    filename = f"{entry['id']}-{entry['version']}.tar.gz"
    shutil.copyfile(source / "releases" / filename, dest / "releases" / filename)
shutil.copyfile(source / "index.json", dest / "index.json")
