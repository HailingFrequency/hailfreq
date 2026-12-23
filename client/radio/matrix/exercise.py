import contextlib
import functools
import http.server
import json
import os
import secrets
import socket
import subprocess as sp
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request as req
from pathlib import Path

from harness import homeserver
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
root = here.parents[2]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextlib.contextmanager
def service(cmd, port, **env):
    process = sp.Popen(
        cmd,
        env={"PATH": os.environ["PATH"], **env},
        stdout=sp.DEVNULL,
        stderr=sp.DEVNULL,
    )
    try:
        for i in range(80):
            try:
                socket.create_connection(("127.0.0.1", port), 0.1).close()
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("local service unavailable")
        yield
    finally:
        process.terminate()
        try:
            process.wait(timeout=3)
        except sp.TimeoutExpired:
            process.kill()
            process.wait()


def run(url):
    def call(path, data=None, account=None, method=None):
        headers = {"Content-Type": "application/json"}
        if account:
            headers["Authorization"] = "Bearer " + account["access_token"]
        request = req.Request(
            url + "/_matrix/client/v3/" + path,
            headers=headers,
            data=json.dumps(data).encode() if data is not None else None,
            method=method,
        )
        try:
            with req.urlopen(request, timeout=10) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as exc:
            print(
                "Matrix error",
                path.split("/")[0],
                exc.code,
                json.load(exc).get("errcode"),
            )
            raise RuntimeError("Matrix request failed") from None

    users = [
        call(
            "register",
            {
                "username": name,
                "password": secrets.token_urlsafe(24),
                "auth": {"type": "m.login.dummy"},
            },
        )
        for name in ("captain", "pilot", "gunner")
    ]
    ids = [u["user_id"] for u in users]

    def space(name, events):
        room = call(
            "createRoom",
            {
                "preset": "private_chat",
                "creation_content": {"type": "m.space"},
                "name": name,
                "initial_state": events,
                "invite": ids[1:],
            },
            users[0],
        )["room_id"]
        for user in users[1:]:
            call("join/" + room, {}, user)
        return room

    org = space("Test Org", [])
    op = space(
        "Flight",
        [
            {
                "type": "org.hailfreq.operation",
                "state_key": "",
                "content": {
                    "name": "Flight",
                    "commanderId": ids[0],
                    "state": "planning",
                },
            }
        ],
    )
    print(
        "Matrix: three registered accounts joined organization and operation",
        flush=True,
    )
    with sync_playwright() as pw:
        executable = max(
            (Path.home() / ".cache/ms-playwright").glob(
                "chromium_headless_shell-*/chrome-*/chrome-headless-shell"
            )
        )
        b = pw.chromium.launch(
            executable_path=str(executable),
            args=[
                "--disable-background-timer-throttling",
                "--use-fake-ui-for-media-stream",
                "--mute-audio",
                "--use-fake-device-for-media-stream",
            ],
        )
        pages = []
        for user in users:
            page = b.new_page()
            pages.append(page)
            page.set_default_timeout(10000)
            page.on("pageerror", lambda err: print("browser error", type(err).__name__))
            page.route(
                "**/lk-auth/station",
                lambda r: r.continue_(url="http://127.0.0.1:8088/station"),
            )
            page.on(
                "response",
                lambda response: (
                    print("station status:", response.status)
                    if response.url.endswith("/station") and response.status != 200
                    else None
                ),
            )
            page.goto(app)
            page.wait_for_function("!!window.boot")
            page.evaluate(
                "o=>boot(o)",
                {
                    "homeserverUrl": url,
                    "accessToken": user["access_token"],
                    "userId": user["user_id"],
                    "deviceId": user["device_id"],
                },
            )
            page.wait_for_function("id=>ready(id,3)", arg=op)
        cap, pilot, gunner = pages

        def circuit(p, name, who):
            room = p.evaluate(
                "([name,invite])=>circuit(name,invite)", [name, [ids[i] for i in who]]
            )
            for i in who:
                call("join/" + room, {}, users[i])
            for page in [p] + [pages[i] for i in who]:
                page.wait_for_function(
                    "([id,n])=>ready(id,n)", arg=[room, len(who) + 1]
                )
            return room

        flag = circuit(cap, "Flag", [])
        crew = circuit(pilot, "Crew", [2])
        orders = circuit(cap, "Orders", [1])
        print("Matrix: dedicated private circuits created by station setup", flush=True)

        print(
            "room ID format with domain:",
            ":" in org,
            "version:",
            call("rooms/" + org + "/state/m.room.create", account=users[0]).get(
                "room_version"
            ),
        )

        def click(page, text):
            page.get_by_role("button", name=text, exact=True).click()

        def status(page, text):
            page.locator("[role=status]").first.filter(has_text=text).wait_for()

        for page in pages:
            page.evaluate("id=>start(id)", op)
        cap.get_by_text("Assign crew", exact=True).click()
        cap.get_by_label("Organization", exact=True).select_option(org)
        for i, user in enumerate(ids):
            cap.get_by_label("Ship for " + user).fill("Flag" if i == 0 else "Escort")
            field = cap.get_by_label("Circuit for " + user)
            field.fill(flag if i == 0 else crew)
            if i == 1:
                field.locator("..").get_by_role("checkbox").check()
        cap.get_by_placeholder("Orders room ID (optional)").fill(orders)
        click(cap, "Activate roster")
        cap.get_by_text("Roster activated.", exact=False).wait_for()
        state = call("rooms/" + op + "/state/org.hailfreq.roster", account=users[0])
        assert len(state["entries"]) == 3
        for i, uid in enumerate(ids):
            entry = next(row for row in state["entries"] if row["userId"] == uid)
            assert entry["circuitId"] == (flag if i == 0 else crew)
            assert entry["shipId"] == ("Flag" if i == 0 else "Escort")
            assert entry["orders"] == (i == 1)
        for page in pages:
            page.wait_for_function("id=>activated(id)", arg=op)
            click(page, "Check assignment")
            status(page, "Assignment verified")
        print(
            "Auth: real homeserver roster accepted for all three stations", flush=True
        )
        for page, label in [(cap, "crew"), (pilot, "crew"), (cap, "orders")]:
            click(page, "Issue new " + label + " key")
            status(page, "Key sent")
        for page in pages:
            page.wait_for_function(
                "async id=>(await encrypted(id)).every(Boolean)",
                arg=op,
                polling=1200,
                timeout=20000,
            )
        print(
            "Distribution: all three Matrix clients decrypted their scoped keys",
            flush=True,
        )
        for page in pages:
            click(page, "Join muted")
            status(page, "Connected · encrypted")
            assert not page.evaluate("live()")
        click(pilot, "Listen to orders")
        pilot.get_by_text("Stop listening to orders").wait_for()
        assert not gunner.get_by_text("Listen to orders").count()
        for page in (cap, gunner):
            click(page, "Use microphone")
            click(page, "Unmute")

        def down(p, label):
            p.get_by_text("Hold to talk · " + label).hover()
            p.mouse.down()
            p.wait_for_function("live()")

        down(cap, "crew")
        cap.mouse.up()
        cap.wait_for_function("!live()")
        down(cap, "orders")
        pilot.wait_for_function("sound()===1")
        print("PTT: commander switched from crew to orders with the mouse", flush=True)
        assert not gunner.evaluate("sound()")
        down(gunner, "crew")
        pilot.wait_for_function("sound()===2")
        assert not gunner.evaluate("sound()")
        click(pilot, "Stop listening to orders")
        pilot.get_by_text("Listen to orders").wait_for()
        pilot.wait_for_function("sound()===1")
        print(
            "Media: two decoded synthetic sources at pilot; gunner excluded from orders; crew survives monitor drop",
            flush=True,
        )
        assert gunner.evaluate("capturing() && live()")
        call("rooms/" + org + "/leave", {}, users[2])
        gunner.wait_for_function("!live() && !capturing()")
        # The gunner was not a member of either captain route.
        cap.wait_for_function("id=>ready(id,2)", arg=org)
        assert cap.evaluate("live() && capturing()")
        cap.mouse.up()
        cap.wait_for_function("!live()")
        print(
            "Membership: unrelated departure did not interrupt the commander",
            flush=True,
        )
        status(gunner, "microphone off")
        gunner.mouse.up()
        with gunner.expect_response(
            lambda res: res.url.endswith("/station") and res.request.method == "POST"
        ) as denied:
            click(gunner, "Check assignment")
        assert denied.value.status == 403
        status(gunner, "No station")
        print("Membership: held PTT stopped and former member denied", flush=True)
        b.close()


