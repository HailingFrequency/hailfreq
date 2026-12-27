"""Launcher boundary checks. Run with `python -m unittest radio/test_stations.py` from client/."""

import importlib
import unittest


class StationPlans(unittest.TestCase):
    def test_crew_does_not_get_the_other_ship_or_command(self):
        module = importlib.import_module("radio.stations")
        plans = {
            "pilot": {
                "primary": "crew",
                "routes": [
                    {"net": "crew", "token": "pilot-only"},
                    {"net": "orders", "token": "orders-only"},
                ],
            },
            "gunner": {
                "primary": "crew",
                "routes": [{"net": "crew", "token": "gunner-only"}],
            },
            "captain": {
                "primary": "ship",
                "routes": [
                    {"net": "ship", "token": "captain-only"},
                    {"net": "orders", "token": "cast-only"},
                ],
            },
        }
        seats = module.provision(plans)
        self.assertEqual(set(seats), set(plans))
        for seat, data in seats.items():
            self.assertEqual(set(data), {"identity", "primary", "routes"})
            self.assertEqual(data["identity"], seat)
            self.assertEqual(data["primary"], plans[seat]["primary"])
            self.assertEqual(
                [{k: v for k, v in r.items() if k != "key"} for r in data["routes"]],
                plans[seat]["routes"],
            )
        keys = {
            name: {r["net"]: bytes(r["key"]) for r in data["routes"]}
            for name, data in seats.items()
        }
        self.assertEqual(keys["gunner"], {"crew": keys["pilot"]["crew"]})
        self.assertEqual(keys["captain"]["orders"], keys["pilot"]["orders"])
        all_keys = {key for d in keys.values() for key in d.values()}
        self.assertEqual(len(all_keys), 3)
        self.assertTrue(all(len(k) == 32 for k in all_keys))
        self.assertNotIn(
            bytes(module.provision(plans)["pilot"]["routes"][0]["key"]), all_keys
        )
        self.assertNotIn("key", plans["gunner"]["routes"][0])
