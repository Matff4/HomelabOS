import asyncio
import base64
import io
import json
import os
import tarfile
import time
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from core.app import create_app
from core.services.agents import AgentHub, Pair, Report
from core.settings import settings


def test_management_is_local_and_no_secrets_in_backup(client):
    assert client.get("/api/agents").status_code == 403
    assert client.post("/api/agents/invite").status_code == 403
    backup = client.get("/api/system/backup")
    with tarfile.open(fileobj=io.BytesIO(backup.content)) as archive:
        assert not any("/agents/" in name for name in archive.getnames())


def test_console_lifecycle(monkeypatch, data_dir, apps_dir):
    for k, v in dict(dev=True, mock_hal=True, data_dir=data_dir, apps_dir=apps_dir,
                     plugins_dir=data_dir/"plugins").items():
        monkeypatch.setattr(settings, k, v)
    origin = f"http://127.0.0.1:{settings.port}"
    with TestClient(create_app(), base_url=origin, client=("127.0.0.1", 41560)) as c:
        c.headers.update({"X-HomelabOS": "console"})
        assert c.post("/api/agents/invite").status_code == 403
        c.headers["Origin"] = origin
        code = c.post("/api/agents/invite").json()["code"]
        assert len(code) == 64
        assert c.get("/api/agents").json()["pairing"]
        assert c.delete("/api/agents/invite").is_success
        assert not c.get("/api/agents").json()["pairing"]

        archive = Path(__file__).parents[1]/"marketplace/releases/pve-1.0.0.tar.gz"
        install = c.post("/api/plugins/install", json={"url": archive.as_uri()})
        assert install.is_success, install.text
        hub = c.app.state.agents
        hub.devices["abc"] = {"name": "lab"}
        rows = [
            dict(type="node", node="n1", status="online", cpu=0.25, maxcpu=8, mem=5, maxmem=10),
            dict(type="node", node="n2", status="online", cpu=1.0, maxcpu=4, mem=10, maxmem=30),
            dict(type="lxc", node="n1", status="running", name="test", vmid=100),
            dict(type="storage", node="n1", status="available", shared=1, storage="nas"),
            dict(type="storage", node="n2", status="available", shared=1, storage="nas"),
        ]
        report = Report(op="report", version="0.1.0", metrics={"pve":{"resources":rows}})
        hub.samples["abc"] = (time.time(), report)
        path = "/api/plugins/pve/status"
        result = c.get(path)
        assert result.is_success, result.text
        snapshot = result.json()[0]
        assert snapshot["cpu"] == 0.5 and snapshot["memory"] == 0.375
        assert len(snapshot["storage"]) == 1
        assert snapshot["guests"][0]["vmid"] == 100
        hub.samples["abc"] = (time.time()-61, report)
        assert c.get(path).json()[0]["error"] == "Agent offline"
        assert c.delete("/api/agents/abc").is_success
        assert c.get(path).json() == []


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
