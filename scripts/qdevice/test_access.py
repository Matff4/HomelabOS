"""Run with python3 -m unittest discover -s scripts/qdevice on Linux."""
import os
from pathlib import Path
import tempfile
import unittest

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from access import Reject, approved_nodes, handle, parse_key


def public_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048).public_key().public_bytes(
        serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH).decode()


class TestAccess(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "authorized_keys2"
        self.original = self.path.with_name("authorized_keys")
        self.original.write_bytes(b"existing PC key")
        self.keys = [public_key(), public_key()]
        self.nodes = approved_nodes({f"node-{i}": dict(ip=f"192.0.2.{i+1}", fingerprint=parse_key(k)[1])
                                     for i, k in enumerate(self.keys)})
        self.now = 1800000000

    def request(self, action, i=0, **extra):
        node = self.nodes[i]
        req = dict(action=action, node=node["name"], ip=node["ip"],
                   key=self.keys[i] + " root@node", confirm=node["fingerprint"])
        return handle({**req, **extra}, self.nodes, self.path, self.now)

    def test_expiry_and_revoke(self):
        self.assertEqual(self.request("preview")["preview"], self.nodes[0])
        self.assertFalse(self.path.exists())
        active = self.request("grant")["active"]
        self.assertEqual(active["expires"], self.now + 1800)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertIn('restrict,from="192.0.2.1",expiry-time="', self.path.read_text())
        self.assertNotIn("root@", self.path.read_text())
        with self.assertRaises(Reject):
            self.request("grant", 1)
        self.now += 1800
        self.assertIsNone(self.request("status")["active"])
        self.assertFalse(self.path.exists())
        second = self.request("grant", 1)["active"]
        self.assertEqual(second["ip"], "192.0.2.2")
        with self.assertRaises(Reject):
            self.request("revoke", id=active["id"])
        self.assertIsNone(self.request("revoke", id=second["id"])["active"])
        self.assertFalse(self.path.exists())
        self.assertEqual(self.original.read_bytes(), b"existing PC key")

    def test_unapproved_or_malformed(self):
        for bad in (dict(node="other"), dict(key=self.keys[1]), dict(ip="192.0.2.2"),
                    dict(confirm=""), dict(key=self.keys[0]+"\n"+self.keys[1]),
                    dict(key="ssh-rsa AAAA"), dict(key="-----BEGIN OPENSSH PRIVATE KEY-----"),
                    dict(key="restrict "+self.keys[0])):
            with self.assertRaises(Reject):
                self.request("grant", **bad)
            self.assertFalse(self.path.exists())

    def test_foreign_file(self):
        self.path.symlink_to(self.original)
        with self.assertRaises(Reject):
            self.request("grant")
        self.path.unlink()
        self.path.write_bytes(b"unrelated\n")
        os.chmod(self.path, 0o600)
        with self.assertRaises(Reject):
            self.request("grant")
        self.assertEqual(self.path.read_bytes(), b"unrelated\n")
        self.assertEqual(self.original.read_bytes(), b"existing PC key")
