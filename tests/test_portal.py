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
        for name in ("pve-2.3.0", "vpro-kvm-0.2.0", "qdevice-1.2.0", "vpro-amt-0.4.0"):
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
    for channel in ("screen", "ider"):
        with pytest.raises(WebSocketDisconnect):
            with portal.websocket_connect(base+channel+"/fixture"):
                pytest.fail("A browser must not connect directly to core")
    host=dict(ip="192.0.2.5",password="test-only",user="admin",fingerprint="a"*64)
    module.store.write({"fixture":host})
    assert "test-only" not in portal.get(base+"hosts").text
    assert portal.post(base+"status",json={"slot":"other"}).status_code==400
    writes=[]
    monkeypatch.setattr(module,"power",lambda cfg,action:writes.append(action) or {"accepted":True})
    ticket=portal.post(base+"prepare",json=dict(slot="fixture",action="on")).json()
    assert not writes
    assert portal.post(base+"power",json=ticket).is_success
    assert portal.post(base+"power",json=ticket).status_code==409
    assert writes==["on"]
    token=portal.post(base+"prepare",json=dict(slot="fixture",action="reset")).json()
    job=portal.post(base+"power",json={**token,"background":True}).json()["job"]
    for _ in range(50):
        response=portal.post(base+"status",json=dict(slot="fixture",job=job)).json()
        if not response.get("running"):
            break
    assert response=={"accepted":True} and writes==["on","reset"]
    assert portal.post(base+"power",json=token).status_code==409
    with pytest.raises(module.ProtocolError):
        module.verify(type("Socket",(),{"getpeercert":lambda *a,**k:b"changed"})(),host)


@pytest.mark.parametrize("action,state,code", [("on_uefi","8",2),("reset_uefi","2",10),("cycle_uefi","2",5)])
def test_uefi(portal, monkeypatch, action, state, code):
    from xml.etree import ElementTree as ET
    m = sys.modules["homelabos.plugins.vpro-amt"]
    calls = []
    flags = ET.fromstring("<data><OptionsCleared>true</OptionsCleared><InstanceID>boot</InstanceID>"
                          "<ElementName>boot</ElementName></data>")
    flags.tag = "{"+m.AMT+"AMT_BootSettingData}AMT_BootSettingData"
    envelope = ET.Element("Envelope")
    envelope.append(flags)
    ET.SubElement(flags,"BootguardStatus").text="3"
    for key in ("BIOSPause BIOSSetup BootMediaIndex ConfigurationDataReset FirmwareVerbosity "
                "ForcedProgressEvents IDERBootDevice LockKeyboard LockPowerButton LockResetButton "
                "LockSleepButton ReflashBIOS UseIDER UseSOL UseSafeMode UserPasswordBypass").split():
        ET.SubElement(flags,key).text = "false"
    def fake(host, resource, method, body=""):
        calls.append(method.rsplit("/",1)[1])
        if resource=="AMT_BootCapabilities":
            return ET.fromstring("<data><BIOSSetup>true</BIOSSetup></data>")
        if resource=="AMT_BootSettingData":
            if body:
                assert m.field(ET.fromstring(body),"BIOSSetup")=="true"
                assert m.field(ET.fromstring(body),"BootguardStatus")=="3"
                flags.find("BIOSSetup").text="true"
                flags.find("OptionsCleared").text="false"
            return envelope
        xml=ET.fromstring(f'<root xmlns:a="{m.ADDR}" xmlns:w="{m.WS}">{body}</root>')
        if resource=="CIM_BootService":
            assert m.field(xml,"Role")=="1"
        else:
            assert resource=="CIM_PowerManagementService" and m.field(xml,"PowerState")==str(code)
        return ET.fromstring("<r><ReturnValue>0</ReturnValue></r>")
    monkeypatch.setattr(m,"soap",fake)
    monkeypatch.setattr(m,"status_of",lambda h:{"state":"3"})
    with pytest.raises(m.ProtocolError):
        m.power({},action)
    assert not calls
    monkeypatch.setattr(m,"status_of",lambda h:{"state":state})
    assert m.power({},action)["accepted"]
    assert calls==["Get","Get","SetBootConfigRole","Put","Get","RequestPowerStateChange"]
    # A cleared BIOSSetup=true is reusable on the next explicit confirmation.
    flags.find("OptionsCleared").text="true"
    assert m.power({},action)["accepted"]
    flags.find("OptionsCleared").text="false"
    with pytest.raises(m.ProtocolError):
        m.power({},action)
    assert calls[-2:]==["Get","Get"]


