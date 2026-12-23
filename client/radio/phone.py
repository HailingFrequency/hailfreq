"""Private, short-lived USB seat handoff. Only instantiated by --phone."""

import json
import os
import secrets
import signal
import subprocess as sp
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from usb import PORTS


class Pairing:
    def __init__(self, pilot):
        self.code = f"{secrets.randbelow(100_000_000):08d}"
        self.deadline = time.monotonic() + 300
        self.attempts = 5
        self.pilot = pilot
        self.lock = threading.Lock()

    def take(self, body):
        with self.lock:
            if (
                not self.pilot
                or self.attempts <= 0
                or time.monotonic() >= self.deadline
            ):
                return None
            self.attempts -= 1
            if not secrets.compare_digest(body, json.dumps(self.code).encode()):
                return None
            result, self.pilot = self.pilot, None
            return result


def phone_handler(static):
    class Handler(static):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def do_GET(self):
            if self.headers.get("Host") != "127.0.0.1:8787" or self.path not in (
                "/station",
                "/phone",
                "/station.css",
                "/station.js",
                "/worker.js",
            ):
                return self.send_error(404)
            if self.path == "/phone":
                self.path = "/station"
            super().do_GET()

        def do_POST(self):
            pairing = getattr(self.server, "pairing", None)
            if (
                not pairing
                or self.path != "/pair"
                or self.headers.get("Host") != "127.0.0.1:8787"
                or self.headers.get("Origin") != "http://127.0.0.1:8787"
                or self.headers.get("Content-Type") != "application/json"
                or self.headers.get("Content-Length") != "10"
                or "Transfer-Encoding" in self.headers
            ):
                return self.send_error(403)
            pilot = pairing.take(self.rfile.read(10))
            if not pilot:
                return self.send_error(403)
            data = json.dumps(pilot).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


@contextmanager
def bridge(http, pilot, gunner):
    processes = []
    try:
        for port in PORTS:
            path = Path(os.environ["HF_USB_DIR"]) / str(port)
            proc = sp.Popen(
                [
                    "socat",
                    "-S0",
                    f"UNIX-LISTEN:{path},fork,mode=0600",
                    f"TCP4:127.0.0.1:{port}",
                ],
                start_new_session=True,
            )
            processes.append(proc)
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError(f"Socket bridge failed: {port}")
                if path.is_socket():
                    break
                time.sleep(0.02)
            else:
                raise RuntimeError("Timed out waiting for USB bridge")
        http.pairing = Pairing(pilot)
        gunner.evaluate(
            """code=>{
            const row=document.createElement('section');
            row.innerHTML='<p>Pixel pilot · http://127.0.0.1:8787/phone</p><strong id="phoneCode"></strong> · Single use · 5 minutes';
            row.querySelector('strong').textContent=code;
            document.querySelector('header').after(row);
        }""",
            http.pairing.code,
        )
        yield
    finally:
        http.pairing = None
        for proc in processes:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            proc.wait(timeout=3)
