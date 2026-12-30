"""Owner import on disposable Synapse, with its normal createRoom limits."""

import secrets
import sys
import time
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from registration import call, homeserver, login, seed

MATRIX = "/_matrix/client/v3/"
ACTOR = "@owner:hf.test"
ADMIN_USER = "/_synapse/admin/v1/users/" + quote(ACTOR, safe="")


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

        def query(action, token=owner, expect=200, **fields):
            status, data = call(origin, {"action": action, **fields}, token)
            assert status == expect, (action, expect, status)
            return data

        def matrix(path, body=None, expect=200):
            status, data = call(origin, body, owner, MATRIX + path)
            assert status == expect, (path.split("/")[-1], expect, status)
            return data

        query(
            "roleEdit",
            admin,
            op="initialize",
            account=ACTOR,
            revision=query("roleState", admin)["revision"],
        )
        state = query("layoutState")
        assert state.get("importRooms") is True, "owner import unavailable"
        assert "importRooms" not in query("layoutState", admin)
        assert "importRooms" not in query("info", None)
        rev = state["revision"]
        request = {
            "revision": rev,
            "name": "Private",
            "kind": "category",
            "parentId": "",
        }
        query("layoutCreate", None, 401, **request)
        query("layoutCreate", admin, 403, **request)
        status, session = call(origin, {}, admin, ADMIN_USER + "/login")
        assert status == 200
        query("layoutCreate", session["access_token"], 403, **request)
        query("layoutCreate", expect=409, **{**request, "revision": rev - 1})
        for change in (
            {"name": ""},
            {"name": " padded"},
            {"name": "bad\u202ename"},
            {"name": "x" * 81},
            {"name": "🚀" * 41},
            {"name": []},
            {"kind": "room"},
            {"kind": "text"},
            {"parentId": "!bad"},
            {"revision": True},
            {"invite": ["@admin:hf.test"]},
            {"initial_state": []},
            {"creation_content": {"m.federate": True}},
        ):
            query("layoutCreate", expect=400, **{**request, **change})
        query("layoutCreate", expect=400, revision=rev, kind="category", name="Missing")
        assert matrix("joined_rooms")["joined_rooms"] == []
        print(
            "PASS: only the current owner, no impersonation, stale or malformed input"
        )

        # V11 allows an explicit creator level. A joined administrator of an
        # unmanaged net still must not use it if someone else created it.
        net = {
            "room_version": "11",
            "preset": "private_chat",
            "creation_content": {"type": "m.space", "m.federate": False},
            "initial_state": [
                {
                    "type": "m.room.encryption",
                    "state_key": "",
                    "content": {"algorithm": "m.megolm.v1.aes-sha2"},
                },
                {
                    "type": "org.hailfreq.net.priority",
                    "state_key": "",
                    "content": {"value": 1},
                },
            ],
        }
        status, other = call(
            origin,
            {
                **net,
                "invite": [ACTOR],
                "power_level_content_override": {
                    "users": {"@admin:hf.test": 100, ACTOR: 100}
                },
            },
            admin,
            MATRIX + "createRoom",
        )
        assert status == 200
        foreign = other["room_id"]
        matrix("join/" + quote(foreign, safe=""), {})
        query(
            "layoutCreate",
            expect=403,
            **{**request, "kind": "text", "parentId": foreign},
        )

        # Exhaust the actual owner's ordinary createRoom bucket, not a peer's.
        # Reserve one for a real link failure: even level 100 cannot send it.
        blocked = matrix(
            "createRoom",
            {
                **net,
                "power_level_content_override": {"events": {"m.space.child": 101}},
            },
        )["room_id"]
        ordinary = {
            matrix("createRoom", {"preset": "private_chat"})["room_id"]
            for _ in range(9)
        }
        assert matrix("createRoom", {}, 429)["errcode"] == "M_LIMIT_EXCEEDED"
        query(
            "layoutCreate",
            expect=403,
            **{**request, "kind": "voice", "parentId": next(iter(ordinary))},
        )
        ordinary.update((foreign, blocked))

        def create(name, kind, parent=""):
            response = query(
                "layoutCreate", revision=rev, kind=kind, name=name, parentId=parent
            )
            rid = response["roomId"]
            assert rid.startswith("!") and response == {
                "actor": ACTOR,
                "revision": rev,
                "roomId": rid,
                "parentId": parent,
            }
            return rid

        def events(rid):
            rows = matrix("rooms/" + quote(rid, safe="") + "/state")
            assert all(row["sender"] == ACTOR for row in rows)
            return {(row["type"], row["state_key"]): row["content"] for row in rows}

        def verify(rid, name, kind):
            room = events(rid)
            assert [key for event, key in room if event == "m.room.member"] == [ACTOR]
            assert room["m.room.member", ACTOR]["membership"] == "join"
            assert room["m.room.create", ""]["m.federate"] is False
            assert room["m.room.name", ""] == {"name": name}
            assert room["m.room.power_levels", ""]["invite"] == 50
            assert room["m.room.join_rules", ""]["join_rule"] == "invite"
            assert room["m.room.encryption", ""] == {
                "algorithm": "m.megolm.v1.aes-sha2"
            }
            assert room["m.room.history_visibility", ""] == {
                "history_visibility": "joined"
            }
            if kind == "category":
                assert room["m.room.create", ""]["type"] == "m.space"
                assert room["org.hailfreq.net.priority", ""] == {"value": 1}
                assert room["org.hailfreq.net.name", ""] == {"value": name}
                assert room["org.hailfreq.net.color", ""] == {"value": "#65C7DB"}
            else:
                assert "type" not in room["m.room.create", ""]
                assert room["org.hailfreq.channel.type", ""] == {
                    "value": "voice-room" if kind == "voice" else "text"
                }

        parent = create("Private", "category")
        query("layoutCreate", expect=429, **request)
        assert set(matrix("joined_rooms")["joined_rooms"]) == ordinary | {parent}
        verify(parent, "Private", "category")
        channels = []
        group = {"id": parent, "name": "Private", "rules": {}, "channels": channels}
        for index in range(11):
            time.sleep(1.1)
            name = f"Channel {index}"
            kind = "voice" if index % 2 else "text"
            rid = create(name, kind, parent)
            verify(rid, name, kind)
            channels.append(
                {"id": rid, "kind": kind, "name": name, "synced": True, "rules": {}}
            )
            # First a fresh parent, then a managed parent at the new revision.
            if index in (0, 10):
                saved = query("layoutSave", revision=rev, categories=[group])
                rev += 1
                assert saved["revision"] == rev and saved["importRooms"] is True
                assert saved["categories"] == [group] and query("layoutState") == saved
        links = events(parent)
        for channel in channels:
            assert links["m.space.child", channel["id"]] == {"via": ["hf.test"]}
        assert len({channel["id"] for channel in channels}) == 11
        assert matrix("createRoom", {}, 429)["errcode"] == "M_LIMIT_EXCEEDED"
        time.sleep(1.1)
        partial = query(
            "layoutCreate",
            expect=503,
            revision=rev,
            kind="text",
            name="Unlinked",
            parentId=blocked,
        )
        assert (
            partial["actor"] == ACTOR
            and partial["parentId"] == blocked
            and partial["revision"] == rev
        )
        verify(partial["roomId"], "Unlinked", "text")
        assert ("m.space.child", partial["roomId"]) not in events(blocked)
        assert query("layoutState") == saved
        assert call(origin, {}, admin, ADMIN_USER + "/shadow_ban")[0] == 200
        query("layoutCreate", expect=403, **{**request, "revision": rev})
        assert set(matrix("joined_rooms")["joined_rooms"]) == ordinary | {
            parent,
            partial["roomId"],
        } | {c["id"] for c in channels}
        print(
            "PASS: separate throttle, normal Matrix 429, 12 private encrypted rooms saved, owner links, link failure without replay, shadow ban"
        )


if __name__ == "__main__":
    test()