def test_reset_rejection_never_escalates(portal, monkeypatch):
    from xml.etree import ElementTree as ET
    m = sys.modules["homelabos.plugins.vpro-amt"]
    calls = []
    def fake(host, resource, action, body=""):
        calls.append(resource)
        if resource=="CIM_AssociatedPowerManagementService":
            return ET.fromstring("<r><PowerState>2</PowerState><AvailableRequestedPowerStates>10</AvailableRequestedPowerStates></r>")
        return ET.fromstring("<r><ReturnValue>2</ReturnValue></r>")
    monkeypatch.setattr(m,"soap",fake)
    with pytest.raises(m.ProtocolError,match="does not currently offer"):
        m.power({},"cycle_uefi")
    assert len(calls)==1
    with pytest.raises(m.ProtocolError,match="state 10"):
        m.power({},"reset")
    assert calls[1:]==["CIM_AssociatedPowerManagementService","CIM_PowerManagementService"]


def test_amt_firmware_log(portal, monkeypatch):
    import base64
    from xml.etree import ElementTree as ET
    m = sys.modules["homelabos.plugins.vpro-amt"]
    response = ET.fromstring("<r><ReturnValue>0</ReturnValue><RecordArray>!</RecordArray></r>")
    def fake(host, resource, action, body):
        assert resource=="AMT_MessageLog" and action.endswith("/GetRecords")
        return response
    monkeypatch.setattr(m,"soap",fake)
    m.store.write({"fixture":dict(ip="192.0.2.5",password="test-only",user="admin",fingerprint="a"*64)})
    def read():
        return portal.post("/api/plugins/vpro-amt/boot",json={"slot":"fixture"}).json()
    assert read()=={}
    def record(code):
        raw=(1700000000).to_bytes(4,"little")+bytes.fromhex("ff0f6f026801ff220040")+bytes([code])
        ET.SubElement(response,"RecordArray").text=base64.b64encode(raw).decode()
    record(5)
    record(19)
    assert read()=={"event":"UEFI setup","timestamp":1700000000}
    response.remove(response.findall("RecordArray")[1])
    assert read()["event"]=="OS boot started"


def test_amt_decimation(portal):
    import asyncio
    import struct

    module = sys.modules["homelabos.plugins.vpro-amt"]

    class Stream:
        def __init__(self):
            self.writes, self.events = [], []

        def write(self, packet):
            self.writes.append(packet)

        async def drain(self):
            pass

        async def send_json(self, event):
            self.events.append(event)

        async def send_bytes(self, pixels):
            self.events.append(pixels)

    def reply(payload):
        return struct.pack("!B3xI", 3, len(payload)) + payload

    async def run():
        reader, stream = asyncio.StreamReader(), Stream()
        ext = b"\0KvmExtCmd\0"
        # An acknowledgement alone does not prove that the video is native.
        reader.feed_data(reply(ext+b"\x01\x02\x01")+reply(ext+b"\x02\0"))
        reader.feed_data(reply(ext+b"\x01\x01\x01")+reply(b"ignore"))
        reader.feed_data(struct.pack("!BBHHHHHi", 0,0,1,0,0,1,1,0)+b"\x00\xf8")
        reader.feed_data(struct.pack("!BBHHHHHi", 0,0,1,0,0,4096,2160,-223))
        reader.feed_data(reply(ext+b"\x01\x01\x00"))
        reader.feed_data(struct.pack("!B3xI",3,4097))
        with pytest.raises(module.ProtocolError, match="Oversized"):
            await module.frames(stream,reader,stream,2048,1080)
        assert stream.events == [
            {"width":2048,"height":1080}, {"decimated":True}, {"decimated":True},
            struct.pack("!HHHH",0,0,1,1)+b"\x00\xf8",
            {"width":4096,"height":2160}, {"decimated":False},
        ]
        assert [p[8:] for p in stream.writes if p[0]==6] == [
            ext+b"\x01",ext+b"\x02\x01",ext+b"\x01",ext+b"\x01",
        ]

    asyncio.run(run())


