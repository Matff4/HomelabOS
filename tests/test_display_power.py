import hashlib
import subprocess
from unittest.mock import Mock, call, patch

import pytest

from core.services import display_power as power


def test_idle_preferences(client):
    prefs = client.get("/api/config").json()
    assert [prefs[k] for k in ("displayDimSeconds", "displaySleepSeconds", "displayDimPercent")] == [120, 300, 20]
    for change in ({"displaySleepSeconds": 60}, {"displayDimSeconds": 300},
                   {"displayDimSeconds": -1}, {"displayDimPercent": 0}):
        assert client.put("/api/config", json=prefs | change).status_code == 422
    for dim, sleep in [(0, 0), (0, 15), (30, 0), (30, 60)]:
        prefs.update(displayDimSeconds=dim, displaySleepSeconds=sleep)
        assert client.put("/api/config", json=prefs).status_code == 200
        assert client.get("/api/config").json() == prefs


def test_display_endpoint_rejects_remote_and_raw_commands(client):
    url = "/api/system/display/idle"
    with patch.object(client.app.state.panel, "transition") as control:
        assert client.post(url, json={"action": "sleep"}).status_code == 403
        assert client.post(url, json={"action": "setvcp"}).status_code == 422
        assert client.post(url, json={"action": "wake", "bus": 1}).status_code == 422
        control.assert_not_called()


def test_bus_matches_only_tested_display(tmp_path):
    edid = hashlib.sha256(b"panel").hexdigest()
    port = tmp_path / "card1-HDMI-A-1"
    port.mkdir()
    (port / "status").write_text("connected\n")
    (port / "edid").write_bytes(b"panel")
    # Use a directory with the target name via a mocked resolve on non-symlink hosts.
    bus = tmp_path / "i2c-20"
    with patch("pathlib.Path.resolve", return_value=bus):
        assert power.find_bus(edid, tmp_path) == "20"
        assert power.find_bus("other", tmp_path) is None
        (port / "status").write_text("disconnected")
        assert power.find_bus(edid, tmp_path) is None


@pytest.fixture
def panel(tmp_path, monkeypatch):
    manager = power.DisplayPower(tmp_path, "tested")
    monkeypatch.setattr(manager, "_bus", lambda: "20")
    monkeypatch.setattr(power.time, "sleep", lambda _: None)
    mock = Mock(return_value="VCP D6 SNC x01")
    monkeypatch.setattr(power, "ddc", mock)
    return manager, mock


def test_sleep_lease_and_recovery(panel):
    manager, mock = panel
    assert not manager.transition("renew")
    assert manager.transition("sleep")
    assert manager.pending.exists()
    assert not manager.transition("sleep")
    assert manager.transition("renew")
    manager.recover()
    assert mock.call_count == 2
    manager.deadline = 0
    assert not manager.transition("renew")
    manager.recover()
    assert not manager.pending.exists()
    assert manager.transition("wake")
    assert mock.call_args_list == [
        call("20", "getvcp", "D6", "--terse"),
        call("20", "--noverify", "setvcp", "D6", "04"),
        call("20", "--noverify", "setvcp", "D6", "01"),
        call("20", "getvcp", "D6", "--terse"),
    ]


def test_unavailable_or_unverified_panel_uses_software(panel, tmp_path):
    manager, mock = panel
    assert not power.DisplayPower(tmp_path, "").transition("sleep")
    mock.assert_not_called()
    mock.side_effect = subprocess.TimeoutExpired("ddcutil", 6)
    assert not manager.transition("sleep")
    assert not manager.pending.exists()
    assert mock.call_count == 1


def test_interrupted_sleep_and_failed_wake_retry(panel):
    manager, mock = panel
    manager.pending.touch()
    mock.return_value = "VCP D6 SNC x02"
    manager.recover()
    assert manager.pending.exists()
    mock.return_value = "VCP D6 SNC x01"
    manager.recover()
    assert not manager.pending.exists()


def test_slow_wake_polls_before_resending(panel):
    manager, mock = panel
    manager.pending.touch()
    mock.side_effect = ["", "VCP D6 SNC x02", "VCP D6 SNC x01"]
    assert manager.transition("wake")
    assert mock.call_count == 3
    assert mock.call_args_list[1] == mock.call_args_list[2]
    assert not manager.pending.exists()


def test_uncertain_write_triggers_direct_wake(panel):
    manager, mock = panel
    mock.side_effect = ["VCP D6 SNC x01", subprocess.TimeoutExpired("ddcutil", 6), "", "VCP D6 SNC x01"]
    assert not manager.transition("sleep")
    assert not manager.pending.exists()
    assert mock.call_args_list[2] == call("20", "--noverify", "setvcp", "D6", "01")
