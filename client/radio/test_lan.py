"""Safety boundary for the opt-in Wi-Fi exercise."""

import tempfile
import unittest
from pathlib import Path

from radio import lan


class NetworkTest(unittest.TestCase):
    def test_explicit_private_interface_only(self):
        for bad in [
            "0.0.0.0/24",
            "127.0.0.1/8",
            "8.8.8.8/24",
            "169.254.1.1/16",
            "192.168.1.0/24",
            "192.168.1.255/24",
            "10.1.1.1/0",
            "::1/128",
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                lan.private(bad)
        self.assertEqual(str(lan.private("192.168.3.1/24").network), "192.168.3.0/24")

    def test_no_implicit_key_creation_or_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            base = Path(d) / "link"
            with self.assertRaises(FileNotFoundError):
                lan.server_tls(base)
            cert = lan.prepare(base, "192.168.3.1")
            before = cert.read_bytes()
            self.assertNotIn(b"PRIVATE KEY", before)
            self.assertEqual(base.stat().st_mode & 0o077, 0)
            self.assertEqual((base / "key.pem").stat().st_mode & 0o077, 0)
            self.assertIsNotNone(lan.server_tls(base))
            lan.prepare(base, "192.168.3.1")
            self.assertEqual(before, cert.read_bytes())


class AllowListTest(unittest.TestCase):
    def test_routes_and_peer(self):
        ip = "192.168.3.2"
        gate = lan.Gate(lan.private("192.168.3.1/24"))
        check = gate.allowed
        for bad in ["192.168.4.2", "198.51.100.4", "127.0.0.1"]:
            self.assertFalse(check(bad, "GET", "/phone", None))
        self.assertTrue(check(ip, "GET", "/phone", None))
        self.assertFalse(check(ip, "POST", "/pair", "https://other.invalid"))
        self.assertFalse(check(ip, "GET", "/rtc/v1", lan.ORIGIN))
        self.assertTrue(check(ip, "POST", "/pair", lan.ORIGIN))
        gate.peer = ip
        self.assertTrue(check(ip, "GET", "/rtc/v1", lan.ORIGIN))
        self.assertFalse(check(ip, "GET", "/rtc/v1", None))
        self.assertFalse(check("192.168.3.3", "GET", "/rtc/v1", lan.ORIGIN))
        for path in [
            "/",
            "/desk.js",
            "/station",
            "/twirp/livekit.RoomService/ListRooms",
            "/rtc/../twirp",
            "//other.example/rtc",
        ]:
            self.assertFalse(check(ip, "GET", path, lan.ORIGIN))


class ClaimTest(unittest.TestCase):
    def test_expiry_exhaustion_and_replay(self):
        import json
        import sys
        from unittest.mock import patch

        with patch.object(sys, "path", [str(Path(__file__).parent), *sys.path]):
            from phone import Pairing
        seat = {"identity": "pilot"}
        for cause in ("expired", "exhausted", "replayed"):
            with self.subTest(cause=cause):
                claim = Pairing(seat)
                actual = json.dumps(claim.code).encode()
                if cause == "expired":
                    claim.deadline = 0
                elif cause == "exhausted":
                    for _ in range(5):
                        self.assertIsNone(claim.take(b'"nope----"'))
                else:
                    self.assertIs(claim.take(actual), seat)
                self.assertIsNone(claim.take(actual))
