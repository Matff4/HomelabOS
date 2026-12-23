import asyncio
import base64
import io
import json
import os
import tarfile
import time
import types
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from core.app import create_app, reset_runtime
from core.settings import settings
from core.services.credentials import CredentialStore


def release(name):
    return Path(__file__).parents[1] / "marketplace/releases" / (name + ".tar.gz")


# Exercise the exact optional package shipped with the offline marketplace.
agents = types.ModuleType("agent_package")
with tarfile.open(release("agents-1.0.0")) as archive:
    exec(compile(archive.extractfile("main.py").read(), "agents/main.py", "exec"), agents.__dict__)
AgentHub, Pair = agents.AgentHub, agents.Pair


@pytest.fixture
def kiosk(monkeypatch, data_dir, apps_dir):
    reset_runtime()
    for k, v in dict(dev=True, mock_hal=True, data_dir=data_dir, apps_dir=apps_dir,
                     plugins_dir=data_dir/"plugins").items():
        monkeypatch.setattr(settings, k, v)
    origin = f"http://127.0.0.1:{settings.port}"
    with TestClient(create_app(), base_url=origin, client=("127.0.0.1", 41560)) as c:
        c.headers.update({"X-HomelabOS": "console", "Origin": origin})
        yield c
    reset_runtime()


def install(c, name):
    r = c.post("/api/plugins/install", json={"url": release(name).as_uri()})
    assert r.is_success, r.text


def test_optional_listener(kiosk, data_dir):
    c = kiosk
    assert c.get("/api/agents").status_code == 404
    assert c.get("/api/plugin-settings").json() == []
    assert not (data_dir/"agents").exists()
    install(c, "agents-1.0.0")
    base = "/api/plugins/agents"
    assert c.get("/api/plugin-settings").json()[0]["id"] == "agents"
    for _ in range(50):
        state = c.get(base + "/status")
        if state.is_success:
            break
        time.sleep(.02)
    assert state.json()["port"] > 0
    assert c.post(base + "/invite", headers={"Origin": "https://invalid"}).status_code == 403
    assert len(c.post(base + "/invite").json()["code"]) == 64
    assert c.get(base + "/status").json()["pairing"]
    assert c.delete(base + "/invite").is_success
    assert not c.get(base + "/status").json()["pairing"]
    import socket
    assert c.delete(base).is_success
    with socket.socket() as sock:
        sock.settimeout(1)
        assert sock.connect_ex(("127.0.0.1", state.json()["port"])) != 0
    assert c.get("/api/plugin-settings").json() == []
    assert c.get(base + "/status").status_code == 404


def test_scoped_storage(data_dir):
    with pytest.raises(ValueError):
        CredentialStore(data_dir, "../pve")
    a, b = CredentialStore(data_dir, "a"), CredentialStore(data_dir, "b")
    a.write({"secret": "never-export-this"})
    assert b.read() is None
    assert CredentialStore(data_dir, "a").read()["secret"] == "never-export-this"
    root = data_dir / "credentials"
    blob = (root/"a.enc").read_bytes()
    assert b"never-export-this" not in blob
    (root/"b.enc").write_bytes(blob)
    with pytest.raises(ValueError):
        b.read()
    a.clear()
    assert a.read() is None


def test_remote_denied(client, monkeypatch):
    install(client, "pve-2.0.0")
    assert client.get("/api/plugin-settings").status_code == 403
    for route in ("status", "connection"):
        assert client.get("/api/plugins/pve/"+route).status_code == 403
    assert client.put("/api/plugins/pve/connection", json={}).status_code == 403
    monkeypatch.setattr(settings, "dev", False)
    assert client.delete("/api/plugins/pve").status_code == 403


