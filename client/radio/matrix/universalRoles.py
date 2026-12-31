"""Offline role policy tests. No server, account, network or on-disk database."""

import json
import sqlite3
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server" / "bridge"))
# Use the same bridge modules and schema even outside the Synapse lab. The
# event/auth imports aren't used by these synchronous database interactions.
imports = {}
try:
    import synapse  # noqa: F401
except ModuleNotFoundError:
    imports = {
        "synapse.api.errors": SimpleNamespace(SynapseError=Exception),
        "synapse.types": SimpleNamespace(UserID=None),
        "synapse.event_auth": SimpleNamespace(get_user_power_level=None),
        "synapse.events": SimpleNamespace(is_creator=None),
    }
with patch.dict(sys.modules, imports):
    import hail_layout
    import hail_links
    import hail_roles as ranks

OWNER, MEMBER, DELEGATE, OTHER = (
    f"@{name}:hf.test" for name in ("owner", "sam", "manager", "other")
)


def draft(name, **fields):
    return {
        "name": name,
        "color": "#123456",
        "permissions": [],
        "icon": "",
        "separate": False,
        **fields,
    }


class UniversalRoles(unittest.TestCase):
    def setUp(self):
        # Keep local imports in the bridge resolving to these same modules.
        modules = patch.dict(
            sys.modules, {"hail_layout": hail_layout, "hail_roles": ranks}
        )
        modules.start()
        self.addCleanup(modules.stop)
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        self.tx = tx = db.cursor()
        for statement in hail_links.SCHEMA:
            tx.execute(statement)
        ranks.initialize(tx)
        tx.execute("""CREATE TABLE users (name TEXT PRIMARY KEY, is_guest INTEGER DEFAULT 0,
            deactivated INTEGER DEFAULT 0, appservice_id TEXT, user_type TEXT, approved INTEGER,
            locked INTEGER, suspended INTEGER, shadow_banned INTEGER, admin INTEGER DEFAULT 0)""")
        tx.execute("CREATE TABLE profiles (full_user_id TEXT, displayname TEXT)")
        for account in (OWNER, MEMBER, DELEGATE, OTHER):
            tx.execute("INSERT INTO users (name) VALUES (?)", (account,))
        self.edit("initialize", admin=True, account=OWNER)
        for account in (MEMBER, DELEGATE):
            self.edit("add", account=account)

    def edit(self, op, actor=OWNER, status=200, admin=False, **body):
        before = ranks.policy(self.tx)
        body = {"revision": before[1], "op": op, **body}
        code, result = ranks.write(self.tx, actor, admin, body)
        self.assertEqual(code, status, (op, result.get("error")))
        if status != 200:
            self.assertEqual(ranks.policy(self.tx), before)
        else:
            self.assertEqual(result["revision"], before[1] + 1)
        return result

    def create(self, name, **fields):
        state = self.edit("create", role=draft(name, **fields))
        return state["roles"][0]["id"]

    def test_enrollment_and_legacy_round_trip(self):
        original = ranks.policy(self.tx)[2]
        role = draft("Imported")
        rid = self.create("Imported")
        ranks.initialize(self.tx)
        self.assertEqual(ranks.policy(self.tx)[2], [{"id": rid, **role}, *original])
        for actor, enrolled in ((OTHER, False), (MEMBER, True), (OWNER, True)):
            state = ranks.snapshot(self.tx, actor, False)[1]
            self.assertIs(state.get("roleKinds"), True)
            self.assertIs(state.get("enrolled"), enrolled)
            self.assertEqual(state["own"], [])
        self.edit("update", id=rid, role=draft("Renamed"))
        self.assertEqual(ranks.policy(self.tx)[2][0], {"id": rid, **draft("Renamed")})

    def test_kinds_and_rank(self):
        primary = self.create("Primary", kind="membership", permissions=["missions"])
        old = self.create("Old", permissions=["assign"])
        extra = self.create("Interest", kind="supplementary")
        badge = self.create("Badge", kind="vanity")
        self.edit("set", account=MEMBER, roles=["Guest", old, extra, badge, primary])
        state = ranks.snapshot(self.tx, MEMBER, False)[1]
        self.assertEqual(state["rank"], 3)
        self.assertEqual(state["access"], ["assign", "directory", "missions"])
        self.assertTrue(ranks.creation_access(self.tx, MEMBER)["missions"])
        for kept, title in (
            ([old, primary], "Primary"),
            ([old], "Old"),
            (["Guest"], "Guest"),
            ([], "Unranked"),
        ):
            self.edit("set", account=MEMBER, roles=[*kept, extra, badge])
            rows = ranks.roster(self.tx, OWNER)[1]["members"]
            self.assertEqual(
                next(r["rank"] for r in rows if r["account"] == MEMBER), title
            )
        # Even if a stored definition is malformed, it cannot confer management.
        poisoned = [dict(r, permissions=["roles"]) for r in state["roles"]]
        self.assertEqual(
            ranks.authority(OWNER, MEMBER, poisoned, {badge, extra}),
            (len(poisoned) - 1, set()),
        )

    def test_invalid_classification(self):
        for fields in (
            {"kind": "unknown"},
            {"kind": []},
            {"kind": None},
            {"selfAssignable": 1},
            {"selfAssignable": True},
            {"roleKinds": True},
            {"kind": "membership", "selfAssignable": True},
            {"kind": "vanity", "permissions": ["missions"]},
            {"kind": "supplementary", "permissions": ["directory"]},
            {
                "kind": "supplementary",
                "permissions": ["missions"],
                "selfAssignable": True,
            },
        ):
            self.edit("create", status=400, role=draft("Bad", **fields))
        self.edit(
            "update", id="Member", status=403, role=draft("Member", kind="membership")
        )
        self.create("Explicit", kind="legacy", selfAssignable=False)

    def test_membership_conflict_and_explicit_reclassification(self):
        first = self.create("First", kind="membership")
        second = self.create("Second")
        badge = self.create("Extra", kind="vanity")
        self.edit("set", account=MEMBER, roles=[badge, first, second])
        classify = {"id": second, "role": draft("Second", kind="membership")}
        self.edit("update", status=409, **classify)
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {first, second, badge})
        self.edit("set", account=MEMBER, roles=[badge, second])
        self.edit("update", **classify)
        self.edit("update", id=second, role=draft("Old client"), status=409)
        self.edit("set", account=MEMBER, roles=[first, second], status=400)
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {second, badge})
        rev = ranks.policy(self.tx)[1]
        self.edit("set", account=MEMBER, roles=[first, badge])
        self.edit("set", account=MEMBER, roles=[], revision=rev, status=409)
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {first, badge})
        self.edit("set", account=MEMBER, roles=[badge])
        self.edit("update", id=second, role=draft("Second", kind="legacy"))
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {badge})

    def test_delegation_stays_below_primary_and_legacy_only(self):
        low = self.create("Lower")
        primary = self.create("Member level", kind="membership")
        badge = self.create("Insignia", kind="vanity")
        item = self.create("Item", kind="supplementary", selfAssignable=True)
        other = self.create("Other")
        officer = self.create("Officer", kind="membership")
        high = self.create("Senior")
        legacy = self.create("Manager", permissions=["assign", "roles"])
        top = self.create("Team", kind="supplementary", permissions=["missions"])
        self.edit("set", account=DELEGATE, roles=[officer, top, legacy])
        self.assertEqual(ranks.snapshot(self.tx, DELEGATE, False)[1]["rank"], 3)
        for rid in (primary, badge, item, high, top):
            self.edit("set", DELEGATE, 403, account=MEMBER, roles=[rid])
            self.edit("update", DELEGATE, 403, id=rid, role=draft("Override"))
            self.edit("delete", DELEGATE, 403, id=rid)
            self.edit("move", DELEGATE, 403, id=rid, index=4)
        for kind in ("membership", "supplementary", "vanity"):
            self.edit("create", DELEGATE, 403, role=draft("Unauthorized", kind=kind))
            self.edit(
                "update", DELEGATE, 403, id=low, role=draft("Override", kind=kind)
            )
        self.edit("move", DELEGATE, 403, id=low, index=4)
        self.edit("update", DELEGATE, id=low, role=draft("Rename"))
        self.edit("set", DELEGATE, account=MEMBER, roles=[low, other, "Member"])
        for rid in (primary, badge, item):
            self.edit("set", account=MEMBER, roles=[rid])
            self.edit("set", DELEGATE, 403, account=MEMBER, roles=[])
            self.assertEqual(ranks.assigned(self.tx, MEMBER), {rid})

    def test_self_replaces_safe_subset_only(self):
        legacy = self.create("Legacy")
        primary = self.create("Primary", kind="membership", permissions=["audit"])
        extra = self.create("Interest", kind="supplementary", selfAssignable=True)
        badge = self.create("Badge", kind="vanity", selfAssignable=True)
        fixed = self.create("Award", kind="vanity")
        given = [legacy, primary, fixed, "Guest"]
        self.edit("set", account=MEMBER, roles=given)
        self.edit("self", OTHER, 403, roles=[badge])
        self.edit("self", MEMBER, 400, roles=[badge], account=OTHER)
        self.edit("self", MEMBER, 400, roles=[badge, badge])
        self.edit("self", MEMBER, 400, roles=[{}])
        for rid in given:
            self.edit("self", MEMBER, 403, roles=[badge, rid])
        rev = ranks.policy(self.tx)[1]
        state = self.edit("self", MEMBER, roles=[badge, extra])
        self.assertEqual(set(state["own"]), {*given, extra, badge})
        self.assertEqual(state["access"], ["audit"])
        self.assertEqual(state["audit"][0]["op"], "self")
        self.edit("self", MEMBER, 409, roles=[], revision=rev)
        self.edit("self", MEMBER, 409, roles=[extra, badge])
        self.edit("self", MEMBER, roles=[extra])
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {*given, extra})
        self.edit("self", MEMBER, roles=[])
        self.assertEqual(ranks.assigned(self.tx, MEMBER), set(given))
        self.assertFalse(ranks.assigned(self.tx, OTHER))
        self.tx.execute(
            "INSERT INTO hail_layout VALUES ('!net','',0,'Net','category',0,?)",
            (json.dumps({extra: {"view": True}}),),
        )
        self.edit("self", MEMBER, 403, roles=[extra])
        self.edit("self", MEMBER, roles=[badge])
        self.edit("delete", id=badge)
        self.assertEqual(ranks.assigned(self.tx, MEMBER), set(given))

    def test_self_grants_cannot_be_converted_to_access(self):
        rid = self.create("Interest", kind="supplementary", selfAssignable=True)
        self.edit("self", MEMBER, roles=[rid])
        # Changing other roles must not turn this grant into a manual grant.
        self.edit("set", account=MEMBER, roles=[rid, "Guest"])
        ranks.initialize(self.tx)
        for change in (
            {"kind": "supplementary"},
            {"kind": "supplementary", "selfAssignable": False},
            {"kind": "membership", "selfAssignable": False},
            {"kind": "legacy", "selfAssignable": False, "permissions": ["roles"]},
        ):
            self.edit("update", id=rid, role=draft("Interest", **change), status=409)
        self.edit("set", account=MEMBER, roles=["Guest"])
        self.edit(
            "update",
            id=rid,
            role=draft("Interest", kind="membership", selfAssignable=False),
            status=409,
        )
        self.edit(
            "update",
            id=rid,
            role=draft("Interest", kind="supplementary", selfAssignable=False),
        )
        self.edit("self", MEMBER, 403, roles=[rid])
        self.edit(
            "update",
            id=rid,
            role=draft("Interest", kind="membership", permissions=["assign"]),
        )
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {"Guest"})
        self.assertEqual(ranks.snapshot(self.tx, MEMBER, False)[1]["access"], [])

    def test_channel_constraints_survive_move_reclassification_and_removal(self):
        low = self.create("Low", kind="membership")
        floor = self.create("Floor", kind="membership")
        top = self.create("Top", kind="membership")
        old = self.create("Imported")
        extra = self.create("Certification", kind="supplementary")
        direct = self.create("Channel")
        self.edit("set", account=MEMBER, roles=[top, extra, direct])
        self.edit("set", account=DELEGATE, roles=[old])
        rules = {
            "!hf.minimum:" + floor: {"view": True},
            "!hf.any:" + extra: {"view": True},
            direct: {"view": False},
        }
        self.tx.execute(
            "INSERT INTO hail_layout VALUES ('!net','',0,'Net','category',0,?)",
            (json.dumps(rules),),
        )
        self.assertTrue({floor, top, extra, direct} <= ranks.layout_protected(self.tx))
        for rid in (floor, top, extra, direct):
            self.edit("delete", status=409, id=rid)
        for rid, kind in (
            (direct, "vanity"),
            (extra, "legacy"),
            (floor, "legacy"),
            (top, "supplementary"),
            (old, "membership"),
        ):
            self.edit("update", status=409, id=rid, role=draft("Change", kind=kind))
        self.edit(
            "update",
            status=409,
            id=direct,
            role=draft("Change", kind="supplementary", selfAssignable=True),
        )
        self.edit(
            "update",
            status=409,
            id=extra,
            role=draft("Change", kind="supplementary", selfAssignable=True),
        )
        self.edit("move", status=409, id=low, index=0)
        self.edit("move", status=409, id=floor, index=0)
        self.edit("move", status=409, id=top, index=5)
        self.edit("move", id=old, index=5)
        self.edit("update", id=direct, role=draft("Channel", kind="supplementary"))
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {top, extra, direct})
        self.edit("set", account=MEMBER, roles=[low, extra, old, direct])
        self.assertEqual(ranks.assigned(self.tx, MEMBER), {low, extra, old, direct})

    def test_classification_and_self_service_are_audited(self):
        rid = self.create("Interest")
        state = self.edit(
            "update",
            id=rid,
            role=draft("Interest", kind="supplementary", selfAssignable=True),
        )
        self.assertIn("supplementary", state["audit"][0]["detail"])
        self.assertIn("self-service on", state["audit"][0]["detail"])
        self.assertEqual(ranks.assigned(self.tx, OWNER), set())
        state = self.edit(
            "update",
            id=rid,
            role=draft("Interest", kind="supplementary", selfAssignable=False),
        )
        self.assertIn("self-service off", state["audit"][0]["detail"])

    def test_supplementary_creation_rights_never_authorize_moderation(self):
        rid = self.create("Organizer", permissions=["missions"])
        self.tx.execute(
            "INSERT INTO hail_layout VALUES ('!net','',0,'Net','category',0,?)",
            (json.dumps({rid: {"kick": True}}),),
        )
        new_role = draft("Events", kind="supplementary", permissions=["missions"])
        self.edit("update", status=409, id=rid, role=new_role)
        self.tx.execute("DELETE FROM hail_layout")
        self.edit("update", id=rid, role=new_role)
        self.edit("set", account=MEMBER, roles=[rid])
        self.assertEqual(
            ranks.snapshot(self.tx, MEMBER, False)[1]["access"], ["missions"]
        )


if __name__ == "__main__":
    unittest.main()
