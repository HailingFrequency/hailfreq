"""Channel directory, explicit invitation and archive on disposable Synapse."""

import http.client
import json
import secrets
import sys
from pathlib import Path
from urllib.parse import quote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invitations import room
from registration import PATH, call, homeserver, login, seed

OWNER = "@owner:hf.test"
MEMBER = "@pilot:hf.test"
EMPTY = {"published": [], "archived": []}


def test():
    if not __debug__:
        raise SystemExit("Assertions required")
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:

        def user(name, admin=False):
            return login(origin, name, seed(origin, secret, name, admin))[1][
                "access_token"
            ]

        admin = user("admin", True)
        owner = user("owner")
        pilot = user("pilot")
        account = MEMBER

        def query(action, token=owner, expect=200, **fields):
            status, data = call(origin, {"action": action, **fields}, token)
            assert status == expect, (action, expect, status)
            return data

        def session(actor):
            path = "/_synapse/admin/v1/users/" + quote(actor, safe="")
            status, data = call(origin, {}, admin, path + "/login")
            assert status == 200
            return data["access_token"]

        def edit(op, token=owner, **fields):
            return query(
                "roleEdit",
                token,
                op=op,
                revision=query("roleState", token)["revision"],
                **fields,
            )

        def send(path, data, token, method="POST"):
            conn = http.client.HTTPConnection(
                "127.0.0.1", urlsplit(origin).port, timeout=10
            )
            try:
                conn.request(
                    method,
                    path,
                    data,
                    {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + token,
                    },
                )
                return conn.getresponse().status
            finally:
                conn.close()

        assert query("layoutState", admin)["channelAccess"] == EMPTY
        edit("initialize", admin, account=OWNER)
        assert query("layoutState", owner)["channelAccess"] == EMPTY
        edit("add", account=account)
        cat = room(origin, owner, "Hangar", version="11")
        parent = cat["id"]
        child = room(origin, owner, "Dispatch", parent, "11")
        cid = child["id"]
        group = {
            **cat,
            "rules": {},
            "channels": [{**child, "kind": "text", "synced": True, "rules": {}}],
        }
        state = query(
            "layoutSave", revision=query("layoutState")["revision"], categories=[group]
        )
        assert state.get("channelAccess") == EMPTY, "must default to private"
        rev = state["revision"]
        change = {"revision": rev, "published": [parent, cid], "archived": []}
        query("layoutAccess", None, 401, **change)
        for unauthorized in (pilot, admin, session(OWNER)):
            query("layoutAccess", unauthorized, 403, **change)
        # An impersonated owner must not be able to enroll a new requester either.
        query(
            "roleEdit",
            session(OWNER),
            403,
            revision=rev,
            op="add",
            account="@admin:hf.test",
        )
        large = json.dumps({"action": "layoutAccess", **change}) + " " * 9000
        assert send(PATH, large.ljust(1048577), owner) == 413
        assert send(PATH, large, owner) == 200
        saved = query("layoutState")
        assert saved == query("layoutState") and saved["revision"] == rev + 1
        assert saved["channelAccess"] == {"published": [parent, cid], "archived": []}
        assert query("layoutState", pilot)["channelAccess"] == EMPTY
        query("layoutAccess", expect=409, **change)
        print(
            "PASS: private by default, only current owner can publish with fresh revision"
        )

        def matrix(token, path, data=None, expect=200):
            status, result = call(origin, data, token, "/_matrix/client/v3/" + path)
            assert status == expect, (path.split("/")[-1], expect, status)
            return result

        def action(rid, verb, token=owner, expect=200):
            return matrix(
                token,
                "rooms/" + quote(rid, safe="") + "/" + verb,
                {} if verb in ("join", "leave") else {"user_id": account},
                expect,
            )

        def membership(rid):
            state = matrix(owner, "rooms/" + quote(rid, safe="") + "/state")
            for row in state:
                if row["type"] == "m.room.member" and row["state_key"] == account:
                    return row["content"]["membership"], row["sender"], row["event_id"]
            return None

        def joined():
            return set(matrix(pilot, "joined_rooms")["joined_rooms"])

        def directory(expected):
            result = query("layoutDirectory", pilot)
            assert result == {
                "actor": account,
                "revision": query("layoutState")["revision"],
                "categories": expected,
            }
            return result["revision"]

        def request(rid, expect=200, token=None, revision=None, **fields):
            if token is None:
                token = pilot
            if revision is None:
                revision = query("layoutState")["revision"]
            result = query(
                "layoutRequest", token, expect, revision=revision, roomId=rid, **fields
            )
            if expect == 200:
                assert result == {"actor": account, "revision": revision, "roomId": rid}

        def publish(published, archived=None):
            return query(
                "layoutAccess",
                revision=query("layoutState")["revision"],
                published=published,
                archived=archived or [],
            )

        def save():
            return query(
                "layoutSave",
                revision=query("layoutState")["revision"],
                categories=[group],
            )

        listing = [{**cat, "channels": [{**child, "kind": "text"}]}]
        parent_only = [{**cat, "channels": []}]
        query("layoutDirectory", None, 401)
        query("layoutDirectory", admin, 403)
        query("layoutDirectory", pilot, 400, actor=OWNER)
        assert query("layoutDirectory")["categories"] == listing
        fresh = directory(listing)
        request(parent, 403, admin)
        request(parent, 403, session(account))
        request(parent, 400, target=OWNER)
        request(parent, 400, revision=True)
        request(parent, 409, revision=rev)
        request("!unknown:hf.test", 403)
        request(cid, 403)
        publish([])
        directory([])
        request(parent, 409, revision=fresh)
        request(parent, 403)
        publish([parent])
        directory(parent_only)
        request(cid, 403)
        publish([parent, cid])
        group["rules"] = {account: {"view": False}}
        group["channels"][0].update(synced=False, rules={account: {"view": True}})
        save()
        directory([])
        request(parent, 403)
        request(cid, 403)
        group["rules"] = {}
        group["channels"][0]["rules"][account]["view"] = False
        save()
        directory(parent_only)
        assert not joined() and membership(parent) is None and membership(cid) is None
        print(
            "PASS: roster, revision, actor, allowlist and both View checks; no automatic invites"
        )

        request(parent)
        invite = membership(parent)
        assert invite[:2] == ("invite", OWNER) and not joined()
        request(parent)
        assert membership(parent) == invite
        request(cid, 403)
        action(parent, "join", pilot)
        request(parent)
        request(cid, 403)
        group["channels"][0]["rules"][account]["view"] = True
        save()
        directory(listing)
        request(cid)
        assert membership(cid)[:2] == ("invite", OWNER) and joined() == {parent}
        action(cid, "join", pilot)
        request(cid)
        assert joined() == {parent, cid}
        print(
            "PASS: owner invite only, parent first, idempotent pending and joined requests"
        )

        def put(rid, path, data, token=owner):
            return send(
                "/_matrix/client/v3/rooms/" + quote(rid, safe="") + "/" + path,
                json.dumps(data),
                token,
                "PUT",
            )

        def message(token):
            return put(
                cid,
                "send/m.room.encrypted/" + secrets.token_hex(8),
                {"algorithm": "m.megolm.v1.aes-sha2", "ciphertext": "fixture-only"},
                token,
            )

        def voice(actor):
            status, body = call(
                origin,
                {"roomId": cid, "actor": actor},
                secret,
                path="/_hailfreq/voice-check",
            )
            assert status == 200 and body["managed"]
            return body["connect"]

        assert message(pilot) == 200 and voice(account)
        before = query("layoutState")
        archived = publish([parent], [cid])
        assert archived["categories"] == before["categories"]
        assert archived["channelAccess"] == {"published": [parent], "archived": [cid]}
        directory(parent_only)
        assert joined() == {parent} and membership(cid)[:2] == ("leave", OWNER)
        assert query("layoutState", pilot)["categories"][0]["channels"] == []
        request(cid, 403)
        action(cid, "invite", expect=403)
        assert message(owner) == message(pilot) == 403
        assert not voice(OWNER) and not voice(account)
        assert save()["channelAccess"] == archived["channelAccess"]
        proposal = edit("proposeOwner", account=account)
        query(
            "roleEdit",
            pilot,
            412,
            op="acceptOwner",
            confirmOwner=OWNER,
            revision=proposal["revision"],
        )
        assert (
            query("layoutState")["owner"] and not query("layoutState", pilot)["owner"]
        )
        edit("cancelOwner")
        restored = publish([parent])
        assert restored["categories"] == before["categories"]
        assert joined() == {parent} and message(owner) == 200 and voice(OWNER)
        request(cid, 403)
        publish([parent, cid])
        assert joined() == {parent} and membership(cid)[0] == "leave"
        directory(listing)
        request(cid)
        pending = membership(cid)
        assert pending[0] == "invite"
        # Exercise the actual Synapse state predicate with a stale event ID.
        assert (
            put(
                cid,
                "state/m.room.member/" + quote(account, safe=""),
                {
                    "membership": "leave",
                    "org.hailfreq.channel.withdraw_request": invite[2],
                },
            )
            == 403
        )
        assert membership(cid) == pending
        publish([parent])
        assert membership(cid)[0] == "leave", "unpublished request invite still active"
        action(cid, "join", pilot, 403)
        publish([parent, cid])
        print(
            "PASS: encrypted traffic, membership, voice and pending requests revoked; restore preserves ACL without rejoin"
        )

        role = edit(
            "create",
            role={
                "name": "Pilot",
                "icon": "",
                "color": "#3399aa",
                "separate": False,
                "permissions": [],
            },
        )["roles"][0]["id"]
        edit("set", account=account, roles=[role])
        group["channels"][0]["rules"] = {
            "@everyone": {"view": False},
            role: {"view": True},
        }
        save()
        request(cid)
        action(cid, "join", pilot)
        previous = directory(listing)
        edit("set", account=account, roles=[])
        assert joined() == {parent} and not voice(account) and message(pilot) == 403
        directory(parent_only)
        request(cid, 409, revision=previous)
        request(cid, 403)
        edit("set", account=account, roles=[role])
        assert membership(cid)[0] == "leave"
        directory(listing)
        request(cid, 429)  # Real Synapse per-recipient invite burst is five.
        assert membership(cid)[0] == "leave"
        pilot, account = user("scout"), "@scout:hf.test"
        edit("add", account=account)
        edit("set", account=account, roles=[role])
        request(parent)
        action(parent, "join", pilot)
        request(cid)
        action(parent, "leave", pilot)
        action(cid, "join", pilot, 403)
        request(cid, 403)
        request(parent)
        action(parent, "join", pilot)
        request(cid)
        action(cid, "join", pilot)
        action(cid, "leave", pilot)
        directory(listing)
        request(cid)
        action(cid, "join", pilot)
        action(cid, "kick")
        directory(parent_only)
        request(cid, 403)
        action(cid, "ban")
        directory(parent_only)
        request(cid, 403)
        action(parent, "kick")
        directory([])
        request(parent, 403)
        action(parent, "ban")
        directory([])
        request(parent, 403)
        print(
            "PASS: role loss removes membership; self-leave permits request but parent/child kicks and bans do not"
        )

        # Equal Matrix power makes the owner's eviction fail, even though
        # archiving already committed. Test a join and a pending manual invite.
        rules = group["channels"][0]["rules"]
        group["channels"][0]["rules"] = {"@deck:hf.test": {"invite": True}}
        pilot, account = user("deck"), "@deck:hf.test"
        save()
        action(cid, "invite")
        action(cid, "join", pilot)
        account = "@admin:hf.test"
        power = matrix(
            owner, "rooms/" + quote(cid, safe="") + "/state/m.room.power_levels"
        )
        power["users"].update({"@deck:hf.test": 100, account: 100})
        assert put(cid, "state/m.room.power_levels", power) == 200
        action(cid, "invite", pilot)
        query(
            "layoutAccess",
            expect=503,
            revision=query("layoutState")["revision"],
            published=[parent],
            archived=[cid],
        )
        frozen = query("layoutState")
        assert frozen["channelAccess"]["archived"] == [cid]
        assert (
            membership(cid)[0] == "invite" and cid in joined() and message(pilot) == 403
        )
        for token in (pilot, admin):
            query(
                "layoutAccess",
                expect=412,
                revision=frozen["revision"],
                published=[parent, cid],
                archived=[],
            )
            assert query("layoutState") == frozen and message(owner) == 403
            action(cid, "leave", token)
        publish([parent, cid])
        assert membership(cid)[0] == "leave" and message(pilot) == 403
        assert message(owner) == 200
        print("PASS: failed eviction keeps archive until both join and invite are gone")

        group["channels"][0]["rules"] = rules
        save()
        account = "@deck:hf.test"
        edit("add", account=account)
        directory(parent_only)
        power_path = "rooms/" + quote(parent, safe="") + "/state/m.room.power_levels"
        power = matrix(owner, power_path)
        power["users"][OWNER] = 49
        assert put(parent, "state/m.room.power_levels", power) == 200
        directory([])
        request(parent, 403)
        assert membership(parent) is None
        path = "/_synapse/admin/v1/users/" + quote(OWNER, safe="") + "/shadow_ban"
        assert call(origin, {}, admin, path)[0] == 200
        query("layoutDirectory", pilot, 403)
        request(parent, 403, revision=query("layoutState", pilot)["revision"])
        assert membership(parent) is None
        print(
            "PASS: lost Matrix invitation authority and inactive community owner fail closed"
        )