def test_direct_pve(kiosk, monkeypatch, data_dir):
    import http.client
    import ssl

    c = kiosk
    install(c, "pve-2.0.0")
    base = "/api/plugins/pve"
    path = base + "/connection"
    assert c.get(base + "/status").json() == []
    assert [p["id"] for p in c.get("/api/plugin-settings").json()] == ["pve"]
    cfg = dict(name="lab", url="https://pve.example", token_id="reader@pve!monitor", secret="private-example")
    for url in ("http://pve.example", "https://user@pve.example", "https://pve.example/path"):
        result = c.put(path, json=dict(cfg, url=url))
        assert result.status_code == 400 and cfg["secret"] not in result.text
    calls = []

    class Fake:
        status = 200

        def __init__(self, host, port, timeout, context):
            assert host == "pve.example" and port == 443
            assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED

        def request(self, method, url, headers):
            assert method == "GET" and url == "/api2/json/cluster/resources"
            assert headers["Authorization"] == "PVEAPIToken=reader@pve!monitor=private-example"
            calls.append(url)

        def getresponse(self):
            return self

        def read(self, limit):
            return json.dumps({"data": [
                dict(type="node", node="n1", status="online", cpu=.25, maxcpu=8, mem=5, maxmem=10),
                dict(type="node", node="n2", status="online", cpu=1, maxcpu=4, mem=10, maxmem=30),
                dict(type="lxc", node="n1", status="running", name="test", vmid=100, tags="hidden-tag"),
                dict(type="qemu", node="n1", status="stopped", vmid=101, template=1),
                dict(type="storage", node="n1", status="available", shared=1, storage="nas"),
                dict(type="storage", node="n2", status="available", shared=1, storage="nas"),
            ]}).encode()

        def close(self):
            pass

    monkeypatch.setattr(http.client, "HTTPSConnection", Fake)
    assert c.put(path, json=cfg).json() == {"nodes": 2, "guests": 1}
    snapshot = c.get(base + "/status").json()[0]
    assert snapshot["cpu"] == .5 and snapshot["memory"] == .375
    assert len(snapshot["storage"]) == 1
    assert snapshot["guests"][0]["vmid"] == 100
    assert "hidden-tag" not in str(snapshot)
    for endpoint in (path, base + "/status", "/api/config", "/api/layout"):
        result = c.get(endpoint)
        assert cfg["secret"] not in result.text and cfg["token_id"] not in result.text
    assert len(calls) == 1
    Fake.status = 302
    assert c.put(path, json=dict(cfg, name="new")).status_code == 400
    assert c.get(path).json()["name"] == "lab" and len(calls) == 2
    with tarfile.open(fileobj=io.BytesIO(c.get("/api/system/backup").content)) as archive:
        for member in archive:
            assert "/credentials/" not in member.name and "/agents/" not in member.name
            if member.isfile():
                assert cfg["secret"].encode() not in archive.extractfile(member).read()
    Fake.status = 200
    # Reinstall on top, as on plugin updates. Existing credentials must survive.
    assert c.post(base + "/update", json={"url": release("pve-2.0.0").as_uri()}).is_success
    for _ in range(50):
        if c.get(base + "/status").json()[0].get("nodes"):
            break
        time.sleep(.02)
    assert c.get(base + "/status").json()[0]["cpu"] == .5
    assert c.delete(path).is_success
    assert c.get(base + "/status").json() == []
    assert CredentialStore(data_dir, "pve").read() is None
    assert c.put(path, json=cfg).is_success
    assert c.delete(base).is_success
    assert CredentialStore(data_dir, "pve").read() is None


def test_pair_once_and_expiry(tmp_path):
    hub = AgentHub(tmp_path)
    hub.context()
    key = ec.generate_private_key(ec.SECP256R1()).public_key()
    raw = key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    hub.create_invite()
    msg = Pair(op="pair", name="host", key=base64.b64encode(raw).decode(),
               secret=hub.invite[0])
    hub.invite = (msg.secret, time.monotonic()-1)
    assert hub.enroll(msg) is None
    hub.create_invite()
    assert hub.enroll(msg) is None
    msg.secret = hub.invite[0]
    assert hub.enroll(msg)["ok"]
    assert hub.enroll(msg) is None
    assert len(hub.list()) == 1


@pytest.mark.skipif(not os.getenv("AGENT_BIN"), reason="Set AGENT_BIN to the compiled Go agent")
def test_go_wire(tmp_path):
    async def test():
        hub = AgentHub(tmp_path)
        await hub.start("127.0.0.1", 0)
        config = tmp_path / "cfg.json"
        config.write_text(json.dumps({"core": f"127.0.0.1:{hub.port}", "name": "lab"}))
        async def agent(mode, code="", file="identity"):
            p = await asyncio.create_subprocess_exec(
                os.environ["AGENT_BIN"], "-config", str(config), "-identity",
                str(tmp_path/file), mode, stdin=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
            _, stderr = await p.communicate((code+"\n").encode())
            return p.returncode, stderr.decode()
        try:
            code = hub.create_invite()
            bad = ("A" if code[0] != "A" else "B") + code[1:]
            assert "pin mismatch" in (await agent("pair", bad))[1]
            assert not hub.devices
            rc, err = await agent("pair", code)
            assert rc == 0, err
            assert (await agent("pair", code, "second"))[0] != 0
            rc, err = await agent("once")
            assert rc == 0, err
            assert hub.list()[0]["online"]
            uid = hub.list()[0]["id"]
            hub.close()
            hub = AgentHub(tmp_path)
            await hub.start("127.0.0.1", 0)
            config.write_text(json.dumps({"core": f"127.0.0.1:{hub.port}", "name": "lab"}))
            assert (await agent("once"))[0] == 0
            hub.remove(uid)
            assert (await agent("once"))[0] != 0
            assert hub.list() == []
        finally:
            hub.close()
    asyncio.run(test())