if __name__ == "__main__":
    if (
        not __debug__
        or sp.check_output(["ip", "route", "show", "default"])
        or {name for _, name in socket.if_nameindex()} != {"lo", "hf0"}
    ):
        raise SystemExit("Use the isolated test launcher with assertions enabled")
    secret = secrets.token_hex(32)
    api_key = "lab" + secrets.token_hex(8)
    config = f"""port: 7880
bind_addresses: [127.0.0.1]
rtc:
  node_ip: 10.55.0.1
  udp_port: 7882
  use_external_ip: false
  tcp_port: 7881
keys:
  {api_key}: {secret}
logging:
  level: error
"""
    with (
        homeserver() as url,
        service(
            [root / "client/radio/build/livekit-server"], 7880, LIVEKIT_CONFIG=config
        ),
        service(
            ["node", root / "server/livekit-auth/dist/index.js"],
            8088,
            SYNAPSE_URL=url,
            LIVEKIT_URL="ws://127.0.0.1:7880",
            LIVEKIT_API_KEY=api_key,
            LIVEKIT_API_SECRET=secret,
            BIND_ADDRESS="127.0.0.1",
        ),
        http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0),
            functools.partial(Quiet, directory=here.parent / "build/matrix"),
        ) as httpd,
    ):
        app = "http://127.0.0.1:" + str(httpd.server_port)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            run(url)
        except Exception as e:  # noqa: BLE001 - never print authenticated URLs or event payloads
            import traceback

            print(
                [
                    msg
                    for msg in [
                        "Commander access required",
                        "Invalid crew assignment",
                        "Choose an orders room",
                        "429",
                        "403",
                        "M_LIMIT_EXCEEDED",
                        "No active station",
                        "Station mismatch",
                        "Circuit membership changed",
                        "Encrypted circuit required",
                        "TypeError",
                        "ReferenceError",
                        "not a function",
                    ]
                    if msg in str(e)
                ]
            )
            print(
                "failure",
                type(e).__name__,
                [
                    (Path(x.filename).name, x.lineno)
                    for x in traceback.extract_tb(e.__traceback__)
                    if x.filename.endswith(("exercise.py", "harness.py"))
                ],
            )
            sys.exit(1)