def test_direct_storage_handshake(portal):
    import asyncio
    import struct

    module = sys.modules["homelabos.plugins.vpro-amt"]
    sent = []

    class Writer:
        def write(self, data):
            sent.append(data)

    def reply(status, kind, payload=b""):
        return struct.pack("<BB2xBI", 20, status, kind, len(payload)) + payload

    async def handshake():
        reader = asyncio.StreamReader()
        reader.feed_data(b"\x11" + bytes(12) + reply(0, 0, b"\x04")
                         + reply(1, 4, b"\x03lab\x03abc\x04auth") + reply(0, 4))
        reader.feed_eof()
        await module.redirect(reader, Writer(), dict(user="admin", password="fixture"), storage=True)

    asyncio.run(handshake())
    assert sent[0] == b"\x10\0\0\0IDER"
    assert len(sent) == 4  # No KVM command after the digest response.
    assert b"fixture" not in b"".join(sent)


def test_quorum_signal_and_cache(portal, monkeypatch):
    module = sys.modules["homelabos.plugins.pve"]
    base = "/api/plugins/pve/"
    assert portal.get(base+"quorum").json() == {"error": "Connect PVE"}
    calls = []
    cluster = dict(type="cluster", name="real-cluster", quorate=1)

    def fake(cfg, path, form=None):
        assert form is None
        if path == "cluster/resources":
            return [dict(type="node", node="n1")]
        assert path == "cluster/status"
        calls.append(path)
        return [cluster, dict(type="node", name="n1", online=1, nodeid=1)]

    monkeypatch.setattr(module, "api", fake)
    cfg = dict(name="alias", url="https://test.example", token_id="lab@pve!panel", secret="fixture")
    assert portal.put(base+"connection", json=cfg).is_success
    result = portal.get(base+"quorum").json()
    assert result == dict(name="real-cluster", quorate=True, nodes=[dict(name="n1", id="1", online=True)])
    assert portal.get(base+"quorum").json() == result and len(calls) == 1
    cluster["quorate"] = "0"
    assert portal.put(base+"connection", json=cfg).is_success
    assert portal.get(base+"quorum").json()["quorate"] is False
    cluster.pop("quorate")
    module.monitor.quorum_cache = None
    assert portal.get(base+"quorum").json() == {"error": "Quorum unavailable"}
    assert portal.delete(base+"connection").is_success
    assert "quorate" not in portal.get(base+"quorum").json()


def test_witness_node_ids_and_cluster_isolation(portal):
    parse = sys.modules["homelabos.plugins.qdevice"].parse
    raw = """QNetd address: 192.0.2.3:5403
TLS: Required (client certificate required)
Connected clients: 3
Connected clusters: 2
---clients---
Cluster "lab":
    Node ID 2:
        Client address: 192.0.2.2:4255
        Vote: No change (ACK)
    Node ID 1:
        Client address: [::ffff:192.0.2.1]:5342
Cluster "other":
    Node ID 1:
        Client address: 192.0.2.4:7212
"""
    data = parse(raw, None)
    assert data["groups"]["lab"] == [dict(id="2", ip="192.0.2.2"), dict(id="1", ip="192.0.2.1")]
    assert data["peers"] is None
    assert parse(raw, {"cluster":"other"})["peers"] == ["192.0.2.4"]


