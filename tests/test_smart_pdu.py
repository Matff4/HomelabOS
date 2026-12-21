"""No test opens a physical PDU. Exercise the released code using fake IO."""

import io
import json
import os
import sqlite3
import sys
import tarfile
import threading
import time
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from core.app import create_app, reset_runtime
from core.services.marketplace import offline_catalog
from core.settings import settings

URLS = {p.id: str(p.tarball_url) for p in offline_catalog().plugins}
BASE = "/api/plugins/smart-pdu"
ACTION = BASE + "/action/pdu_cycle"
LOCAL = "http://127.0.0.1:8000"
STATUS = """SmartPDU/2 CYCLE20
PDU:  ON
OLED: ON
Batt: 4.21 V
Addr: 0xF8
Volt: 240.5 V
Curr: 0.510 A
Pwr:  81.3 W
Erg:  5.290 kWh
Freq: 49.9 Hz
PF:   0.66
"""


def install(client, key):
    return client.post("/api/plugins/install", json={"url": URLS[key]})


@pytest.fixture
def kiosk(apps_dir, data_dir, monkeypatch):
    reset_runtime()
    monkeypatch.setattr(settings, "data_dir", data_dir)
    monkeypatch.setattr(settings, "plugins_dir", data_dir / "plugins")
    monkeypatch.setattr(settings, "apps_dir", apps_dir)
    monkeypatch.setattr(settings, "mock_hal", True)
    monkeypatch.setattr(settings, "port", 8000)
    with TestClient(create_app(), base_url=LOCAL, client=("127.0.0.1", 5000),
                    headers={"Origin": LOCAL}) as client:
        assert install(client, "smart-pdu").status_code == 409
        assert install(client, "database-core").is_success
        assert install(client, "smart-pdu").is_success
        yield client
    reset_runtime()


class FakePort:
    writes = 0
    closed = False
    fail = False

    def __init__(self, module):
        self.module = module
        self.frame = STATUS

    def status(self):
        return self.module.parse_status(self.frame)

    def cycle(self):
        self.writes += 1
        if self.fail:
            raise OSError("USB disappeared")

    def close(self):
        self.closed = True


@pytest.fixture
def pdu(kiosk):
    module = sys.modules["homelabos.plugins.smart-pdu"]
    module.monitor.port = FakePort(module)
    module.monitor.poll()
    return module


def test_status_and_legacy_lockout(kiosk, pdu):
    sample = kiosk.get(BASE + "/status").json()
    assert sample["online"]
    assert sample["reading"]["watts"] == 81.3
    assert sample["reading"]["kwh"] == 5.29
    assert sample["reading"]["battery_v"] == 4.21
    port = pdu.monitor.port
    for frame in (STATUS.split("\n", 1)[1], STATUS.replace("81.3", "nan"),
                  STATUS.replace("PDU:  ON", "PDU:  OFF"), "partial"):
        port.frame = frame
        pdu.monitor.poll()
        assert kiosk.post(ACTION + "/prepare", json={}).status_code == 409
    assert port.writes == 0 and port.closed
    assert not kiosk.get(BASE + "/status").json()["online"]


def test_only_confirmed_local_one_shot(kiosk, pdu):
    port = pdu.monitor.port
    assert kiosk.post(ACTION, json={"mode": "momentary"}).status_code == 422
    assert kiosk.post(ACTION + "/prepare", headers={"Origin": "http://example.org"},
                      json={}).status_code == 403
    assert kiosk.post(ACTION, json={"mode": "confirm", "token": "unknown"}).status_code == 409
    token = kiosk.post(ACTION + "/prepare", json={}).json()["token"]
    assert port.writes == 0
    payload = {"mode": "confirm", "token": token}
    assert kiosk.post(ACTION, json=payload).is_success
    assert kiosk.post(ACTION, json=payload).status_code == 409
    assert kiosk.post(ACTION + "/prepare", json={}).status_code == 409
    assert port.writes == 1


def test_remote_client_denied_even_with_local_headers(client):
    assert install(client, "database-core").is_success
    assert install(client, "smart-pdu").is_success
    assert client.post(ACTION + "/prepare", json={},
                       headers={"Origin": LOCAL, "Host": "127.0.0.1:8000"}).status_code == 403


def test_expiry_recheck_and_uncertain_delivery(kiosk, pdu):
    port = pdu.monitor.port
    def arm():
        return {"mode": "confirm", "token": kiosk.post(ACTION + "/prepare", json={}).json()["token"]}
    expired = arm()
    pdu.monitor.pending = (expired["token"], 0)
    assert kiosk.post(ACTION, json=expired).status_code == 409
    payload = arm()
    port.frame = STATUS.split("\n", 1)[1]
    assert kiosk.post(ACTION, json=payload).status_code == 409
    assert not port.writes
    port.frame = STATUS
    port.fail = True
    payload = arm()
    assert kiosk.post(ACTION, json=payload).status_code == 503
    assert kiosk.post(ACTION, json=payload).status_code == 409
    assert port.writes == 1 and port.closed


