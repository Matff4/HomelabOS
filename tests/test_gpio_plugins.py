"""Exercise the same archives and HTTP routes as the kiosk, using mock GPIO."""

import io
import json
import sys
import tarfile
from unittest.mock import patch

import pytest

from core.hal import get_hal
from core.hal.pwm import HardwarePWM
from core.services.marketplace import offline_catalog

URLS = {p.id: str(p.tarball_url) for p in offline_catalog().plugins}


def install(client, key):
    return client.post("/api/plugins/install", json={"url": URLS[key]})


def package(tmp_path, name, backend, dependencies=None):
    path = tmp_path / (name + ".tgz")
    manifest = dict(id=name, name=name, version="1.0.0", components=[],
                    backend="main.py", dependencies=dependencies)
    with tarfile.open(path, "w:gz") as archive:
        for filename, code in [("manifest.json", json.dumps(manifest)), ("main.py", backend)]:
            data = code.encode()
            info = tarfile.TarInfo(filename)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return {"url": path.as_uri()}


def test_offline_store_and_dependency_lifetime(client):
    with patch("core.services.marketplace.urlopen", side_effect=OSError("offline")):
        items = client.get("/api/marketplace/catalog").json()["plugins"]
    assert {item["id"] for item in items} >= {"uptime", "gpio-core", "cpu-fan"}
    assert install(client, "cpu-fan").status_code == 409
    assert install(client, "gpio-core").is_success
    assert client.get("/api/components").json() == []
    assert install(client, "cpu-fan").is_success
    assert client.get("/api/plugins/cpu-fan/health").json()["status"] == "ok"
    assert client.get("/api/components").json()[0]["id"] == "cpu_fan"
    assert client.delete("/api/plugins/gpio-core").status_code == 409
    first = sys.modules["homelabos.plugins.cpu-fan"].fan
    assert client.post("/api/plugins/gpio-core/update", json={"url": URLS["gpio-core"]}).is_success
    assert not first.worker.is_alive()
    assert len(client.get("/api/plugins/gpio-core/pins").json()["pins"]) == 2
    assert client.delete("/api/plugins/cpu-fan").is_success
    assert client.get("/api/plugins/gpio-core/pins").json()["pins"] == []
    assert client.delete("/api/plugins/gpio-core").is_success


def test_concurrent_consumers_and_partial_failure(client, tmp_path):
    assert install(client, "gpio-core").is_success
    assert install(client, "cpu-fan").is_success
    backend = """from fastapi import APIRouter
router = APIRouter()
def setup(services):
    gpio = services['gpio-core']
    gpio.output(17).value = True
"""
    conflict = package(tmp_path, "conflict", backend + "    gpio.output(18)\n", ["gpio-core"])
    assert client.post("/api/plugins/install", json=conflict).status_code == 409
    hal = get_hal(mock=True)
    assert set(hal.pins) == {18, 15}
    led = package(tmp_path, "test-led", backend, ["gpio-core"])
    assert client.post("/api/plugins/install", json=led).is_success
    assert hal.pins[17]["obj"].value is True
    assert hal.pins[17]["owner"] == "test-led"
    assert hal.pins[18]["owner"] == "cpu-fan"
    hal.release_pin(18, "test-led")
    assert client.delete("/api/plugins/test-led").is_success
    assert set(hal.pins) == {18, 15}


def test_tach_and_safety_overrides(client, monkeypatch):
    assert install(client, "gpio-core").is_success
    assert install(client, "cpu-fan").is_success
    module = sys.modules["homelabos.plugins.cpu-fan"]
    fan = module.fan
    fan.close()  # drive time deterministically
    hal = get_hal(mock=True)
    for _ in range(80):
        hal.pins[15]["obj"].callback()
    fan.sample(fan.last + 2)
    assert client.get("/api/plugins/cpu-fan/status").json()["rpm"] == 1200
    assert hal.pins[18]["obj"].value == 0.5
    control = "/api/plugins/cpu-fan/control"
    for duty in (0, 101, True, 26.4):
        assert client.post(control, json={"duty": duty}).status_code == 422
    assert client.post(control, json={"duty": 35}).is_success
    fan.sample(fan.last + 2)
    assert fan.duty == 35
    monkeypatch.setattr(module, "temperature", lambda: 76)
    fan.sample(fan.last + 2)
    assert fan.duty == 100
    monkeypatch.setattr(module.settings, "mock_hal", False)
    monkeypatch.setattr(module, "temperature", lambda: 50)
    fan.sample(fan.last + 2)
    assert fan.duty == 100 and fan.fault == "No tach pulses"
    assert client.get("/api/plugins/cpu-fan/health").json()["status"] == "degraded"
    with patch.object(module, "temperature", side_effect=OSError()):
        fan.sample(fan.last + 2)
    assert fan.duty == 100 and fan.fault == "Temperature unavailable"
    assert client.post(control, json={"duty": None}).json()["manual"] is None


