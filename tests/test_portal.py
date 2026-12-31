import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from core.app import create_app, reset_runtime
from core.models.manifest import WebApp
from core.settings import settings


@pytest.fixture
def portal(monkeypatch, apps_dir, data_dir):
    reset_runtime()
    for k, v in dict(dev=True, mock_hal=True, data_dir=data_dir, apps_dir=apps_dir,
                     plugins_dir=data_dir/"plugins").items():
        monkeypatch.setattr(settings, k, v)
    origin = f"http://127.0.0.1:{settings.port}"
    with TestClient(create_app(), base_url=origin, client=("127.0.0.1", 41560)) as c:
        assert c.get("/api/portal").status_code == 403
        c.headers.update({"X-HomelabOS": "console", "Origin": origin})
        for name in ("pve-2.1.0", "vpro-kvm-0.2.0", "qdevice-1.0.0"):
            release = Path(__file__).parents[1] / "marketplace/releases" / (name + ".tar.gz")
            r = c.post("/api/plugins/install", json={"url": release.as_uri()})
            assert r.is_success, r.text
        yield c
    reset_runtime()


def test_catalog(portal):
    def apps():
        return {app["id"]: app for app in portal.get("/api/portal").json()}

    assert set(apps()) == {"pve", "vpro-kvm", "qdevice"}
    assert apps()["pve"]["routes"]["connection"] == ["GET", "PUT", "DELETE"]
    for key in ["pve", "qdevice"]:
        page = portal.get(f"/apps/{key}/src/web.html")
        assert page.is_success and page.headers["content-type"].startswith("text/html")
    assert portal.get("/api/plugins/pve/connection").json()["configured"] is False
    assert portal.delete("/api/plugins/vpro-kvm").is_success
    assert set(apps()) == {"pve", "qdevice"}


def test_qdevice(portal):
    url = "/api/plugins/qdevice/witness"
    assert portal.get(url).json() == {"watch": None, "status": None}
    watch = dict(cluster="lab", first="192.0.2.1", second="192.0.2.2")
    assert portal.put(url, json=dict(watch, second=watch["first"])).status_code == 400
    assert portal.put(url, json=watch).is_success
    assert portal.get(url).json()["watch"] == watch
    parse = sys.modules["homelabos.plugins.qdevice"].parse
    raw = """QNetd address: 192.0.2.3:5403
TLS: Required (client certificate required)
Connected clients: 3
Connected clusters: 2
---clients---
Cluster "lab":
    Client address: 192.0.2.1:34567
    Client address: 192.0.2.2
Cluster "other":
    Client address: 192.0.2.4
"""
    assert parse(raw, watch)["peers"] == [watch["first"], watch["second"]]
    with pytest.raises(ValueError):
        parse(raw.replace("---clients---", ""), watch)


@pytest.mark.parametrize("routes", [{"../config": ["GET"]}, {"config": []}, {"run": ["CONNECT"]}])
def test_bad_routes(routes):
    with pytest.raises(ValueError):
        WebApp(description="Test", icon="test", page="src/web.html", routes=routes)