def test_truenas(portal, monkeypatch):
    import asyncio
    import json
    import time
    from contextlib import asynccontextmanager

    release = Path(__file__).parents[1] / "marketplace/releases/truenas-1.0.1.tar.gz"
    installed = portal.post("/api/plugins/install", json={"url": release.as_uri()})
    assert installed.is_success, installed.text
    tn = sys.modules["homelabos.plugins.truenas"]
    assert tn.can_replicate({"privilege": {"roles": ["REPLICATION_ADMIN"]}})
    assert not tn.can_replicate({"privilege": {"roles": {"REPLICATION_TASK_WRITE": True}}})
    assert not tn.can_replicate({"privilege": {"roles": "FULL_ADMIN"}})
    base = "/api/plugins/truenas/"
    endpoint = base + "connection"
    app, = [a for a in portal.get("/api/portal").json() if a["id"] == "truenas"]
    assert app["routes"] == {"connection": ["GET", "PUT", "DELETE"]}
    assert portal.get("/apps/truenas/src/web.html").is_success
    assert not portal.get(base+"status").json()["configured"]
    assert portal.get(base+"status", headers={"X-HomelabOS": ""}).status_code == 403
    key = "123-test-only"
    cfg = dict(url="https://nas.example:443/", secret=key, manage=True)
    for url in ["http://nas", "https://user@nas", "https://nas/api", "https://nas?key=123", "https://nas:0"]:
        r = portal.put(endpoint, json=dict(cfg, url=url))
        assert r.status_code == 400 and key not in r.text

    runs = []
    task = dict(id=9, name="Offsite", direction="PUSH", enabled=True, state={"state": "FINISHED"},
                source_datasets=["test/photos"], target_dataset="vault/photos", credentials=key)
    disk = dict(name="sdc", model="Disk", serial=key)
    member = dict(disk="sdc", status="ONLINE", stats=dict(checksum_errors=1, read_errors=2, write_errors=0))
    pool = dict(name="test", status="ONLINE", healthy=True, size=8192, allocated=2048, free=6144,
                topology={"data": [{"children": [member]}]})
    das = dict(slots=[None, dict(device="sdc", celsius=37, serial=key)]+[None]*6, fans=[{"rpm": 970}])
    roles = ["READONLY_ADMIN"]
    replies = {"pool.query": [pool], "pool.dataset.query": [{"id": "test/photos", "used": {"rawvalue": "2048"}}],
               "disk.query": [disk], "disk.temperatures": {"sdc": 38}, "system.info": {"version": "25.10.10"},
               "replication.query": [task], "webui.das.telemetry": das,
               "alert.list": [dict(klass="SMARTFailedSelfTest", formatted="Failed", args=key),
                              dict(klass="SMART", dismissed=True), dict(klass="Other", formatted=key)],
               "auth.me": {"privilege": {"roles": {"$set": roles}}}}

    class Client:
        async def call(self, method, *params):
            if method == "replication.run":
                runs.append(params)
                return 42
            return replies.get(method)

    @asynccontextmanager
    async def session(config, event):
        assert config.endpoint() == "wss://nas.example:443/api/current"
        if config.secret != key:
            raise OSError(config.secret)
        client = Client()
        async def call(method, *args):
            if method == "core.subscribe":
                event({"eth0": dict(received_bytes_rate=125, sent_bytes_rate=60)})
            return await Client.call(client, method, *args)
        client.call = call
        yield client

    monkeypatch.setattr(tn, "session", session)
    assert portal.put(endpoint, json=cfg).status_code == 400
    assert portal.put(endpoint, json=dict(cfg, manage=False)).is_success
    prepare = lambda: portal.post(base+"prepare", json={"id": 9})
    execute = lambda t: portal.post(base+"execute", json=t)
    assert prepare().status_code == 409
    roles.append("REPLICATION_TASK_WRITE")
    assert portal.put(endpoint, json=cfg).json() == {"pools": 1}
    bad = portal.put(endpoint, json=dict(cfg, secret=key+"invalid"))
    assert bad.status_code == 400 and key not in bad.text
    for _ in range(50):
        state = portal.get(base+"status").json()
        if "storage" in state and "tasks" in state:
            break
        time.sleep(.02)
    assert key not in json.dumps(state) and key not in portal.get(endpoint).text
    assert state["storage"]["members"][0]["errors"] == [2, 0, 1]
    assert state["datasets"][0]["used"] == 2048
    assert state["das"]["slots"][1] == dict(device="sdc", celsius=37)
    assert state["network"][0]["points"] == [[125, 60]]
    assert len(state["alerts"]) == 1
    assert state["temps"]["sdc"] == 38
    ticket = prepare().json()
    task["target_dataset"] = "elsewhere"
    assert execute(ticket).status_code == 409
    task["state"]["state"] = "RUNNING"
    assert prepare().status_code == 409
    task["state"]["state"] = "FINISHED"
    ticket = prepare().json()
    assert not runs
    assert execute(ticket).json() == dict(job=42)
    assert execute(ticket).status_code == 409
    assert prepare().status_code == 409 and runs == [(9,)]
    assert portal.delete(endpoint).is_success
    assert not portal.get(base+"status").json()["configured"]

    class Socket:
        def __init__(self):
            self.frames = asyncio.Queue()

        async def send(self, payload):
            request = json.loads(payload)
            assert request["method"] == "core.subscribe"
            await self.frames.put({"method":"collection_update", "params":{
                "collection":"reporting.realtime", "fields":{"interfaces":{"eth1":{}}}}})
            await self.frames.put({"id":request["id"], "result":"subscribed"})

        async def __aiter__(self):
            yield json.dumps(await self.frames.get())
            yield json.dumps(await self.frames.get())

    async def check():
        events = []
        rpc = tn.RPC(Socket(), events.append)
        _, result = await asyncio.gather(rpc.read(), rpc.call("core.subscribe", "reporting.realtime"))
        assert result == "subscribed" and events == [{"eth1":{}}]

    asyncio.run(check())