def test_failed_update_restores_files_registry_and_backend(client, tmp_path, data_dir):
    assert install(client, "gpio-core").is_success
    assert install(client, "cpu-fan").is_success
    before = (data_dir / "registry.json").read_bytes()
    for key in ["wrong-id", "gpio-core"]:
        bad = package(tmp_path, key, "raise ValueError('bad release')")
        assert client.post("/api/plugins/gpio-core/update", json=bad).status_code == 409
        assert client.get("/api/plugins/cpu-fan/status").is_success
        assert len(client.get("/api/plugins/gpio-core/pins").json()["pins"]) == 2
        assert (data_dir / "registry.json").read_bytes() == before
        assert not (data_dir / "plugins" / "wrong-id").exists()


def test_pwm_sysfs_values_and_full_duty_on_close(tmp_path):
    for field, value in dict(enable="0", polarity="normal", period="0", duty_cycle="0").items():
        (tmp_path / field).write_text(value)
    pwm = HardwarePWM(tmp_path, 25000, 100)
    assert (tmp_path / "period").read_text() == "40000"
    assert (tmp_path / "enable").read_text() == "1"
    pwm.value = 0.4
    assert (tmp_path / "duty_cycle").read_text() == "16000"
    with pytest.raises(ValueError):
        pwm.value = 1.1
    pwm.close()
    assert pwm.value == 1


def test_boot_dependency_order_and_shutdown(data_dir, apps_dir, monkeypatch):
    from fastapi.testclient import TestClient
    from core.app import create_app, reset_runtime
    from core.settings import settings

    monkeypatch.setattr(settings, "data_dir", data_dir)
    monkeypatch.setattr(settings, "apps_dir", apps_dir)
    monkeypatch.setattr(settings, "plugins_dir", data_dir / "plugins")
    monkeypatch.setattr(settings, "mock_hal", True)
    reset_runtime()
    try:
        with TestClient(create_app(), base_url=f"http://127.0.0.1:{settings.port}",
                        client=("127.0.0.1", 41560)) as client:
            assert install(client, "gpio-core").is_success
            assert install(client, "cpu-fan").is_success
            first = sys.modules["homelabos.plugins.cpu-fan"].fan
        assert not first.worker.is_alive()
        assert not get_hal(mock=True).allocations()
        # cpu-fan sorts before gpio-core on disk.
        with TestClient(create_app(), base_url=f"http://127.0.0.1:{settings.port}",
                        client=("127.0.0.1", 41560)) as client:
            assert client.get("/api/plugins/cpu-fan/status").is_success
            assert len(get_hal(mock=True).allocations()) == 2
        assert not get_hal(mock=True).allocations()
    finally:
        reset_runtime()


def test_broken_graph_is_isolated(client, apps_dir):
    from core.plugins.loader import get_plugin_manager
    from core.settings import settings

    for key, dep in [("one", "two"), ("two", "one"), ("three", "absent")]:
        directory = apps_dir / key
        directory.mkdir()
        (directory / "manifest.json").write_text(json.dumps(dict(
            id=key, name=key, version="1.0.0", components=[], backend="main.py",
            dependencies=[dep])))
    manager = get_plugin_manager(apps_dir, settings.plugins_dir)
    manager.discover()
    manager.warm_backend_cache()
    assert all(not plugin.enabled for plugin in manager.plugins.values())
    assert install(client, "gpio-core").is_success
    assert client.get("/api/plugins/gpio-core/pins").is_success
