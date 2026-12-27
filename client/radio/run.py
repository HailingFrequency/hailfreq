"""Linux developer launcher. No external routes, no auth service, no participant secrets on disk."""

import argparse
import datetime
import json
import os
import secrets
import socket
import subprocess as sp
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from livekit import api
from playwright.sync_api import sync_playwright

ASSETS = {
    "/": ("radio/index.html", "text/html"),
    "/station": ("radio/station.html", "text/html"),
    "/station.js": ("radio/build/station.js", "text/javascript"),
    "/station.css": ("radio/build/station.css", "text/css"),
    "/radio.css": ("radio/build/radio.css", "text/css"),
    "/desk.js": ("radio/build/desk.js", "text/javascript"),
    "/worker.js": (
        "node_modules/livekit-client/dist/livekit-client.e2ee.worker.mjs",
        "text/javascript",
    ),
}


class Static(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        if self.path not in ASSETS:
            self.send_error(404)
            return
        path, content = ASSETS[self.path]
        data = Path(path).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src data:; script-src 'self'; connect-src 'self' ws://127.0.0.1:7880; worker-src 'self'; img-src data:; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(data)


def issue(secret):
    plans = json.loads(Path("radio/build/routes.json").read_text())
    for member, plan in plans.items():
        for route in plan["routes"]:
            grants = api.VideoGrants(
                room_join=True,
                room=route["net"],
                can_publish=route["publish"],
                can_subscribe=bool(route["receiveFrom"]),
                can_publish_data=False,
                can_publish_sources=["microphone"] if route["publish"] else [],
            )
            route["token"] = (
                api.AccessToken("localhf", secret)
                .with_identity(member)
                .with_ttl(datetime.timedelta(minutes=45))
                .with_grants(grants)
                .to_jwt()
            )
    return plans


def launch(
    test, smoke, output=None, *, stations=False, station_audio=False, phone=False
):
    if sp.check_output(["ip", "route", "show", "default"]) or {
        name for _, name in socket.if_nameindex()
    } != {"lo", "hf0"}:
        raise RuntimeError("Run via radio/run.sh in an isolated namespace")
    binary = "radio/build/livekit-server"
    if (
        not sp.check_output([binary, "--version"], text=True)
        .strip()
        .endswith(" 1.14.1")
    ):
        raise RuntimeError("Unexpected server version")
    secret = secrets.token_hex(32)
    rtc = (
        "node_ip: 127.0.0.1\n  enable_loopback_candidate: true\n  force_tcp: true"
        if phone
        else "node_ip: 10.55.0.1\n  udp_port: 7882"
    )
    if phone and os.environ.get("HF_LAN_IP"):
        rtc = "node_ip: " + os.environ["HF_LAN_IP"] + "\n  force_tcp: true"
    config = f"""port: 7880
bind_addresses: [127.0.0.1]
rtc:
  {rtc}
  use_external_ip: false
  tcp_port: 7881
keys:
  localhf: {secret}
logging:
  level: error
"""
    handler = Static
    if phone:
        from phone import phone_handler

        handler = phone_handler(Static)
    http = ThreadingHTTPServer(("127.0.0.1", 8787 if phone else 0), handler)
    threading.Thread(target=http.serve_forever, daemon=True).start()
    server = sp.Popen(
        [binary], env={"LIVEKIT_CONFIG": config, "PATH": os.environ["PATH"]}
    )
    try:
        for _ in range(60):
            try:
                with socket.create_connection(("127.0.0.1", 7880), 0.2):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("LiveKit startup failed")
        with sync_playwright() as pw:
            cache = Path.home() / ".cache/ms-playwright"
            pattern = (
                "chromium_headless_shell-*/chrome-*/chrome-headless-shell"
                if test
                else "chromium-*/chrome-*/chrome"
            )
            chrome = next(iter(sorted(cache.glob(pattern), reverse=True)), None)
            flags = ["--disable-background-timer-throttling"]
            if test or smoke:
                flags.extend(
                    [
                        "--mute-audio",
                        "--use-fake-device-for-media-stream",
                        "--use-fake-ui-for-media-stream",
                    ]
                )
            if not test and os.environ.get("WAYLAND_DISPLAY"):
                flags.append("--ozone-platform=wayland")
            if stations or phone:
                from stations import run_stations

                flags.extend(
                    ["--window-size=640,760", "--disable-renderer-backgrounding"]
                )
                if station_audio:
                    # Real output into private sinks, but never open a physical microphone.
                    flags.extend(
                        [
                            "--use-fake-device-for-media-stream",
                            "--use-fake-ui-for-media-stream",
                        ]
                    )
                return run_stations(
                    pw,
                    chrome,
                    flags,
                    "http://127.0.0.1:" + str(http.server_address[1]),
                    issue(secret),
                    secret,
                    headless=test,
                    testing=test or smoke or station_audio,
                    audio=station_audio,
                    phone=http if phone else None,
                )
            browser = pw.chromium.launch(
                headless=test,
                executable_path=chrome,
                args=flags,
                env={**os.environ, "PULSE_SINK": output} if output else None,
            )
            page = browser.new_page(
                viewport={"width": 1200, "height": 815},
                permissions=["microphone"] if test or smoke else None,
            )
            try:
                page.add_init_script("window.radioPlans = " + json.dumps(issue(secret)))
                page.goto("http://127.0.0.1:" + str(http.server_address[1]))
                if output:
                    from soundcheck import verify_output

                    verify_output(page, output)
                elif test or smoke:
                    from check import verify

                    if not __debug__:
                        raise RuntimeError("Assertions required")
                    try:
                        verify(page, secret)
                    except Exception:
                        print(
                            "Radio status:",
                            page.locator("#status").inner_text(timeout=1500),
                        )
                        print("Stations:", page.evaluate("window.radioSnapshot?.()"))
                        page.screenshot(path="radio/build/error.png")
                        raise
                else:
                    print(
                        "Ship radio running. Close the radio window to shut down the local relay.",
                        flush=True,
                    )
                    page.wait_for_event("close", timeout=0)
            finally:
                browser.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except sp.TimeoutExpired:
            server.kill()
            server.wait()
        http.shutdown()
        http.server_close()


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument(
        "--phone",
        action="store_true",
        help="USB Pixel pilot + desktop gunner and captain; --test uses an isolated browser instead",
    )
    args.add_argument(
        "--stations", action="store_true", help="one local browser process per seat"
    )
    mode = args.add_mutually_exclusive_group()
    mode.add_argument("--test", action="store_true")
    mode.add_argument("--smoke", action="store_true")
    mode.add_argument("--audio-test", action="store_true")
    args.add_argument(
        "--lan",
        action="store_true",
        help="Wi-Fi pilot: --lan PRIVATE_IP [--prepare] or --lan --test",
    )
    opts = args.parse_args()
    if opts.lan and (not os.environ.get("HF_LAN_IP") or opts.phone):
        args.error("Run via ./ship-radio --lan PRIVATE_IP")
    if opts.phone or opts.lan:
        if (
            opts.stations
            or opts.smoke
            or opts.audio_test
            or not os.environ.get("HF_USB_DIR")
        ):
            args.error("Use ./ship-radio --phone [--test]")
        launch(opts.test, False, phone=True)
    elif opts.stations:
        launch(opts.test, opts.smoke, stations=True, station_audio=opts.audio_test)
    elif opts.audio_test:
        from soundcheck import virtual_output

        if not __debug__:
            raise RuntimeError("Assertions required")
        with virtual_output() as sink:
            launch(False, False, sink)
    else:
        launch(opts.test, opts.smoke)
