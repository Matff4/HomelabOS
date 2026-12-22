import hashlib

import pytest

from scripts.install.kiosk_hdmi import apply


@pytest.mark.parametrize("enabled,connected,count", [
    (True, True, 1), (False, True, 1), (True, False, 1), (True, True, 2), (True, True, 0)
])
def test_hold_only_unique_verified_panel(tmp_path, enabled, connected, count):
    config = tmp_path / ".env"
    state = tmp_path / "state"
    digest = hashlib.sha256(b"panel").hexdigest()
    config.write_text(f"HOMELABOS_DDC_EDID={digest}\nHOMELABOS_DDC_KEEP_CONNECTED={int(enabled)}\n")
    ports = []
    for n in range(3):
        port = tmp_path / f"card1-HDMI-A-{n+1}"
        port.mkdir()
        (port / "edid").write_bytes(b"panel" if n < count else b"other")
        status = port / "status"
        status.write_text("connected" if connected else "disconnected")
        ports.append(status)
    initial = [p.read_text() for p in ports]
    apply("hold", config, tmp_path, state)
    held = enabled and connected and count == 1
    assert state.exists() == held
    assert [p.read_text() for p in ports] == (["on-digital", *initial[1:]] if held else initial)
    config.unlink()
    apply("release", config, tmp_path, state)
    assert not state.exists()
    assert [p.read_text() for p in ports] == (["detect", *initial[1:]] if held else initial)
