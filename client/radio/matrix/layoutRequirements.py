"""Offline policy tests; use the same pinned Synapse fixture as layout.py."""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import layout
from layout import MEMBER, OWNER, ranks


class Requirements(unittest.IsolatedAsyncioTestCase):
    # Reuse the in-memory policy and Matrix room fixtures, not their test cases.
    setUp = layout.Policy.setUp
    event = layout.Policy.event
    db = layout.Policy.db
    get_userinfo_by_id = layout.Policy.get_userinfo_by_id
    is_mine = layout.Policy.is_mine
    get_room_state = layout.Policy.get_room_state
    request = layout.Policy.request
    save = layout.Policy.save
    join = layout.Policy.join
    inspect = layout.Policy.inspect
    allowed = layout.Policy.allowed

    def roles(self):
        _, _, defaults = ranks.policy(self.conn.cursor())
        roles = [
            {**defaults[0], "id": name, "name": name, "kind": kind}
            for name, kind in (
                ("Lead", "membership"),
                ("Old", "legacy"),
                ("Pilot", "supplementary"),
                ("Core", "membership"),
                ("Blue", "vanity"),
                ("Medic", "supplementary"),
                ("New", "membership"),
                ("OptIn", "supplementary"),
            )
        ]
        roles[-1]["selfAssignable"] = True
        roles[1].pop("kind")
        self.conn.execute(
            "UPDATE hail_role_policy SET definitions=?", (json.dumps(roles + defaults),)
        )
        return roles + defaults

    def test_membership_threshold_is_an_extra_gate_after_acl_resolution(self):
        roles = self.roles()
        rules = {
            "!hf.minimum:Core": {"view": True},
            "Old": {"view": True},
            MEMBER: {"view": True},
        }

        def view(*ids):
            return self.layout.resolve(OWNER, roles, ids, MEMBER, rules)["rights"][
                "view"
            ]

        self.assertFalse(view("New", "Old", "Pilot"))
        self.assertFalse(view("Old"))
        self.assertTrue(view("Core"))
        self.assertTrue(view("Lead"))
        rules[MEMBER]["view"] = False
        self.assertFalse(view("Lead", "Old"))
        del rules[MEMBER]
        rules["@everyone"] = {"view": False}
        self.assertFalse(view("Lead"))
        self.assertTrue(view("Lead", "Old"))
        owner = self.layout.resolve(OWNER, roles, set(), OWNER, rules)
        self.assertTrue(owner["rights"]["view"])

    async def test_saved_any_all_requirements_and_protected_role_ids(self):
        roles = self.roles()
        for mode in ("any", "all"):
            rules = self.group["rules"] = {
                "!hf.minimum:Core": {"view": True},
                f"!hf.{mode}:Pilot": {"view": True},
                f"!hf.{mode}:Medic": {"view": True},
            }
            for ids, allowed in [
                ({"Core"}, False),
                ({"Lead", "Medic"}, mode == "any"),
                ({"New", "Pilot", "Medic"}, False),
                ({"Core", "Pilot", "Medic"}, True),
            ]:
                result = self.layout.resolve(OWNER, roles, ids, MEMBER, rules)
                self.assertEqual(result["rights"]["view"], allowed)
        saved = await self.save()
        self.assertEqual(saved["categories"], [self.group])
        self.assertEqual(
            await self.db(self.layout.referenced_roles),
            {"Core", "Lead", "Medic", "Pilot"},
        )
        self.assertFalse((await self.inspect("Lead"))["rights"]["view"])

    async def test_invalid_or_ambiguous_requirements_fail_closed(self):
        roles = self.roles()
        yes = {"view": True}
        for rules in [
            {"!hf.minimum:Core": yes, "!hf.minimum:Lead": yes},
            {"!hf.any:Medic": yes, "!hf.all:Pilot": yes},
            {"!hf.any:Medic": {}},
            {"!hf.any:Medic": {"view": 1}},
            {"!hf.any:Medic": {"view": True, "send": False}},
            {"!hf.all:Pilot": {"view": False}},
            *[
                {key: yes}
                for key in (
                    "!hf.none:Pilot",
                    "!hf.minimum:Old",
                    "!hf.minimum:Medic",
                    "!hf.any:",
                    "!hf.any:Core",
                    "!hf.all:OptIn",
                    "!hf.any:Blue",
                    "!hf.any:Missing",
                    "!hf.any:Member",
                    "!hf.any:" + MEMBER,
                )
            ],
        ]:
            with self.subTest(rules=rules):
                self.group["rules"] = rules
                await self.save(status=400)
                result = self.layout.resolve(
                    OWNER, roles, {"Lead", "Medic"}, MEMBER, rules
                )
                self.assertFalse(result["rights"]["view"])
        for subject in ("OptIn", "Blue"):
            self.group["rules"] = {subject: {"send": False}}
            await self.save(status=400)
            await self.inspect(subject, status=400)
        self.assertEqual((await self.request())["revision"], 1)

    async def test_parent_and_child_gate_visibility_joins_and_eviction(self):
        import hail_policy

        layout.Registration.setup(self, self.conn.cursor())
        self.enrolled = layout.Registration.enrolled
        self.roles()
        self.conn.execute("INSERT INTO hail_people VALUES (?)", (MEMBER,))
        for room in self.rooms:
            self.join(room)
        self.group["rules"] = {"!hf.minimum:Core": {"view": True}}
        self.group["channels"][1].update(
            synced=False,
            rules={"!hf.any:Pilot": {"view": True}, MEMBER: {"view": True}},
        )
        await self.save()
        await self.request(
            action="layoutAccess", revision=2, published=list(self.rooms), archived=[]
        )

        async def visible(expected):
            for action in ("layoutState", "layoutDirectory"):
                result = await self.request(MEMBER, action)
                self.assertNotIn("!hf.", json.dumps(result))
                ids = [r["id"] for _, r in self.layout.flatten(result["categories"])]
                self.assertEqual(ids, expected)
            status, sidebar = await layout.Registration.sidebar(
                self, MEMBER, {"action": "layoutSidebar"}, None
            )
            self.assertEqual(status, 200)
            self.assertEqual(sidebar["order"], expected)
            metadata = json.dumps(sidebar)
            self.assertNotIn("!hf.", metadata)
            if "!call" not in expected:
                self.assertNotIn("!call", metadata)
                self.assertNotIn("Call", metadata)

        def assign(role):
            self.conn.execute(
                "INSERT INTO hail_member_roles VALUES (?,?,?)", (MEMBER, role, "manual")
            )

        await visible([])
        await self.request(MEMBER, "layoutRequest", 403, revision=3, roomId="!call")
        self.assertFalse(await self.allowed(OWNER, "m.room.encrypted"))
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        self.assertFalse(
            await self.allowed(OWNER, "m.room.member", MEMBER, membership="invite")
        )
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="leave")
        )
        assign("Lead")
        await visible(["!net", "!chat:hf.test"])
        self.assertFalse(await self.allowed(OWNER, "m.room.encrypted"))
        self.assertFalse(
            (await self.layout.voice_for(self, MEMBER, "!call"))["connect"]
        )
        assign("Pilot")
        await visible(list(self.rooms))
        self.assertTrue((await self.layout.voice_for(self, MEMBER, "!call"))["connect"])
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        self.assertTrue(await self.allowed(OWNER, "m.room.encrypted"))
        await self.request(MEMBER, "layoutRequest", revision=3, roomId="!call")
        self.conn.execute("DELETE FROM hail_member_roles WHERE role_name='Lead'")
        self.join("!call", "invite")
        await visible([])
        removed = []

        async def leave(owner, member, room, op, content):
            removed.append((owner, member, room, op))

        self.update_room_membership = leave
        await hail_policy.reconcile(self)
        self.assertCountEqual(
            removed, [(OWNER, MEMBER, room, "leave") for room in self.rooms]
        )

    async def test_legacy_sync_cannot_erase_an_independent_gate(self):
        self.roles()
        child = self.group["channels"][1]
        child.update(synced=False, rules={"!hf.any:Medic": {"view": True}})
        await self.save()
        child.update(synced=True, rules={})
        await self.save(revision=2, status=409)
        child["requirementsReviewed"] = 1
        await self.save(revision=2, status=400)
        child["requirementsReviewed"] = True
        saved = await self.save(revision=2)
        self.assertNotIn("requirementsReviewed", json.dumps(saved))
        self.assertEqual(saved, await self.request())
        self.assertEqual(await self.db(self.layout.referenced_roles), set())

    def test_supplementary_missions_cannot_grant_channel_moderation(self):
        roles = self.roles()
        by_id = {r["id"]: r for r in roles}
        by_id["Pilot"]["permissions"] = ["missions"]
        rules = {"Pilot": {"kick": True}}
        self.assertFalse(self.layout.valid_rules(rules, by_id))
        result = self.layout.resolve(OWNER, roles, {"Pilot"}, MEMBER, rules)
        self.assertFalse(result["rights"]["kick"])


if __name__ == "__main__":
    unittest.main()
