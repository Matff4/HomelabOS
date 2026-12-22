from pathlib import Path

from fastapi.testclient import TestClient


def test_web_only_plugin_lifecycle(client):
    url = (Path(__file__).parents[1] / "marketplace/releases/vpro-kvm-0.1.0.tar.gz").as_uri()
    before = [client.get(path).json() for path in ("/api/components", "/api/layout")]
    root = "/api/plugins/vpro-kvm"
    path = root + "/generation"
    assert client.get(path).status_code == 404
    assert client.post("/api/plugins/install", json={"url": url}).is_success
    assert [client.get(p).json() for p in ("/api/components", "/api/layout")] == before
    assert client.get(path).status_code == 403
    local = TestClient(client.app, client=("127.0.0.1", 40125))
    marker = local.get(path)
    assert marker.is_success and len(bytes.fromhex(marker.text)) == 16
    assert local.get(path).text == marker.text
    assert local.get(root+"/status").json()["entry"] == "/plugins/vPro-KVM/"
    assert client.delete(root).is_success
    assert local.get(path).status_code == 404
    assert client.post("/api/plugins/install", json={"url": url}).is_success
    assert local.get(path).text != marker.text
    local.close()
