"""Exercise the exact -c helper on a fresh private bus, never the desktop."""

import json
import os
import select
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
HELPER = HERE.parents[1] / "src/main/stationPortal.py"
PYTHON = ["/usr/bin/python3", "-IBu"]


class StationPortal(unittest.TestCase):
    def spawn(self, command, stderr=None, **env):
        child = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
            bufsize=0,
            env={"PATH": "/usr/bin", "TMPDIR": os.getenv("TMPDIR", ""), **env},
        )
        self.addCleanup(self.cleanup, child)
        return child

    def cleanup(self, child):
        with child:
            child.stdin.close()
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                child.kill()

    def line(self, process):
        self.assertTrue(select.select([process.stdout], [], [], 3)[0], "timeout")
        return process.stdout.readline().decode().strip()

    def start(self, *routes, mode="", expect_bind=True):
        self.portal = self.spawn(
            ["dbus-run-session", "--", *PYTHON, HERE / "portal_stub.py", "--test", mode]
        )
        address = self.line(self.portal)
        self.assertEqual(self.line(self.portal), "ready")
        self.assertTrue(HELPER.exists(), "missing station portal helper")
        self.helper = self.spawn(
            [*PYTHON, "-c", HELPER.read_text(), *routes],
            stderr=subprocess.PIPE,
            DBUS_SESSION_BUS_ADDRESS=address,
        )
        if expect_bind:
            self.assertEqual(self.line(self.portal), "bound " + " ".join(routes))

    def send(self, command):
        self.portal.stdin.write((command + "\n").encode())

    def message(self):
        return json.loads(self.line(self.helper))

    def test_hold(self):
        self.start("crew", "orders")
        self.assertEqual(self.message(), {"ready": {"crew": "F8", "orders": "F9"}})
        for route in ("crew", "orders"):
            for down in (True, False):
                self.send(route + (" down" if down else " up"))
                self.assertEqual(self.message(), {"route": route, "down": down})

    def test_session_and_route_scope(self):
        self.start("orders", mode="--extra")
        self.assertEqual(self.message(), {"ready": {"orders": "F9"}})
        for command in (
            "wrong close",
            "wrong change",
            "wrong orders down",
            "crew down",
            "orders up",
        ):
            self.send(command)
        self.assertEqual(self.message(), {"route": "orders", "down": False})

    def test_partial(self):
        self.start("crew", "orders", mode="--partial")
        self.assertEqual(self.message(), {"ready": {"crew": "Ctrl+Ä"}})
        self.send("orders down")
        self.send("crew up")
        self.assertEqual(self.message(), {"route": "crew", "down": False})

    def test_pre_ready(self):
        self.start("crew", mode="--early")
        self.assertEqual(self.message(), {"ready": {"crew": "F8"}})

    def failed(self):
        self.assertNotEqual(self.helper.wait(2), 0)
        self.assertEqual(self.helper.stdout.read(), b"")
        self.assertEqual(self.helper.stderr.read(), b"")

    def test_refused_or_unusable(self):
        for mode in ("--cancel", "--deny", "--empty", "--ambiguous"):
            with self.subTest(mode=mode):
                self.start("crew", "orders", mode=mode)
                self.failed()

    def test_invalid_routes(self):
        for routes in ((), ("crew", "crew"), ("bogus",)):
            with self.subTest(routes=routes):
                self.start(*routes, expect_bind=False)
                self.failed()

    def test_loss_while_held(self):
        for command in ("loss", "close", "change"):
            with self.subTest(command=command):
                self.start("crew")
                self.assertIn("ready", self.message())
                self.send("crew down")
                self.assertTrue(self.message()["down"])
                self.send(command)
                self.failed()

    def test_closed_during_dialog(self):
        self.start("crew", mode="--pending")
        self.send("close")
        self.failed()

    def test_eof_during_dialog(self):
        self.start("crew", mode="--pending")
        self.helper.stdin.close()
        self.assertEqual(self.helper.wait(2), 0)
        self.assertEqual(self.helper.stdout.read(), b"")


if __name__ == "__main__":
    unittest.main()
