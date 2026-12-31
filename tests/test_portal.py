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
        for name in ("pve-2.2.0", "vpro-kvm-0.2.0", "qdevice-1.0.1", "vpro-amt-0.1.0"):
            release = Path(__file__).parents[1] / "marketplace/releases" / (name + ".tar.gz")
            r = c.post("/api/plugins/install", json={"url": release.as_uri()})
            assert r.is_success, r.text
        yield c
    reset_runtime()


def test_catalog(portal):
    def apps():
        return {app["id"]: app for app in portal.get("/api/portal").json()}

    assert set(apps()) == {"pve", "vpro-kvm", "qdevice", "vpro-amt"}
    assert apps()["pve"]["routes"]["connection"] == ["GET", "PUT", "DELETE"]
    for key in ["pve", "qdevice", "vpro-amt"]:
        page = portal.get(f"/apps/{key}/src/web.html")
        assert page.is_success and page.headers["content-type"].startswith("text/html")
    assert portal.get("/api/plugins/pve/connection").json()["configured"] is False
    assert portal.delete("/api/plugins/vpro-kvm").is_success
    assert set(apps()) == {"pve", "qdevice", "vpro-amt"}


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


@pytest.mark.parametrize("kind,action", [("qemu","reboot"), ("lxc","shutdown"), ("lxc","backup"), ("qemu","start")])
def test_guest_tasks(portal, monkeypatch, kind, action):
    module = sys.modules["homelabos.plugins.pve"]
    base = "/api/plugins/pve/"
    row = dict(node="n1", name="lab", type=kind, vmid=100)
    req = dict(row, action=action, storage="store" if action=="backup" else None)
    writes = []
    moved = False

    def fake(cfg, path, form=None):
        if form is not None:
            writes.append((path,form))
            return "UPID:n1:job"
        if path == "cluster/resources":
            guest = dict(row,status="stopped" if action=="start" else "running")
            if moved:
                guest["node"]="n2"
            return [dict(type="node",node="n1",status="online"),guest]
        assert path=="nodes/n1/storage?content=backup"
        return [dict(active=1,storage="store",content="backup"),dict(active=0,storage="off",content="backup")]

    monkeypatch.setattr(module,"api",fake)
    cfg=dict(name="lab",url="https://test.example",token_id="lab@pve!panel",secret="fixture")
    assert portal.put(base+"connection",json=cfg).is_success
    assert portal.post(base+"prepare",json=req).status_code==409
    assert portal.put(base+"connection",json=dict(cfg,manage=True)).is_success
    assert "fixture" not in portal.get(base+"connection").text
    assert portal.get(base+"targets?node=n1").json()==[{"id":"store","free":None}]
    assert portal.post(base+"prepare",json=dict(req,node="../outside")).status_code>=400
    ticket=portal.post(base+"prepare",json=req).json()
    moved=True
    assert portal.post(base+"execute",json=ticket).status_code==409
    moved=False
    assert not writes
    ticket=portal.post(base+"prepare",json=req).json()
    assert portal.post(base+"execute",json=ticket).is_success
    assert portal.post(base+"execute",json=ticket).status_code==409
    assert len(writes)==1
    if action=="backup":
        assert writes[0]==("nodes/n1/vzdump",dict(vmid=100,storage="store",mode="snapshot",compress="zstd",remove=0))
    else:
        assert writes[0]==(f"nodes/n1/{kind}/100/status/{action}",{})
    assert portal.get(base+"operations").json()["jobs"][0]["result"]=="Submitted"


def test_amt_controls(portal, monkeypatch):
    from starlette.websockets import WebSocketDisconnect
    module = sys.modules["homelabos.plugins.vpro-amt"]
    base="/api/plugins/vpro-amt/"
    assert portal.get(base+"hosts").json()==[]
    with pytest.raises(WebSocketDisconnect):
        with portal.websocket_connect(base+"screen/fixture"):
            pytest.fail("A browser must not connect directly to core")
    host=dict(ip="192.0.2.5",password="test-only",user="admin",fingerprint="a"*64)
    module.store.write({"fixture":host})
    assert "test-only" not in portal.get(base+"hosts").text
    assert portal.post(base+"status",json={"slot":"other"}).status_code==400
    writes=[]
    monkeypatch.setattr(module,"power",lambda cfg,action:writes.append(action))
    ticket=portal.post(base+"prepare",json=dict(slot="fixture",action="on")).json()
    assert not writes
    assert portal.post(base+"power",json=ticket).is_success
    assert portal.post(base+"power",json=ticket).status_code==409
    assert writes==["on"]
    with pytest.raises(module.ProtocolError):
        module.verify(type("Socket",(),{"getpeercert":lambda *a,**k:b"changed"})(),host)
