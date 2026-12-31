"""Isolated layout policy tests. Use the same offline uv environment as roles.py."""

import sqlite3
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server" / "bridge"))
import hail_links as links
import hail_roles as ranks
from hail_registration import PATH, Registration

OWNER = "@rock:hf.test"
MEMBER = "@rook:hf.test"


class Policy(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        import hail_layout

        self.layout = hail_layout
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        tx = self.conn.cursor()
        for sql in links.SCHEMA:
            tx.execute(sql)
        ranks.initialize(tx)
        tx.execute("UPDATE hail_role_policy SET owner=?", (OWNER,))
        ranks.record(tx, OWNER, "initialize", OWNER)
        self.layout.initialize(tx)
        self.api = self
        self.group = {
            "id": "!net",
            "name": "Net",
            "rules": {},
            "channels": [
                {
                    "id": "!chat:hf.test",
                    "name": "Chat",
                    "rules": {},
                    "synced": True,
                    "kind": "text",
                },
                {
                    "id": "!call",
                    "name": "Call",
                    "rules": {},
                    "synced": True,
                    "kind": "voice",
                },
            ],
        }
        self.rooms = {}
        for room in [self.group, *self.group["channels"]]:
            state = self.rooms[room["id"]] = {
                ("m.room.create", ""): self.event({}),
                ("m.room.power_levels", ""): self.event({"users": {OWNER: 100}}),
                ("m.room.join_rules", ""): self.event({"join_rule": "invite"}),
                ("m.room.encryption", ""): self.event(
                    {"algorithm": "m.megolm.v1.aes-sha2"}
                ),
                ("m.room.name", ""): self.event({"name": room["name"]}),
                ("m.room.member", OWNER): self.event({"membership": "join"}),
            }
            if room is self.group:
                state["m.room.create", ""].content["type"] = "m.space"
                state["org.hailfreq.net.priority", ""] = self.event({"value": 0})
                for channel in room["channels"]:
                    state["m.space.child", channel["id"]] = self.event(
                        {"via": ["hf.test"]}
                    )
            else:
                marker = "text" if room["kind"] == "text" else "voice-room"
                state["org.hailfreq.channel.type", ""] = self.event({"value": marker})

    def event(self, content):
        return SimpleNamespace(
            content=content,
            sender=OWNER,
            room_version=SimpleNamespace(msc4289_creator_power_enabled=False),
        )

    async def get_room_state(self, room_id, query):
        return {
            k: v
            for k, v in self.rooms.get(room_id, {}).items()
            if k in query or (k[0], None) in query
        }

    async def save(self, status=200, revision=1):
        return await self.request(
            action="layoutSave",
            status=status,
            revision=revision,
            categories=[self.group],
        )

    async def db(self, func, *args):
        with self.conn:
            return func(self.conn.cursor(), *args)

    async def get_userinfo_by_id(self, actor):
        if actor in (OWNER, MEMBER):
            return SimpleNamespace(
                is_deactivated=False,
                is_guest=False,
                locked=False,
                suspended=False,
                is_shadow_banned=False,
                approved=True,
                appservice_id=None,
                user_type=None,
            )

    def is_mine(self, user):
        return user.domain == "hf.test"

    async def request(self, actor=OWNER, action="layoutState", status=200, **fields):
        code, result = await self.layout.handle(
            self, actor, {"action": action, **fields}
        )
        self.assertEqual(code, status, action)
        return result

    async def test_authority_and_revision(self):
        self.assertEqual(
            await self.request(),
            {
                "owner": True,
                "importRooms": True,
                "channelAccess": {"published": [], "archived": []},
                "actor": OWNER,
                "revision": 1,
                "categories": [],
            },
        )
        self.assertEqual(
            await self.request(MEMBER),
            {
                "owner": False,
                "actor": MEMBER,
                "revision": 1,
                "categories": [],
                "channelAccess": {"published": [], "archived": []},
            },
        )
        await self.request(MEMBER, "layoutSave", 403, revision=1, categories=[])
        await self.request(
            MEMBER, "layoutInspect", 403, subject="@everyone", roomId="!net"
        )
        await self.request("@missing:hf.test", status=403)
        await self.request(action="layoutSave", status=409, revision=0, categories=[])
        await self.request(
            action="layoutSave", status=409, revision=True, categories=[]
        )
        await self.request(actor=MEMBER, subject=OWNER, status=400)

    async def test_access_replaces_lists_separately_from_legacy_save(self):
        empty = {"published": [], "archived": []}
        self.assertEqual((await self.save())["channelAccess"], empty)
        change = {"published": ["!net", "!chat:hf.test"], "archived": ["!call"]}
        for actor, revision, status in [
            (MEMBER, 2, 403),
            (OWNER, 1, 409),
            (OWNER, True, 400),
        ]:
            await self.request(
                actor, "layoutAccess", status, revision=revision, **change
            )
        for fields in (
            {"actorId": MEMBER},
            {"published": ["!chat:hf.test"]},
            {"published": ["!net", "!call"]},
            {"published": ["!net", "!net"]},
            {"published": ["!missing"]},
            {"published": "!net"},
            {"archived": [["!call"]]},
            {"archived": ["!net"]},
            {"archived": ["!call", "!call"]},
            {"archived": ["!missing"]},
        ):
            await self.request(
                OWNER, "layoutAccess", 400, revision=2, **{**change, **fields}
            )
        result = await self.request(action="layoutAccess", revision=2, **change)
        self.assertEqual(result, await self.request())
        self.assertEqual(result["revision"], 3)
        self.assertEqual(result["channelAccess"], change)
        self.assertEqual((await self.request(MEMBER))["channelAccess"], empty)
        self.assertEqual(
            self.conn.execute(
                "SELECT operation FROM hail_role_log WHERE revision=3"
            ).fetchone(),
            ("layoutAccess",),
        )
        await self.db(self.layout.initialize)
        self.assertEqual((await self.save(revision=3))["channelAccess"], change)
        restored = await self.request(
            action="layoutAccess", revision=4, published=["!net"], archived=[]
        )
        self.assertEqual(
            restored["channelAccess"], {"published": ["!net"], "archived": []}
        )

    async def test_directory_rechecks_private_binding_and_inviter_power(self):
        await self.save()
        await self.request(
            action="layoutAccess", revision=2, published=["!net", "!call"], archived=[]
        )
        self.conn.execute("INSERT INTO hail_people VALUES (?)", (MEMBER,))
        self.join("!net")
        listing = [
            {
                "id": "!net",
                "name": "Net",
                "channels": [{"id": "!call", "name": "Call", "kind": "voice"}],
            }
        ]

        async def directory():
            return (await self.request(MEMBER, "layoutDirectory"))["categories"]

        self.assertEqual(await directory(), listing)
        for rid, key, value in (
            ("!net", ("m.room.power_levels", ""), {"users": {OWNER: 49}}),
            ("!net", ("m.space.child", "!call"), {"via": ["elsewhere"]}),
            ("!net", ("m.room.member", OWNER), {"membership": "leave"}),
            ("!call", ("m.room.encryption", ""), {}),
            ("!call", ("m.room.join_rules", ""), {"join_rule": "public"}),
            (
                "!call",
                ("m.room.power_levels", ""),
                {"users": {OWNER: 50}, "invite": 51},
            ),
            ("!call", ("m.room.power_levels", ""), {"users": {OWNER: 50, MEMBER: 50}}),
        ):
            with self.subTest(rid=rid, key=key, value=value):
                state = self.rooms[rid]
                event = state[key]
                state[key] = self.event(value)
                self.assertNotIn("!call", str(await directory()))
                await self.request(
                    MEMBER, "layoutRequest", 403, revision=3, roomId="!call"
                )
                state[key] = event
        self.assertEqual(await directory(), listing)

    async def test_binding_and_revision(self):
        saved = await self.save()
        self.assertEqual(saved["categories"], [self.group])
        self.assertEqual(saved["revision"], 2)
        self.assertEqual(
            self.conn.execute(
                "SELECT operation FROM hail_role_log WHERE revision=2"
            ).fetchone()[0],
            "layoutSave",
        )
        await self.db(self.layout.initialize)
        self.assertEqual(saved, await self.request())
        self.group["channels"].reverse()
        self.group["name"] = "Display label"
        await self.save(409)
        self.assertEqual((await self.save(revision=2))["categories"], [self.group])
        self.group["channels"].pop()
        await self.save(400, 3)
        await self.request(action="layoutSave", status=400, revision=3, categories=[])
        self.assertEqual((await self.request())["revision"], 3)

    async def test_room_checks(self):
        for room, kind, key, content in [
            ("!net", "m.room.join_rules", "", {"join_rule": "public"}),
            (
                "!net",
                "m.room.history_visibility",
                "",
                {"history_visibility": "world_readable"},
            ),
            ("!net", "m.room.encryption", "", {}),
            ("!net", "m.room.power_levels", "", {"users": {OWNER: 0}}),
            ("!net", "m.space.child", "!call", {"via": []}),
            ("!net", "org.hailfreq.net.priority", "", {"value": True}),
            ("!net", "org.hailfreq.operation", "", {}),
            ("!call", "org.hailfreq.lead.room", "", {}),
            ("!call", "org.hailfreq.net.broadcast", "", {"value": True}),
            ("!call", "m.room.member", OWNER, {"membership": "leave"}),
            ("!call", "m.room.name", "", {"name": "Different"}),
            ("!call", "org.hailfreq.channel.type", "", {"value": "voice"}),
            ("!call", "org.hailfreq.channel.type", "", {"value": "text"}),
        ]:
            with self.subTest(kind=kind):
                original = deepcopy(self.rooms)
                self.rooms[room][kind, key] = self.event(content)
                await self.save(403)
                self.rooms = original
        self.rooms["!net"]["m.room.create", ""].sender = MEMBER
        await self.save(403)
        self.group["channels"].append(self.group["channels"][0])
        await self.save(400)
        self.assertEqual((await self.request())["revision"], 1)

    async def inspect(self, subject, room="!chat:hf.test", status=200):
        return await self.request(
            action="layoutInspect", subject=subject, roomId=room, status=status
        )

    async def test_inheritance_and_precedence(self):
        import json

        _, _, roles = await self.db(ranks.policy)
        custom = [
            {**roles[0], "name": rid, "id": rid, "permissions": []}
            for rid in ("Crew", "Visitors")
        ]
        self.conn.execute(
            "UPDATE hail_role_policy SET definitions=?", (json.dumps(custom + roles),)
        )
        self.group["rules"] = {
            "@everyone": {"send": False, "connect": False},
            "Crew": {"send": False, "listen": True},
            "Visitors": {"send": True, "listen": False},
            MEMBER: {"listen": False},
        }
        self.group["channels"][1]["synced"] = False
        await self.save()
        self.assertEqual(
            await self.db(self.layout.referenced_roles), {"Crew", "Visitors"}
        )
        for rid in ("Visitors", "Crew"):
            self.conn.execute(
                "INSERT INTO hail_member_roles VALUES (?,?,?)", (MEMBER, rid, "manual")
            )
        checked = await self.inspect(MEMBER)
        self.assertTrue(checked["rights"]["send"])
        self.assertIn("Visitors", checked["reasons"]["send"])
        self.assertFalse(checked["rights"]["listen"])
        self.assertIn(MEMBER, checked["reasons"]["listen"])
        self.assertFalse(checked["rights"]["connect"])
        self.assertEqual(set(checked["reasons"]), set(checked["rights"]))
        self.assertTrue(all((await self.inspect(OWNER))["rights"].values()))
        self.assertFalse((await self.inspect("@everyone"))["rights"]["send"])
        self.assertTrue((await self.inspect("Visitors"))["rights"]["send"])
        defaults = (await self.inspect(MEMBER, "!call"))["rights"]
        self.assertEqual(
            {k for k, v in defaults.items() if v},
            {"view", "send", "listen", "speak", "connect"},
        )
        await self.inspect("orphan", status=400)
        await self.inspect("@rook:foreign", status=400)

    async def test_invitation_labels_never_grant_access(self):
        _, _, roles = await self.db(ranks.policy)
        for label in ("Member", "Guest", "Recruit"):
            rules = {
                "@everyone": {"view": False},
                label: {"view": True, "invite": True},
            }
            resolved = self.layout.resolve(OWNER, roles, {label}, MEMBER, rules)
            self.assertFalse(resolved["rights"]["view"])
            self.assertFalse(resolved["rights"]["invite"])
            self.group["rules"] = rules
            await self.save(status=400)

    async def test_reject_bad_rules(self):
        for subject, rule in [
            ("Ghost", {"send": True}),
            ("@missing:hf.test", {"view": True}),
            ("@rook:foreign", {"view": False}),
            (MEMBER, {"assign": True}),
            (MEMBER, {"view": 1}),
            ("@everyone", {"ban": True}),
            ("Guest", {"manage": True}),
            ("@everyone", []),
        ]:
            with self.subTest(subject=subject, rule=rule):
                self.group["rules"] = {subject: rule}
                await self.save(status=400)
        self.group["rules"] = {}
        self.group["channels"][1]["rules"] = {MEMBER: {"send": True}}
        await self.save(status=400)

    def join(self, room, membership="join"):
        self.rooms[room]["m.room.member", MEMBER] = self.event(
            {"membership": membership}
        )

    async def test_visibility_and_voice(self):
        self.group["rules"] = {MEMBER: {"speak": False}}
        self.group["channels"][0].update(
            synced=False, rules={"@everyone": {"view": False}}
        )
        await self.save()
        for room in ("!chat:hf.test", "!call"):
            self.join(room)
        self.assertEqual((await self.request(MEMBER))["categories"], [])
        self.join("!net")
        visible = (await self.request(MEMBER))["categories"]
        self.assertEqual(
            visible,
            [{**self.group, "rules": {}, "channels": [self.group["channels"][1]]}],
        )
        await self.request(MEMBER, "voiceAccess", 400, actorId=OWNER, roomId="!call")
        self.assertEqual(
            await self.request(MEMBER, "voiceAccess", roomId="!call"),
            {"managed": True, "connect": True, "listen": True, "speak": False},
        )
        self.join("!call", "invite")
        self.assertEqual((await self.request(MEMBER))["categories"][0]["channels"], [])
        negative = {"managed": True, "connect": False, "listen": False, "speak": False}
        self.assertEqual(await self.layout.voice_for(self, MEMBER, "!call"), negative)
        self.assertEqual(
            await self.layout.voice_for(self, MEMBER, "!other"),
            {"managed": False, "connect": True, "listen": True, "speak": True},
        )
        self.group["rules"] = {MEMBER: {"connect": False}}
        await self.save(revision=2)
        self.assertEqual(await self.layout.voice_for(self, MEMBER, "!net"), negative)
        self.assertEqual(
            await self.layout.voice_for(self, OWNER, "!net"),
            {"managed": True, "connect": True, "listen": True, "speak": True},
        )
        self.group["rules"] = {MEMBER: {"view": False}}
        await self.save(revision=3)
        self.assertEqual((await self.request(MEMBER))["categories"], [])
        self.assertEqual(await self.layout.voice_for(self, MEMBER, "!net"), negative)

    async def allowed(self, sender, kind, key=None, room="!call", **content):
        event = SimpleNamespace(
            room_id=room,
            sender=sender,
            type=kind,
            content=content,
            is_state=lambda: key is not None,
            state_key=key,
            room_version=SimpleNamespace(updated_redaction_rules=True),
        )
        return await self.layout.check_event(self, event, self.rooms.get(room, {}))

    async def test_independent_child_before_parent_eviction(self):
        self.group["rules"] = {MEMBER: {"view": False}}
        self.group["channels"][1].update(
            synced=False, rules={MEMBER: {"view": True, "invite": True, "kick": True}}
        )
        await self.save()
        # Only the legacy manual child is joined. The parent is not listed.
        self.join("!call")
        self.assertTrue((await self.inspect(MEMBER, "!call"))["rights"]["view"])
        self.assertFalse((await self.inspect(MEMBER, "!net"))["rights"]["view"])
        self.assertFalse(await self.allowed(OWNER, "m.room.encrypted"))
        self.assertFalse(await self.allowed(MEMBER, "m.room.message"))
        self.assertFalse(
            await self.allowed(OWNER, "m.room.member", MEMBER, membership="invite")
        )
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="leave")
        )
        self.assertFalse(
            (await self.request(MEMBER, "voiceAccess", roomId="!call"))["connect"]
        )
        kick = await self.request(
            MEMBER, "voiceKick", roomId="!call", target="@peer:hf.test"
        )
        self.assertFalse(kick["allowed"])
        self.assertEqual(
            await self.db(self.layout.denied_members, "!call", [OWNER, MEMBER]),
            [MEMBER],
        )

        # A manual child invitation needs View, not listing or a parent join.
        self.group["rules"] = {MEMBER: {"send": False, "connect": False}}
        await self.save(revision=2)
        self.assertTrue(
            await self.allowed(OWNER, "m.room.member", MEMBER, membership="invite")
        )
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        self.assertTrue(await self.allowed(MEMBER, "m.room.encrypted"))
        self.assertTrue((await self.layout.voice_for(self, MEMBER, "!call"))["connect"])

    async def test_archive_overrides_acl_before_eviction_including_owner_traffic(self):
        call = self.group["channels"][1]
        call.update(synced=False, rules={MEMBER: {"invite": True, "manage": True}})
        self.join("!net")
        self.join("!call")
        await self.save()
        state = await self.request(
            action="layoutAccess", revision=2, published=[], archived=["!call"]
        )
        self.assertEqual(state["categories"], [self.group])
        self.assertEqual((await self.request(MEMBER))["categories"][0]["channels"], [])
        self.assertEqual(
            await self.db(self.layout.denied_members, "!call", [OWNER, MEMBER]),
            [MEMBER],
        )
        for actor in (OWNER, MEMBER):
            self.assertFalse(
                (await self.request(actor, "voiceAccess", roomId="!call"))["connect"]
            )
            for kind in (
                "m.room.message",
                "m.room.encrypted",
                "m.reaction",
                "example.custom",
            ):
                self.assertFalse(await self.allowed(actor, kind))
            self.assertFalse(await self.allowed(actor, "m.room.topic", "", topic="no"))
            self.assertFalse(
                await self.allowed(actor, "m.room.member", MEMBER, membership="invite")
            )
            self.assertTrue(
                await self.allowed(actor, "m.room.member", actor, membership="leave")
            )
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        for op in ("leave", "ban"):
            self.assertTrue(
                await self.allowed(OWNER, "m.room.member", MEMBER, membership=op)
            )
        restore = {
            "action": "layoutAccess",
            "revision": 3,
            "published": [],
            "archived": [],
        }
        for membership in ("join", "invite"):
            self.join("!call", membership)
            self.retry_evictions = False
            await self.request(status=412, **restore)
            self.assertTrue(self.retry_evictions)
            self.assertEqual(await self.request(), state)
            self.assertFalse(await self.allowed(OWNER, "m.room.message"))
        self.join("!call", "leave")
        room = self.rooms.pop("!call")
        await self.request(status=412, **restore)  # Empty state proves nothing.
        self.assertEqual(await self.request(), state)
        self.rooms["!call"] = room
        restored = await self.request(**restore)
        self.assertEqual(restored["categories"], [self.group])
        self.assertTrue(await self.allowed(MEMBER, "m.room.message"))

    async def test_unlisting_only_withdraws_the_original_pending_request(self):
        import hail_policy

        await self.save()  # Unlisted; View remains allowed.
        room = "!call"
        key = (self.layout.MEMBER, MEMBER)
        state = self.rooms[room]
        original = self.event({"membership": "invite", self.layout.REQUESTED: True})
        original.room_id, original.state_key, original.event_id = room, MEMBER, "$first"
        attempts = []

        async def withdraw(actor, target, rid, membership, content):
            # Change state *inside* the write, after any preflight reads.
            state[key] = replacement
            allowed = await self.allowed(
                actor, key[0], target, room=rid, **{**content, "membership": membership}
            )
            attempts.append((actor, target, rid, membership, allowed))
            if not allowed:
                raise PermissionError("state changed")
            self.join(rid, membership)
            return SimpleNamespace(event_id="$withdrawal")

        self.update_room_membership = withdraw
        for content in (
            {"membership": "invite"},
            {"membership": "join"},
            {"membership": "invite", self.layout.REQUESTED: True},
        ):
            with self.subTest(content=content):
                state[key] = original
                replacement = self.event(content)
                replacement.event_id = "$replacement"
                with self.assertRaises(RuntimeError):
                    await hail_policy.reconcile(self)
                self.assertEqual(attempts[-1], (OWNER, MEMBER, room, "leave", False))
                self.assertIs(state[key], replacement)
                self.assertTrue(self.retry_evictions)
                self.assertFalse(
                    await self.db(
                        self.layout.policy_eviction, room, MEMBER, "$withdrawal"
                    )
                )
                if not self.layout.requested_invite(replacement):
                    await hail_policy.reconcile(self)
                    self.assertFalse(self.retry_evictions)
                    self.assertIs(state[key], replacement)

        state[key] = replacement = original
        await hail_policy.reconcile(self)
        self.assertEqual(attempts[-1], (OWNER, MEMBER, room, "leave", True))
        self.assertEqual(state[key].content["membership"], "leave")
        self.assertFalse(self.retry_evictions)
        self.assertTrue(
            await self.db(self.layout.policy_eviction, room, MEMBER, "$withdrawal")
        )

    async def test_write_policy(self):
        self.group["rules"] = {MEMBER: {"send": False}}
        self.join("!call")
        await self.save()
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.encrypted", room="!unmanaged")
        )
        for kind in (
            "m.room.message",
            "m.room.encrypted",
            "m.reaction",
            "example.custom",
        ):
            self.assertFalse(await self.allowed(MEMBER, kind))
            self.assertTrue(await self.allowed(OWNER, kind))
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        for op in ("invite", "leave", "ban"):
            self.assertFalse(
                await self.allowed(MEMBER, "m.room.member", OWNER, membership=op)
            )
            self.assertTrue(
                await self.allowed(OWNER, "m.room.member", MEMBER, membership=op)
            )
        self.assertFalse(await self.allowed(MEMBER, "m.room.topic", "", topic="Test"))
        self.assertFalse(
            await self.allowed(OWNER, "m.room.join_rules", "", join_rule="public")
        )
        self.assertFalse(await self.allowed(OWNER, "org.hailfreq.operation", ""))
        self.group["rules"][MEMBER] = {"view": False}
        await self.save(revision=2)
        self.assertFalse(
            await self.allowed(OWNER, "m.room.encrypted"),
            "block delivery while a denied viewer is still joined",
        )
        self.assertFalse(
            await self.allowed(OWNER, "m.room.member", MEMBER, membership="invite")
        )
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="join")
        )
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.member", MEMBER, membership="leave")
        )
        self.assertTrue(
            await self.allowed(OWNER, "m.room.member", MEMBER, membership="leave")
        )
        self.assertFalse(await self.allowed(MEMBER, "m.room.message"))

    async def test_startup_reconciles_old_parent_denials_without_a_request(self):
        from unittest.mock import Mock

        self.group["rules"] = {"@everyone": {"view": False}}
        for child in self.group["channels"]:
            child.update(synced=False, rules={MEMBER: {"view": True}})
        await self.save()
        # Stale join and manual invitation left by a previous bridge version.
        self.join("!call")
        self.join("!chat:hf.test", "invite")
        api = Mock()
        api._hs.config.registration.enable_registration = False
        api.get_room_state = self.get_room_state

        async def evict(actor, target, room, membership, content):
            self.assertEqual((actor, target, membership), (OWNER, MEMBER, "leave"))
            self.join(room, membership)
            return SimpleNamespace(event_id="$leave")

        api.update_room_membership = evict
        service = Registration({"mode": "approval"}, api)
        service.db = self.db
        retry, _ = api.looping_background_call.call_args.args
        await retry()
        for room in ("!call", "!chat:hf.test"):
            self.assertEqual(
                self.rooms[room]["m.room.member", MEMBER].content["membership"], "leave"
            )
        self.assertFalse(service.retry_evictions)

    async def test_committed_finish_survives_failed_eviction(self):
        import json
        from io import BytesIO
        from unittest.mock import AsyncMock, Mock

        self.group["rules"] = {MEMBER: {"view": False}}
        await self.save()
        self.join("!call")

        api = Mock()
        hs = api._hs
        hs.config.registration.enable_registration = False
        hs.config.auth.password_pepper = ""
        hs.get_auth_handler().hash = AsyncMock(return_value="fixture")
        account = "@new:hf.test"
        register = hs.get_registration_handler().register_user = AsyncMock(
            return_value=account
        )
        api.check_username = AsyncMock()
        api.get_qualified_user_id.return_value = account
        issuer = await self.get_userinfo_by_id(OWNER)
        issuer.is_admin = True
        api.get_userinfo_by_id = AsyncMock(return_value=issuer)
        service = Registration({"mode": "approval"}, api)
        service.db = self.db
        retry, _ = api.looping_background_call.call_args.args
        await self.db(service.setup)
        settings = {
            "hours": 0,
            "limit": 1,
            "review": False,
            "role": "Guest",
            "rooms": [],
        }
        _, link = await self.db(links.issue, OWNER, settings, 0)
        _, claim = await service.enroll("new", "", "", link["code"])
        self.assertEqual(claim["state"], "approved")
        self.assertEqual(await self.db(ranks.assigned, account), set())

        attempts = []

        async def evict(actor, target, room, membership, content):
            attempts.append((actor, target, room, membership))
            if len(attempts) == 1:
                raise RuntimeError("temporary eviction failure")
            self.join(room, membership)

        api.get_room_state = self.get_room_state
        api.update_room_membership = evict
        body = {
            "action": "finish",
            "receipt": claim["receipt"],
            "password": "fixture only",
        }
        req = Mock(
            path=PATH.encode(), args={}, content=BytesIO(json.dumps(body).encode())
        )
        req.getHeader.side_effect = {"Content-Type": "application/json"}.get
        req.getClientAddress.return_value.host = "127.0.0.1"
        response = await service._async_render_POST(req)
        leave = (OWNER, MEMBER, "!call", "leave")
        self.assertEqual(attempts, [leave])
        self.assertEqual(await self.db(ranks.assigned, account), {"Guest"})
        self.assertEqual(
            response, (200, {"state": "created", "username": "new", "delivery": "none"})
        )
        self.assertTrue(service.ready and service.retry_evictions)
        self.assertFalse(await self.allowed(OWNER, "m.room.encrypted"))
        # Tick the registered background callback, without another HTTP request.
        await retry()
        self.assertEqual(attempts, [leave, leave])
        self.assertFalse(service.retry_evictions)
        self.assertTrue(await self.allowed(OWNER, "m.room.encrypted"))
        register.assert_awaited_once()

    async def test_redactions(self):
        self.conn.execute(
            "CREATE TABLE events (room_id TEXT,event_id TEXT,sender TEXT,state_key TEXT)"
        )
        self.conn.executemany(
            "INSERT INTO events VALUES ('!call',?,?,?)",
            [
                ("$mine", MEMBER, None),
                ("$theirs", OWNER, None),
                ("$critical", OWNER, ""),
            ],
        )
        self.join("!call")
        await self.save()
        self.assertTrue(await self.allowed(MEMBER, "m.room.redaction", redacts="$mine"))
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.redaction", redacts="$theirs")
        )
        self.group["rules"] = {MEMBER: {"moderate": True}}
        await self.save(revision=2)
        self.assertTrue(
            await self.allowed(MEMBER, "m.room.redaction", redacts="$theirs")
        )
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.redaction", redacts="$critical")
        )
        self.assertFalse(
            await self.allowed(MEMBER, "m.room.redaction", redacts="$unknown")
        )

    async def test_import_invite_is_not_moderation(self):
        self.group["rules"] = {"@everyone": {"invite": True}}
        await self.save()
        self.assertTrue((await self.inspect(MEMBER))["rights"]["invite"])
        self.assertFalse((await self.inspect(MEMBER))["rights"]["manage"])

    async def test_moderation_cannot_survive_role_demotion(self):
        import json

        _, _, roles = await self.db(ranks.policy)
        role = {**roles[0], "id": "staff", "name": "Staff", "permissions": ["audit"]}
        self.conn.execute(
            "INSERT INTO hail_member_roles VALUES (?,?,?)", (MEMBER, "staff", "manual")
        )
        self.conn.execute(
            "UPDATE hail_role_policy SET definitions=?", (json.dumps([role, *roles]),)
        )
        self.group["rules"] = {"staff": {"kick": True, "view": False}}
        await self.save()
        self.assertTrue((await self.inspect(MEMBER))["rights"]["kick"])
        role["permissions"] = []
        self.conn.execute(
            "UPDATE hail_role_policy SET definitions=?", (json.dumps([role, *roles]),)
        )
        self.assertFalse((await self.inspect(MEMBER))["rights"]["kick"])
        self.assertEqual(
            await self.db(self.layout.denied_members, "!call", [OWNER, MEMBER]),
            [MEMBER],
        )
        self.conn.execute(
            "UPDATE hail_role_policy SET definitions=?", (json.dumps(roles),)
        )
        self.assertFalse((await self.inspect(MEMBER))["rights"]["kick"])
        await self.save(400, revision=2)

    async def test_handoff_checks_former_owner_still_in_independent_child(self):
        import hail_policy

        self.group["rules"] = {"@everyone": {"view": False}, MEMBER: {"view": True}}
        self.group["channels"][1].update(synced=False)
        await self.save()
        self.conn.execute(
            "INSERT INTO hail_owner_offer VALUES (1,?,?,?,?)", (OWNER, OWNER, MEMBER, 1)
        )
        for rid, state in self.rooms.items():
            self.join(rid)
            state["m.room.power_levels", ""].content["users"][MEMBER] = 50
            if rid != "!call":
                state["m.room.member", OWNER] = self.event({"membership": "leave"})
        self.assertFalse(await hail_policy.handoff_ready(self, MEMBER))
        self.rooms["!call"]["m.room.member", OWNER] = self.event(
            {"membership": "leave"}
        )
        self.assertTrue(await hail_policy.handoff_ready(self, MEMBER))

    async def test_new_owner_can_restrict_existing_bindings(self):
        await self.save()
        self.conn.execute("UPDATE hail_role_policy SET owner=?", (MEMBER,))
        self.group["rules"] = {"@everyone": {"send": False}}
        await self.request(MEMBER, "layoutSave", revision=2, categories=[self.group])
        self.assertFalse(await self.allowed(OWNER, "m.room.message"))
        self.assertFalse((await self.request(OWNER))["owner"])

    async def test_reject_collisions_and_excess(self):
        await self.request(
            action="layoutSave", revision=1, categories=[self.group] * 51, status=400
        )
        chat = self.group["channels"][0]
        self.group["channels"] = [
            {**chat, "id": f"!{i}", "name": f"Room {i}"} for i in range(201)
        ]
        await self.save(400)
        self.group["channels"] = []
        self.rooms["!other"] = deepcopy(self.rooms["!net"])
        self.rooms["!other"]["m.room.name", ""].content["name"] = "NET"
        await self.request(
            action="layoutSave",
            revision=1,
            categories=[self.group, {**self.group, "id": "!other", "name": "NET"}],
            status=400,
        )
        self.rooms["!net:elsewhere"] = self.rooms["!net"]
        self.group["id"] = "!net:elsewhere"
        await self.save(403)

    async def test_no_state_message_or_priority_bypass(self):
        self.group["rules"] = {MEMBER: {"manage": True, "send": False}}
        self.join("!call")
        await self.save()
        self.assertTrue(await self.allowed(MEMBER, "m.room.topic", "", topic="Test"))
        self.assertFalse(await self.allowed(MEMBER, "m.room.encrypted", ""))
        self.assertFalse(await self.allowed(MEMBER, "m.room.message", ""))
        self.assertFalse(
            await self.allowed(OWNER, "org.hailfreq.net.priority", "", value=5)
        )
        self.assertTrue(
            await self.allowed(
                OWNER, "org.hailfreq.net.priority", "", room="!net", value=5
            )
        )
        self.assertFalse(
            await self.allowed(
                OWNER, "org.hailfreq.net.priority", "", room="!net", value="5"
            )
        )

    async def test_v12_new_child_and_owner_power(self):
        for room in self.rooms.values():
            room["m.room.create", ""].room_version.msc4289_creator_power_enabled = True
            room["m.room.power_levels", ""].content = {"users": {}}
        new = self.group["channels"].pop()
        await self.save()
        self.group["channels"].append(new)
        link = self.rooms["!net"].pop(("m.space.child", new["id"]))
        await self.save(403, revision=2)
        self.rooms["!net"]["m.space.child", new["id"]] = link
        self.assertEqual((await self.save(revision=2))["categories"], [self.group])

    async def test_unknown_binding_and_audit_failure(self):
        del self.rooms["!net"]["m.room.join_rules", ""]
        await self.save(403)
        self.rooms["!net"]["m.room.join_rules", ""] = self.event(
            {"join_rule": "invite"}
        )
        await self.save()
        self.conn.execute(
            "CREATE TRIGGER reject BEFORE INSERT ON hail_role_log BEGIN SELECT RAISE(ABORT,'blocked'); END"
        )
        self.group["rules"] = {MEMBER: {"send": False}}
        with self.assertRaises(sqlite3.IntegrityError):
            await self.save(revision=2)
        saved = await self.request()
        self.assertEqual(saved["revision"], 2)
        self.assertEqual(saved["categories"][0]["rules"], {})


