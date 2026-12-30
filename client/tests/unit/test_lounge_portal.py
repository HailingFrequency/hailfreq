"""Exercise helper validation without importing Gio or connecting to a bus."""

import io
import json
import runpy
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import MagicMock, patch

HELPER = Path(__file__).resolve().parents[2] / "src/main/stationPortal.py"


class LoungePortal(unittest.TestCase):
    def run_helper(self, *routes):
        repo = MagicMock()
        repo.GLib.Variant.side_effect = lambda signature, value: value
        gio = repo.Gio
        with (
            patch.dict(sys.modules, {"gi.repository": repo}),
            patch.object(sys, "argv", [str(HELPER), *routes]),
            patch.object(sys, "excepthook"),
            patch.dict("os.environ", {}, clear=True),
            self.assertRaises(SystemExit) as exit_code,
        ):
            runpy.run_path(str(HELPER))
        return exit_code.exception.code, gio

    def test_invalid_mixed_or_duplicate_routes_never_watch_bus(self):
        for routes in [(), ("mute", "crew"), ("talk", "talk"), ("other",)]:
            code, gio = self.run_helper(*routes)
            self.assertEqual(code, 2)
            gio.bus_watch_name.assert_not_called()

    def test_multiple_actions_bound_once_without_preferred_keys(self):
        routes = ["deafen", "talk", "mute"]
        code, gio = self.run_helper(*routes)
        self.assertNotEqual(code, 2)
        start = gio.bus_watch_name.call_args.args[3]
        bus = MagicMock()
        bus.get_unique_name.return_value = ":1.22"
        with patch.dict("os.environ", {}, clear=True):
            start(bus, "portal", ":1.23")
        token = bus.call.call_args.args[4][0]["session_handle_token"]
        session = f"/org/freedesktop/portal/desktop/session/1_22/{token}"

        def respond(results):
            response = bus.signal_subscribe.call_args.args[-1]
            params = MagicMock()
            params.unpack.return_value = (0, results)
            response(bus, None, None, None, None, params)

        respond({"session_handle": session})
        self.assertEqual(bus.call.call_count, 2)
        self.assertEqual(bus.call.call_args.args[3], "BindShortcuts")
        shortcuts = bus.call.call_args.args[4][1]
        self.assertEqual([r for r, _ in shortcuts], routes)
        for _, options in shortcuts:
            self.assertEqual(list(options), ["description"])
            self.assertIn("Lounge", options["description"])
        with redirect_stdout(io.StringIO()) as output:
            respond({"shortcuts": [(r, {"trigger_description": label}) for r, label
                                   in zip(routes, ["F8", "F9", "F10"])]})
        self.assertEqual(json.loads(output.getvalue()),
                         {"ready": {"deafen": "F8", "talk": "F9", "mute": "F10"}})


if __name__ == "__main__":
    unittest.main()
