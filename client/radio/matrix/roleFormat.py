"""Policy format compatibility with the original plain-JSON bridge."""

import json
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server" / "bridge"))
import hail_layout as layout
import hail_links as links
import hail_registration as reg
import hail_roles as roles


class Compatibility(unittest.TestCase):
    def setUp(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        self.tx = conn.cursor()
        for stmt in (*links.SCHEMA, *reg.SCHEMA):
            self.tx.execute(stmt)
        roles.initialize(self.tx)
        self.tx.execute("""CREATE TABLE users (name TEXT PRIMARY KEY, is_guest INTEGER,
            deactivated INTEGER, appservice_id TEXT, user_type TEXT, approved INTEGER,
            locked INTEGER, suspended INTEGER, shadow_banned INTEGER)""")
        self.owner = "@owner:hf.test"
        self.tx.execute("UPDATE hail_role_policy SET owner=?", (self.owner,))

    def raw(self):
        return self.tx.execute(
            "SELECT definitions FROM hail_role_policy WHERE singleton=1"
        ).fetchone()[0]

    def create(self, **fields):
        role = {
            "color": "#abcdef",
            "icon": "",
            "separate": False,
            "permissions": [],
            "name": "Ordinary",
            **fields,
        }
        status, _ = roles.write(
            self.tx,
            self.owner,
            False,
            {"op": "create", "revision": roles.policy(self.tx)[1], "role": role},
        )
        self.assertEqual(status, 200)
        return roles.policy(self.tx)[2][0]["id"]

    def old_reader_must_stop(self):
        # The previous bridge always uses json.loads on this column before
        # resolving any role or managed-room authorization.
        with self.assertRaises(json.JSONDecodeError):
            json.loads(self.raw())
        state = roles.policy(self.tx)
        roles.initialize(self.tx)
        self.assertEqual(roles.policy(self.tx), state)

    def test_legacy_unchanged_until_first_typed_role(self):
        self.create()
        self.assertEqual(json.loads(self.raw()), roles.policy(self.tx)[2])
        self.create(kind="vanity", selfAssignable=True, name="Helper badge")
        self.old_reader_must_stop()
        self.create(name="Other legacy")
        self.old_reader_must_stop()

    def test_rank_seed_and_gate_immutable_to_legacy_policy_reader(self):
        profile = {
            "name": "Study group",
            "events": False,
            "fleet": False,
            "hangar": False,
            "theme": None,
            "welcome": "",
            "question": "",
        }
        status, _ = reg.save_profile(
            self.tx,
            self.owner,
            {
                "action": "communitySave",
                "revision": 0,
                "levels": ["Regular"],
                "profile": profile,
            },
        )
        self.assertEqual(status, 200)
        self.old_reader_must_stop()
        _, rev, rows = roles.policy(self.tx)
        gate = {"!hf.minimum:" + rows[0]["id"]: {"view": True}}
        self.assertEqual(
            layout.save(
                self.tx,
                self.owner,
                rev,
                [
                    {
                        "id": "!room:test",
                        "rules": gate,
                        "name": "Members",
                        "channels": [],
                    }
                ],
            )[0],
            200,
        )
        self.old_reader_must_stop()
        self.assertFalse(
            layout.rights_for(self.tx, "@stranger:hf.test", "!room:test")["view"]
        )

    def test_unknown_policy_format_does_not_fall_back(self):
        for invalid in ("HF-POLICY/99\n[]", "{}", "null", "[]"):
            self.tx.execute("UPDATE hail_role_policy SET definitions=?", (invalid,))
            with self.assertRaises(ValueError):
                roles.policy(self.tx)


if __name__ == "__main__":
    unittest.main()
