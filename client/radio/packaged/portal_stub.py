"""Test-only GlobalShortcuts service. Run inside the lab's dbus-run-session."""

import os
import sys
from pathlib import Path

from gi.repository import Gio, GLib

NAME = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
API = "org.freedesktop.portal.GlobalShortcuts"
LABELS = {"crew": "F8", "orders": "F9"}
LOUNGE = {"talk": "push to talk", "mute": "toggle mute", "deafen": "toggle deafen"}
V = GLib.Variant
XML = """<node><interface name="org.freedesktop.portal.GlobalShortcuts">
<method name="CreateSession"><arg type="a{sv}"/><arg type="o" direction="out"/></method>
<method name="BindShortcuts"><arg type="o"/><arg type="a(sa{sv})"/><arg type="s"/>
<arg type="a{sv}"/><arg type="o" direction="out"/></method>
</interface><interface name="org.freedesktop.host.portal.Registry">
<method name="Register"><arg type="s"/><arg type="a{sv}"/></method>
</interface></node>"""
registered = set()


def method(bus, sender, path, interface, name, parameters, invocation):
    global client, session
    *args, options = parameters.unpack()
    if name == "Register":
        if args != ["org.hailfreq.client"] or sender in registered:
            # Chromium may register its own peer at startup. An unhandled
            # callback exception would strand it waiting for a D-Bus reply.
            invocation.return_dbus_error(
                "org.freedesktop.portal.Error.Failed", "unknown identity"
            )
            return
        if "--test" not in sys.argv:
            profiles = ("alpha", "alpha", "charlie") if "--lounge" in sys.argv else ("alpha", "charlie")
            profile = profiles[min(len(registered), len(profiles) - 1)]
            entry = Path(
                "/tmp/bench",
                profile,
                ".local/share/applications/org.hailfreq.client.desktop",
            )
            if not entry.exists() or "Name=Hailfreq\n" not in entry.read_text():
                invocation.return_dbus_error(
                    "org.freedesktop.portal.Error.Failed", "missing desktop entry"
                )
                return
        registered.add(sender)
        invocation.return_value(V("()", ()))
        return
    if sender not in registered:
        invocation.return_dbus_error(
            "org.freedesktop.portal.Error.NotAllowed", "missing app id"
        )
        return
    peer = sender[1:].replace(".", "_")
    request = f"{PATH}/request/{peer}/{options['handle_token']}"
    if "--deny" in sys.argv and name == "BindShortcuts":
        print("bound", *(r for r, _ in args[1]), flush=True)
        invocation.return_dbus_error(
            "org.freedesktop.portal.Error.NotAllowed", "private detail"
        )
        return
    invocation.return_value(V("(o)", (request,)))
    code = 0
    if name == "CreateSession":
        handle = f"{PATH}/session/{peer}/{options['session_handle_token']}"
        handles[sender] = handle
        results = {"session_handle": V("s", handle)}
    else:
        handle, shortcuts, parent = args
        routes = [route for route, _ in shortcuts]
        descriptions = {r: f"Hailfreq {r} PTT" for r in LABELS}
        if "--lounge" in sys.argv:
            descriptions.update({r: f"Hailfreq Lounge {name}" for r, name in LOUNGE.items()})
        if (
            handle != handles.pop(sender)
            or parent
            or not routes
            or shortcuts != [(r, {"description": descriptions[r]}) for r in routes]
        ):
            raise ValueError("invalid bind")
        client, session = sender, handle
        print("bound", *routes, flush=True)
        if "--pending" in sys.argv:
            return
        available = {**LABELS, "talk": "F10", "mute": "F11", "deafen": "F12"}
        labels = {r: available[r] for r in routes}
        if "--partial" in sys.argv:
            labels = {"crew": "Ctrl+Ä", "orders": ""}
        if "--extra" in sys.argv:
            labels = LABELS
        if "--empty" in sys.argv:
            labels = {}
        if "--ambiguous" in sys.argv:
            labels = {"crew": "F8", "orders": "F8"}
        if "--cancel" in sys.argv:
            code = 1
        if "--early" in sys.argv:
            emit("crew down")
        entries = [
            (r, {"trigger_description": V("s", label)}) for r, label in labels.items()
        ]
        results = {"shortcuts": V("a(sa{sv})", entries)}
    bus.emit_signal(
        sender,
        request,
        "org.freedesktop.portal.Request",
        "Response",
        V("(ua{sv})", (code, results)),
    )


def emit(line):
    target = session + "_other" if line.startswith("wrong ") else session
    line = line.removeprefix("wrong ")
    if line == "close":
        bus.emit_signal(
            client,
            target,
            "org.freedesktop.portal.Session",
            "Closed",
            V("(a{sv})", ({},)),
        )
    elif line == "change":
        bus.emit_signal(
            client, PATH, API, "ShortcutsChanged", V("(oa(sa{sv}))", (target, []))
        )
    else:
        route, state = line.split()
        signal = {"down": "Activated", "up": "Deactivated"}[state]
        bus.emit_signal(
            client, PATH, API, signal, V("(osta{sv})", (target, route, 1, {}))
        )


def command(channel, condition):
    line = (channel.read_line()[1] or "").strip()
    if not line or line == "quit":
        loop.quit()
        return False
    if line == "loss":
        Gio.bus_unown_name(ownership)
    else:
        emit(line)
    return True


if __name__ == "__main__":
    address = os.environ["DBUS_SESSION_BUS_ADDRESS"]
    if not address.startswith(("unix:path=/tmp/dbus-", "unix:abstract=/tmp/dbus-")):
        sys.exit("Use dbus-run-session on a private bus")
    if "--test" in sys.argv:
        print(address, flush=True)
    loop = GLib.MainLoop()
    handles = {}
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    register = getattr(bus, "register_object_with_closures2", bus.register_object)
    for interface in Gio.DBusNodeInfo.new_for_xml(XML).interfaces:
        register(PATH, interface, method)
    ownership = Gio.bus_own_name_on_connection(
        bus,
        NAME,
        Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
        lambda *_: print("ready", flush=True),
        lambda *_: sys.exit(1),
    )
    GLib.io_add_watch(
        GLib.IOChannel.unix_new(0),
        GLib.PRIORITY_DEFAULT,
        GLib.IO_IN | GLib.IO_HUP,
        command,
    )
    loop.run()
