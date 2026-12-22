"""HDMI power for one explicitly wake-tested panel. Never suspend the Pi."""

import asyncio
import hashlib
import logging
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

logger = logging.getLogger(__name__)


def find_bus(edid: str, root: Path = Path("/sys/class/drm")) -> str | None:
    """Follow DRM's DDC link instead of guessing Pi bus numbers or scanning GPIO."""
    if not edid:
        return None
    buses = []
    for port in root.glob("card*-HDMI-A-*"):
        try:
            if (port / "status").read_text().strip() != "connected":
                continue
            data = (port / "edid").read_bytes()
            if not data or hashlib.sha256(data).hexdigest() != edid:
                continue
            match = re.fullmatch(r"i2c-(\d+)", (port / "ddc").resolve(strict=True).name)
            if match:
                buses.append(match[1])
        except OSError:
            continue
    return buses[0] if len(buses) == 1 else None


def ddc(bus: str, *args: str) -> str:
    # A sleeping controller may ignore ddcutil's preliminary feature probes.
    result = subprocess.run(
        ["ddcutil", "--bus", bus, "--skip-ddc-checks", *args],
        capture_output=True, text=True, timeout=6, check=True,
    )
    return result.stdout.strip()


class DisplayPower:
    """Serialize DDC transitions in worker threads. A dead browser loses its lease."""

    def __init__(self, data_dir: Path, edid: str):
        self.edid = edid
        self.pending = data_dir / ".display-wake-pending"
        self.deadline = 0.0
        self.lock = threading.Lock()

    def _bus(self) -> str | None:
        return find_bus(self.edid) if self.edid and shutil.which("ddcutil") else None

    def _wake(self) -> bool:
        self.deadline = 0
        if not self.pending.exists():
            return True
        bus = self._bus()
        if bus is None:
            return False
        try:
            ddc(bus, "--noverify", "setvcp", "D6", "01")
            # Let the controller finish changing modes before repeating a write.
            for delay in (1, 2, 2):
                time.sleep(delay)
                if ddc(bus, "getvcp", "D6", "--terse").endswith(" x01"):
                    self.pending.unlink(missing_ok=True)
                    logger.info("HDMI display awake on bus %s", bus)
                    return True
        except (OSError, subprocess.SubprocessError) as exc:
            logger.warning("DDC wake failed, will retry: %s", exc)
        return False

    def transition(self, action: str) -> bool:
        if not self.edid:
            return action == "wake"
        with self.lock:
            if action == "wake":
                return self._wake()
            if action == "renew":
                if self.deadline <= time.monotonic():
                    return False
                self.deadline = time.monotonic() + 60
                return True
            if action != "sleep" or self.pending.exists():
                return False
            bus = self._bus()
            if bus is None:
                return False
            try:
                if not ddc(bus, "getvcp", "D6", "--terse").endswith(" x01"):
                    return False
                # Recover even after a crash or an ambiguous write timeout.
                self.pending.touch()
                ddc(bus, "--noverify", "setvcp", "D6", "04")
                self.deadline = time.monotonic() + 60
                logger.info("HDMI display sleeping on bus %s", bus)
                return True
            except (OSError, subprocess.SubprocessError) as exc:
                logger.warning("Using software blanking after DDC failure: %s", exc)
                self._wake()
                return False

    def recover(self) -> None:
        if self.edid and self.pending.exists():
            with self.lock:
                if self.deadline <= time.monotonic():
                    self._wake()

    async def watchdog(self) -> None:
        while True:
            await asyncio.to_thread(self.recover)
            await asyncio.sleep(4)
