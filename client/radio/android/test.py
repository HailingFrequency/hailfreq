"""Linux/JDK local smoke test. No SDK, phone, DNS or external server needed."""

import ipaddress
import json
import os
import select
import socket
import ssl
import subprocess as sp
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parent / "build/android"
LOCAL = ("127.0.0.1", 18787)


def local_ip():
    interfaces = json.loads(
        sp.check_output(["ip", "-j", "-4", "addr", "show", "scope", "global"])
    )
    return next(
        addr["local"]
        for dev in interfaces
        for addr in dev["addr_info"]
        if any(
            ipaddress.ip_address(addr["local"]) in ipaddress.ip_network(net)
            for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
        )
    )


def cert(folder, name, ip):
    pem = folder / (name + ".pem")
    sp.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=local-test",
            "-addext",
            "subjectAltName=IP:" + ip,
            "-out",
            pem,
            "-keyout",
            pem.with_suffix(".key"),
        ],
        check=True,
        stderr=sp.PIPE,
    )
    return pem


class Verifier(unittest.TestCase):
    def test_refuses_optimized_python_before_inputs(self):
        result = sp.run(
            [sys.executable, "-O", ROOT / "verify.py"],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(
            result.stderr.strip(),
            "Verification requires assertions: remove -O and unset PYTHONOPTIMIZE",
        )
        self.assertNotIn("PASS", result.stdout)


class Transport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        OUT.mkdir(parents=True, exist_ok=True)
        cls.temp = tempfile.TemporaryDirectory(dir=OUT)
        cls.addClassCleanup(cls.temp.cleanup)
        cls.folder = Path(cls.temp.name)
        cls.ip = local_ip()
        cls.pin = cert(cls.folder, "gateway", cls.ip)
        cls.classes = Path(os.environ.get("LINK_CLASSES", cls.folder))
        if cls.classes == cls.folder:
            sp.run(
                ["javac", "--release", "11", "-d", cls.folder, ROOT / "Link.java"],
                check=True,
            )

    def start(self, pin=None, ip=None):
        p = sp.Popen(
            ["java", "-cp", self.classes, "radio.Link", ip or self.ip, pin or self.pin],
            stdout=sp.PIPE,
            stderr=sp.PIPE,
            text=True,
        )
        self.addCleanup(self.stop, p)
        assert p.stdout is not None
        self.assertTrue(select.select([p.stdout], [], [], 10)[0], "startup timed out")
        return p, p.stdout.readline().strip()

    @staticmethod
    def stop(p):
        if p.poll() is None:
            p.terminate()
        if p.stdout and not p.stdout.closed:
            p.communicate(timeout=5)

    def gateway(self, pem, *, maximum=ssl.TLSVersion.MAXIMUM_SUPPORTED):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.maximum_version = maximum
        ctx.load_cert_chain(pem, pem.with_suffix(".key"))
        sock = socket.socket()
        self.addCleanup(sock.close)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((self.ip, 9443))
        sock.listen()
        sock.settimeout(0.2)
        done = threading.Event()

        def echo(raw):
            try:
                with ctx.wrap_socket(raw, server_side=True) as client:
                    while data := client.recv(8192):
                        client.sendall(data)
            except OSError:
                pass

        def serve():
            with sock:
                while not done.is_set():
                    try:
                        raw, peer = sock.accept()
                    except TimeoutError:
                        continue
                    if peer[0] != self.ip:
                        raw.close()
                        continue
                    raw.settimeout(5)
                    threading.Thread(target=echo, args=(raw,), daemon=True).start()

        worker = threading.Thread(target=serve)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(done.set)
        return ctx

    def test_raw_duplex(self):
        self.gateway(self.pin)
        process, status = self.start()
        self.assertEqual(status, "READY")
        with (
            socket.create_connection(LOCAL, 3) as a,
            socket.create_connection(LOCAL, 3) as b,
        ):
            data = bytes(range(256)) * 257
            a.sendall(data)
            b.sendall(data[::-1])
            with b.makefile("rb") as rb, a.makefile("rb") as ra:
                self.assertEqual(rb.read(len(data)), data[::-1])
                self.assertEqual(ra.read(len(data)), data)
            self.stop(process)
            self.assertFalse(a.recv(1))
        with self.assertRaises(ConnectionRefusedError):
            socket.create_connection(LOCAL, 1)

    def refused(self, pin=None, ip=None):
        p, status = self.start(pin, ip)
        self.assertEqual(status, "")
        _, error = p.communicate(timeout=3)
        self.assertNotEqual(p.returncode, 0)
        return error

    def test_wifi_returns_during_startup(self):
        self.gateway(self.pin)
        sp.run(
            [
                "javac",
                "--release",
                "11",
                "-cp",
                self.classes,
                "-d",
                self.folder,
                ROOT / "StartupTest.java",
            ],
            check=True,
        )
        p = sp.Popen(
            [
                "java",
                "-cp",
                f"{self.folder}:{self.classes}",
                "radio.StartupTest",
                self.ip,
                self.pin,
            ],
            stdout=sp.PIPE,
            stderr=sp.PIPE,
            text=True,
        )
        self.addCleanup(self.stop, p)
        assert p.stdout is not None
        self.assertTrue(select.select([p.stdout], [], [], 8)[0])
        self.assertEqual(p.stdout.readline().strip(), "READY")
        with socket.create_connection(LOCAL, 3) as client:
            client.sendall(b"hello")
            with client.makefile("rb") as source:
                self.assertEqual(source.read(5), b"hello")

    def test_refuses_pre_tls13_even_with_correct_pin(self):
        self.gateway(self.pin, maximum=ssl.TLSVersion.TLSv1_2)
        self.assertIn("SSL", self.refused())

    def test_wrong_certificate(self):
        self.gateway(cert(self.folder, "other", self.ip))
        self.assertIn("SSL", self.refused())

    def test_recheck_after_probe(self):
        ctx = self.gateway(self.pin)
        _, status = self.start()
        self.assertEqual(status, "READY")
        other = cert(self.folder, "replaced", self.ip)
        ctx.load_cert_chain(other, other.with_suffix(".key"))
        with socket.create_connection(LOCAL, 3) as client:
            client.sendall(b"no echo")
            try:
                self.assertFalse(client.recv(1))
            except ConnectionResetError:
                pass

    def test_wrong_san_rejected_before_dial(self):
        wrong = cert(self.folder, "wrong-san", "192.0.2.1")
        self.assertIn("IP SAN", self.refused(wrong))

    def test_invalid_targets(self):
        for target in [
            "localhost",
            "127.0.0.1",
            "192.0.2.1",
            "::1",
            "10.0.0.01",
            "10.0.0.999",
        ]:
            with self.subTest(target=target):
                self.assertIn("IPv4", self.refused(ip=target))

    def test_occupied_listener(self):
        with socket.create_server(LOCAL):
            self.assertIn("BindException", self.refused())


if __name__ == "__main__":
    unittest.main(verbosity=2)
