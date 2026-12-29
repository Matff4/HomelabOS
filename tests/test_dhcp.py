import importlib.util
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from core.app import create_app, reset_runtime
from core.settings import settings

ROOT = Path(__file__).parents[1]
PACKAGE = ROOT / "marketplace/releases/dhcp-1.0.0.tar.gz"
BASE = "/api/plugins/dhcp/"
CFG = dict(start="192.0.2.100", end="192.0.2.199", gateway="192.0.2.1",
           dns="192.0.2.2", domain="test.home.arpa", minutes=10)


def test_dhcp_plugin(client):
    assert client.post("/api/plugins/install", json={"url": PACKAGE.as_uri()}).is_success
    assert client.get(BASE + "status").status_code == 403
    assert client.post(BASE + "prepare", json={"action": "start"}).status_code == 403


def test_local_dhcp_controls(monkeypatch, data_dir, apps_dir):
    reset_runtime()
    for k, v in dict(dev=True, mock_hal=True, data_dir=data_dir, apps_dir=apps_dir,
                     plugins_dir=data_dir / "plugins").items():
        monkeypatch.setattr(settings, k, v)
    origin = f"http://127.0.0.1:{settings.port}"
    with TestClient(create_app(), base_url=origin, client=("127.0.0.1", 41560)) as c:
        c.headers.update({"X-HomelabOS": "console", "Origin": origin})
        assert c.post("/api/plugins/install", json={"url": PACKAGE.as_uri()}).is_success
        assert c.get("/apps/dhcp/src/index.html").is_success
        plugin = sys.modules["homelabos.plugins.dhcp"]
        calls = []

        async def fake(data):
            calls.append(data)
            return dict(config=CFG, enabled=False, running=False)

        monkeypatch.setattr(plugin, "command", fake)
        draft = dict(action="start", previous=CFG, enabled=False, confirmed=True)
        assert c.post(BASE + "prepare", json=draft, headers={"Origin": "http://other"}).status_code == 403
        assert c.post(BASE + "prepare", json=dict(draft, previous=None)).status_code == 409
        token = c.post(BASE + "prepare", json=draft).json()["token"]
        assert all(m["action"] == "status" for m in calls)
        assert c.post(BASE + "confirm", content=token).is_success
        assert calls[-1] == draft
        assert c.post(BASE + "confirm", content=token).status_code == 409
        assert c.post(BASE + "prepare", json=dict(draft, action="save", config=CFG)).is_success
        assert calls[-1]["action"] == "save" and "confirmed" not in calls[-1]
        assert c.delete(BASE.rstrip("/")).is_success
    reset_runtime()


@pytest.fixture
def control(tmp_path):
    spec = importlib.util.spec_from_file_location("dhcp_control", ROOT / "scripts/dhcp/control.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    m.ETC, m.CONF, m.ENABLED = tmp_path, tmp_path/"conf", tmp_path/"enabled"
    m.POLICY, m.LEASES = tmp_path/"network", tmp_path/"leases"
    m.POLICY.write_text('{"address":"192.0.2.10/24","protected":["192.0.2.200"]}')
    m.addresses = lambda: {"eth0": [m.IPv4Interface("192.0.2.10/24")],
                           "wlan0": [m.IPv4Interface("192.0.2.214/24")]}
    m.active = lambda: False
    m.run = lambda *args, **kwargs: m.subprocess.CompletedProcess(args, 0)
    return m


@pytest.mark.parametrize("change", [
    {"start":"192.0.2.0"}, {"start":"192.0.2.1"}, {"end":"192.0.2.200"},
    {"end":"192.0.3.15"}, {"end":"192.0.2.99"}, {"gateway":"192.0.3.1"},
    {"dns":"192.0.2.120"}, {"dns":"0.0.0.0"}, {"minutes":True}, {"minutes":1},
    {"domain":"test\nconf-file=/tmp/fake"}, {"interface":"wlan0"},
])
def test_bad_pool(control, change):
    with pytest.raises(ValueError):
        control.handle(dict(action="save", previous=None, enabled=False, config={**CFG, **change}))
    assert not control.CONF.exists()


def test_save_off_and_failed_start(control):
    calls = []
    control.service = calls.append
    result = control.handle(dict(action="save", previous=None, enabled=False, config=CFG))
    assert not calls and not result["enabled"] and not result["running"]
    before = control.CONF.read_text()
    assert "port=0\n" in before and "interface=eth0\n" in before and "10m\n" in before
    start = dict(action="start", previous=CFG, enabled=False)
    with pytest.raises(ValueError):
        control.handle(start)

    def fail(action):
        calls.append(action)
        if action == "restart":
            raise ValueError("unavailable")

    control.service = fail
    with pytest.raises(ValueError, match="Restored"):
        control.handle(dict(start, confirmed=True))
    assert calls == ["restart", "stop"]
    assert not control.ENABLED.exists() and control.CONF.read_text() == before
