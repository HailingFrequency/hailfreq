"""One Electron-owned GlobalShortcuts session. No keyboard access or fallback.

Authorization, remembered assignments and app identification (including whether
an unsandboxed Python child has a usable app ID) depend on the desktop portal.
"""

import json
import os
import secrets
import sys
from pathlib import Path

from gi.repository import Gio, GLib

NAME = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
API = "org.freedesktop.portal.GlobalShortcuts"
APP_ID = "org.hailfreq.client"
V = GLib.Variant
routes = sys.argv[1:]
lounge = {
    "talk": "Hailfreq Lounge push to talk",
    "mute": "Hailfreq Lounge toggle mute",
    "deafen": "Hailfreq Lounge toggle deafen",
}
requested = set(routes)
if not routes or len(requested) != len(routes) or not (
    requested <= {"crew", "orders"} or requested <= lounge.keys()
):
    sys.exit(2)
loop = GLib.MainLoop()


def desktop_identity():
    # The portal cannot infer the application from the Python interpreter.
    # A portable AppImage may not have a desktop entry installed. Create a
    # hidden one on explicit opt-in only. Never replace an existing launcher.
    executable = os.environ.get("HF_STATION_EXECUTABLE")
    if not executable:
        return
    data = Path(GLib.get_user_data_dir())
    entry = Path("applications", APP_ID + ".desktop")
    if any((Path(d) / entry).exists() for d in (data, *GLib.get_system_data_dirs())):
        return
    if not Path(executable).is_absolute() or any(
        c in executable for c in '\r\n\t"`$%\\'
    ):
        raise ValueError("Unsupported application path")
    target = data / entry
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with target.open("x", encoding="utf-8") as stream:
        stream.write(
            "[Desktop Entry]\nType=Application\nName=Hailfreq\nNoDisplay=true\n"
            f'Icon=audio-headset\nExec="{executable}"\n'
        )


def start(bus, name, owner):
    desktop_identity()
    try:
        bus.call_sync(
            owner,
            PATH,
            "org.freedesktop.host.portal.Registry",
            "Register",
            V("(sa{sv})", (APP_ID, {})),
            None,
            0,
            5000,
            None,
        )
    except GLib.Error as error:
        # Older portals can infer an id from the launching application.
        if Gio.DBusError.get_remote_error(error) not in (
            "org.freedesktop.DBus.Error.UnknownMethod",
            "org.freedesktop.DBus.Error.UnknownInterface",
        ):
            return fail()
    peer = bus.get_unique_name()[1:].replace(".", "_")
    token = secrets.token_hex(16)
    session = f"{PATH}/session/{peer}/{token}"
    labels = {}

    def request(method, signature, args, options, done):
        # Subscribe before calling: the portal may respond immediately.
        handle = secrets.token_hex(16)
        path = f"{PATH}/request/{peer}/{handle}"
        options["handle_token"] = V("s", handle)

        def response(conn, sender, path, interface, signal, params):
            conn.signal_unsubscribe(subscription)
            code, results = params.unpack()
            if code:
                loop.quit()
            else:
                done(results)

        def reply(conn, result):
            if conn.call_finish(result).unpack() != (path,):
                loop.quit()

        subscription = bus.signal_subscribe(
            owner, "org.freedesktop.portal.Request", "Response", path, None, 0, response
        )
        bus.call(
            owner,
            PATH,
            API,
            method,
            V(signature, (*args, options)),
            GLib.VariantType.new("(o)"),
            0,
            5000,
            None,
            reply,
        )

    def created(results):
        if results["session_handle"] != session:
            return fail()
        # ListShortcuts can return historical assignments, not active grants.
        # Bind once for this session, letting the portal restore saved choices.
        shortcuts = [
            (r, {"description": V("s", lounge.get(r, f"Hailfreq {r} PTT"))})
            for r in routes
        ]
        request(
            "BindShortcuts", "(oa(sa{sv})sa{sv})", (session, shortcuts, ""), {}, bound
        )

    def bound(results):
        for route, info in results["shortcuts"]:
            label = info.get("trigger_description")
            if route in routes and isinstance(label, str) and label.strip():
                if route in labels or label in labels.values():
                    return fail()
                labels[route] = label
        if not labels:
            return fail()
        GLib.source_remove(deadline)
        print(json.dumps({"ready": labels}), flush=True)

    def event(conn, sender, path, interface, signal, params):
        if params[0] != session or not labels:
            return
        if signal == "ShortcutsChanged":
            loop.quit()
        elif signal in ("Activated", "Deactivated") and params[1] in labels:
            print(
                json.dumps({"route": params[1], "down": signal == "Activated"}),
                flush=True,
            )

    bus.signal_subscribe(
        owner, "org.freedesktop.portal.Session", "Closed", session, None, 0, fail
    )
    bus.signal_subscribe(owner, API, None, PATH, None, 0, event)
    request(
        "CreateSession", "(a{sv})", (), {"session_handle_token": V("s", token)}, created
    )


def fail(*_):
    loop.quit()


def disconnected(*_):
    global status
    status = 0
    loop.quit()
    return False


status = 1
# PyGObject otherwise prints callback exceptions (including D-Bus errors)
# and keeps running. Exit instead; disconnecting closes requests and sessions.
sys.excepthook = fail
deadline = GLib.timeout_add_seconds(120, fail)
GLib.io_add_watch(
    0, GLib.PRIORITY_HIGH, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, disconnected
)
Gio.bus_watch_name(
    Gio.BusType.SESSION, NAME, Gio.BusNameWatcherFlags.AUTO_START, start, fail
)
loop.run()
sys.exit(status)