class BoundaryProperties(unittest.TestCase):
    """Seeded synthetic inputs, no server, user accounts or network required."""

    def test_queue_limits_count_utf16_and_refuse_controls(self):
        from random import Random

        from hail_registration import queue_text

        rng = Random(7401)
        for limit in (64, 300):
            for _ in range(128):
                # Mix one- and two-unit characters on both sides of the UI limit.
                pairs = rng.randrange(limit // 2 + 1)
                singles = max(0, limit - 2 * pairs + rng.randint(-3, 3))
                line = "🚀" * pairs + "a" * singles
                self.assertEqual(queue_text(line, limit), 2 * pairs + singles <= limit)
                bad = rng.choice(("\n", "\x00", "\u200b", "\ud800"))
                self.assertFalse(queue_text(line[: limit // 3] + bad, limit))

    def test_role_permutations_cannot_elevate_or_override_a_member_deny(self):
        from random import Random

        import hail_layout as acl

        rng = Random(7402)
        roles = [
            {"id": key, "name": key, "permissions": []}
            for key in ("red", "blue", "Guest", "Recruit", "Member")
        ]
        ids = {role["id"] for role in roles}
        for _ in range(256):
            rng.shuffle(roles)
            right = rng.choice(sorted(acl.ELEVATED))
            rules = {
                role["id"]: {right: True, "connect": rng.choice((True, False))}
                for role in roles
            }
            rules[acl.EVERYONE] = {right: True, "connect": False}
            member = acl.resolve(OWNER, roles, ids, MEMBER, rules)["rights"]
            self.assertFalse(member[right])
            self.assertEqual(
                member["connect"], rules["red"]["connect"] or rules["blue"]["connect"]
            )
            rules[MEMBER] = {"connect": False}
            self.assertFalse(
                acl.resolve(OWNER, roles, ids, MEMBER, rules)["rights"]["connect"]
            )


if __name__ == "__main__":
    unittest.main()
