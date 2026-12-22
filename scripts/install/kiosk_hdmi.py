"""Keep a verified fixed LCD from disappearing from Cage during DDC wake."""

import hashlib
import re
import sys
from pathlib import Path


def apply(action, config, drm=Path("/sys/class/drm"), state=Path("/run/homelabos-kiosk-hdmi")):
    if action == "release":
        if state.exists():
            name = state.read_text()
            if re.fullmatch(r"card[0-9]+-HDMI-A-[0-9]+", name):
                (drm / name / "status").write_text("detect")
            state.unlink()
        return

    # Read only literal settings. The service user owns .env.
    lines = config.read_text().splitlines()
    if action != "hold" or "HOMELABOS_DDC_KEEP_CONNECTED=1" not in lines:
        return
    hashes = [line.split("=", 1)[1] for line in lines if line.startswith("HOMELABOS_DDC_EDID=")]
    if len(hashes) != 1 or not re.fullmatch("[0-9a-f]{64}", hashes[0]):
        return

    matches = []
    for port in drm.glob("card*-HDMI-A-*"):
        if (port / "status").read_text().strip() != "connected":
            continue
        data = (port / "edid").read_bytes()
        if data and hashlib.sha256(data).hexdigest() == hashes[0]:
            matches.append(port)
    if len(matches) == 1:
        port = matches[0]
        state.write_text(port.name)
        try:
            (port / "status").write_text("on-digital")
        except OSError:
            state.unlink()
            raise


if __name__ == "__main__":
    apply(sys.argv[1], Path(sys.argv[2]))
