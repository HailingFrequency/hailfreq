"""Offline configuration test. Never starts containers."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import prepare_instance as builder


class ConfigTests(unittest.TestCase):
    def test_create(self):
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d) / "club.env"
            args = ["club.test", "club-edge", "192.0.2.1", "192.0.2.2"]
            config = builder.build(*args)
            self.assertIn("HAILFREQ_REGISTRATION=disabled", config)
            self.assertIn("HAILFREQ_REQUIRE_NOTE=true", config)
            self.assertNotIn("HAILFREQ_TRUSTED_PROXY", config)
            builder.write_new(dest, config)
            self.assertEqual(dest.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                builder.write_new(dest, "overwrite")
            self.assertEqual(dest.read_text(), config)
            for index, bad in [
                (0, "example.org/abc"),
                (0, "a\na=evil.com"),
                (1, "edge$HOME"),
                (2, "0.0.0.0"),
                (3, "127.0.0.1"),
                (3, "::1"),
            ]:
                values = list(args)
                values[index] = bad
                with self.assertRaises(ValueError):
                    builder.build(*values)

    def test_reject_reserved_networks(self):
        for network in ("bridge", "host", "none"):
            with self.subTest(network=network), self.assertRaises(ValueError):
                builder.build("club.test", network, "192.0.2.1", "192.0.2.2")

    def test_reject_edge_aliasing_project_network(self):
        for network in ("club_db", "club_backend"):
            with self.subTest(network=network):
                config = builder.build("club.test", network, "192.0.2.1", "192.0.2.2")
                with self.assertRaises(ValueError):
                    builder.check("club", config)

    def test_reject_shared_resolved_db_and_backend_name(self):
        config = builder.build("club.test", "club-edge", "192.0.2.1", "192.0.2.2")
        model = builder.check("club", config)
        networks = model["networks"]
        networks["backend"]["name"] = networks["db"]["name"]
        with (
            patch.object(
                builder.subprocess, "check_output", return_value=json.dumps(model)
            ),
            self.assertRaises(ValueError),
        ):
            builder.check("club", config)

    def test_compose(self):
        names = []
        for tag, ip in [("guild", "192.0.2.1"), ("library", "192.0.2.2")]:
            config = builder.build(tag + ".test", tag + "-edge", ip, ip)
            model = builder.check(tag, config)
            self.assertEqual(model["name"], tag)
            self.assertEqual(model["networks"]["edge"]["name"], tag + "-edge")
            names.append({v["name"] for v in model["volumes"].values()})
        self.assertTrue(names[0] and names[1].isdisjoint(names[0]))


if __name__ == "__main__":
    unittest.main()