def test_parent_role():
    if not __debug__:
        raise SystemExit("Assertions required")
    # Fresh invite buckets: exercise a full re-grant, not just a listing.
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:

        def user(name, admin=False):
            return login(origin, name, seed(origin, secret, name, admin))[1][
                "access_token"
            ]

        owner = user("owner", True)
        pilot = user("pilot")

        def query(action, token=owner, expect=200, **fields):
            status, data = call(origin, {"action": action, **fields}, token)
            assert status == expect, (action, expect, status)
            return data

        def change(action="roleEdit", **fields):
            return query(action, revision=query("roleState")["revision"], **fields)

        def matrix(token, path, data=None, expect=200):
            status, result = call(origin, data, token, "/_matrix/client/v3/" + path)
            assert status == expect, (path.split("/")[-1], expect, status)
            return result

        def joined():
            return set(matrix(pilot, "joined_rooms")["joined_rooms"])

        change(op="initialize", account=OWNER)
        change(op="add", account=MEMBER)
        role = change(
            op="create",
            role={
                "name": "Pilot",
                "icon": "",
                "color": "#3399aa",
                "separate": False,
                "permissions": [],
            },
        )["roles"][0]["id"]
        cat = room(origin, owner, "Hangar")
        parent = cat["id"]
        child = room(origin, owner, "Dispatch", parent)
        cid = child["id"]
        group = {
            **cat,
            "rules": {
                "@everyone": {"view": False, "connect": False},
                role: {"view": True},
            },
            "channels": [
                {
                    **child,
                    "kind": "text",
                    "synced": False,
                    "rules": {"@everyone": {"view": False}, MEMBER: {"view": True}},
                }
            ],
        }
        change("layoutSave", categories=[group])
        change("layoutAccess", published=[parent, cid], archived=[])
        listing = [{**cat, "channels": [{**child, "kind": "text"}]}]

        def traffic(allowed):
            matrix(
                pilot,
                "rooms/" + quote(cid, safe="") + "/send/m.room.encrypted",
                {"algorithm": "m.megolm.v1.aes-sha2", "ciphertext": "fixture-only"},
                200 if allowed else 403,
            )
            status, check = call(
                origin,
                {"roomId": cid, "actor": MEMBER},
                secret,
                "/_hailfreq/voice-check",
            )
            assert status == 200 and check["managed"] and check["connect"] is allowed
            assert query("voiceAccess", pilot, roomId=cid)["connect"] is allowed

        def grant():
            revision = change(op="set", account=MEMBER, roles=[role])["revision"]
            assert query("layoutDirectory", pilot)["categories"] == listing
            assert not joined()
            for rid in (parent, cid):
                query("layoutRequest", pilot, roomId=rid, revision=revision)
                assert rid not in joined()
                matrix(pilot, "join/" + quote(rid, safe=""), {})
            assert joined() == {parent, cid}
            traffic(True)
            assert not query("voiceAccess", pilot, roomId=parent)["connect"]

        assert not query("layoutDirectory", pilot)["categories"]
        grant()
        revision = change(op="set", account=MEMBER, roles=["Member"])["revision"]
        assert not query("layoutDirectory", pilot)["categories"]
        assert not joined(), "independent child survived parent role loss"
        traffic(False)
        query("layoutRequest", pilot, 403, roomId=cid, revision=revision)
        matrix(
            owner, "rooms/" + quote(cid, safe="") + "/invite", {"user_id": MEMBER}, 403
        )
        matrix(pilot, "join/" + quote(cid, safe=""), {}, 403)
        grant()
        change("layoutAccess", published=[], archived=[])
        assert not query("layoutDirectory", pilot)["categories"]
        assert joined() == {parent, cid}
        traffic(True)
        print(
            "PASS: parent role gates independent channel access through removal and re-grant"
        )


if __name__ == "__main__":
    test()
    test_parent_role()