def test_history_retention_and_snapshots(kiosk, pdu, data_dir, tmp_path):
    history = pdu.monitor.history
    now = int(time.time())
    with history.database() as db:
        db.execute("INSERT INTO samples VALUES (?,0,0)", (now - 31 * 86400,))
    history.last = now - 60
    history.record({"ts": now - 30, "watts": 85, "kwh": 5.2})
    history.record({"ts": now - 29, "watts": 10, "kwh": 5.2})
    for window in ("15m", "1h", "24h", "7d", "30d"):
        points = kiosk.get(BASE + "/history?range=" + window).json()["points"]
        assert sum(row["samples"] for row in points) == 2
        assert max(row["high"] for row in points) == 85
    assert kiosk.get(BASE + "/history?range=forever").status_code == 422
    with history.database() as db:
        assert db.execute("SELECT COUNT(*) FROM samples").fetchone()[0] == 2
        backup = kiosk.get("/api/system/backup")
        with tarfile.open(fileobj=io.BytesIO(backup.content)) as archive:
            name = next(n for n in archive.getnames() if n.endswith("/databases/smart-pdu.sqlite3"))
            copy = tmp_path / "restored.db"
            copy.write_bytes(archive.extractfile(name).read())
        with closing(sqlite3.connect(copy)) as restored:
            assert restored.execute("SELECT COUNT(*) FROM samples").fetchone()[0] == 2
    assert kiosk.delete("/api/plugins/database-core").status_code == 409
    assert kiosk.delete(BASE).is_success
    assert install(kiosk, "smart-pdu").is_success
    assert kiosk.get(BASE + "/history").json()["points"]


def test_consumer_db_isolation_and_rollback(kiosk):
    provider = sys.modules["homelabos.plugins.database-core"]
    with provider.service_for("example") as connect:
        with connect() as db:
            assert not db.execute("SELECT name FROM sqlite_master WHERE name='samples'").fetchall()
            db.execute("CREATE TABLE counter (value INTEGER)")
        with pytest.raises(RuntimeError), connect() as db:
            db.execute("INSERT INTO counter VALUES(1)")
            raise RuntimeError("fail")
        with connect() as db:
            assert db.execute("SELECT count(*) FROM counter").fetchone()[0] == 0


@pytest.mark.skipif(sys.platform != "linux", reason="Linux USB serial transport")
def test_real_transport_with_virtual_serial_port(pdu):
    import pty
    import select

    master, slave = pty.openpty()
    port = pdu.SerialPort(os.ttyname(slave))
    received = []
    def emulate():
        if select.select([master], [], [], 3)[0]:
            received.append(os.read(master, 100))
            os.write(master, b"> status\r\nP:81W E:5kWh B:4V\r\n")
            os.write(master, STATUS.replace("\n", "\r\n").encode() + b"> ")
        if select.select([master], [], [], 3)[0]:
            received.append(os.read(master, 100))
    emulator = threading.Thread(target=emulate)
    emulator.start()
    try:
        assert port.status()["cycle_supported"]
        port.cycle()  # only the virtual PTY sees this command
        emulator.join(timeout=4)
        assert received == [b"status\n", b"cycle 20 confirm\n"]
    finally:
        port.close()
        os.close(slave)
        os.close(master)


def test_retired_tiles_migration_keeps_unrelated_items(data_dir, apps_dir, monkeypatch):
    for attr, value in (("apps_dir", apps_dir), ("data_dir", data_dir),
                        ("plugins_dir", data_dir / "plugins"), ("mock_hal", True)):
        monkeypatch.setattr(settings, attr, value)
    rows = [dict(instance_id=str(i), component_id=key, x=i, y=0, w=1, h=1, pane=0, config={})
            for i, key in enumerate(["demo_app_panel", "demo_widget_panel", "demo_lamp",
                                     "demo_pulse", "demo_widget", "cpu_fan", "missing"])]
    settings.layout_path.write_text(json.dumps(rows))
    settings.config_path.write_text(json.dumps({"taskbarActions": ["demo_lamp", "keep"]}))
    reset_runtime()
    with TestClient(create_app()) as client:
        assert client.get("/api/layout").json() == rows[-2:]
        assert client.get("/api/config").json()["taskbarActions"] == ["keep"]
    reset_runtime()
