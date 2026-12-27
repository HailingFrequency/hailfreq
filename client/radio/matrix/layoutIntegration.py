"""Disposable real Synapse: role ACL, managed channel writes and membership revocation."""

import http.client
import json
import secrets
import sys
from contextlib import closing
from pathlib import Path
from urllib.parse import quote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invitations import room
from registration import call, homeserver, login, seed


def test():
    if not __debug__:
        raise SystemExit("Assertions required")
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:

        def user(name, admin=False):
            return login(origin, name, seed(origin, secret, name, admin))[1][
                "access_token"
            ]

        owner = user("owner", True)
        peer = user("guest")
        officer = user("lead")

        def query(action, t=owner, expect=200, **body):
            status, result = call(origin, {"action": action, **body}, t)
            assert status == expect, (action, body.get("op"), expect, status)
            return result

        def edit(op, **body):
            return query(
                "roleEdit", op=op, revision=query("roleState")["revision"], **body
            )

        def save(groups, **kwargs):
            return query(
                "layoutSave",
                revision=query("roleState")["revision"],
                categories=groups,
                **kwargs,
            )

        def post(t, path, body, expect=200):
            status, data = call(origin, body, t, "/_matrix/client/v3/" + path)
            assert status == expect, (path.split("/")[-1], status, expect)
            return data

        def event(t, rid):
            with closing(
                http.client.HTTPConnection(
                    "127.0.0.1", urlsplit(origin).port, timeout=10
                )
            ) as c:
                c.request(
                    "PUT",
                    "/_matrix/client/v3/rooms/"
                    + quote(rid, safe="")
                    + "/send/m.room.encrypted/"
                    + secrets.token_hex(8),
                    json.dumps(
                        {
                            "algorithm": "m.megolm.v1.aes-sha2",
                            "ciphertext": "fixture-only",
                        }
                    ),
                    {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + t,
                    },
                )
                return c.getresponse().status

        def joined(t):
            return call(origin, None, t, path="/_matrix/client/v3/joined_rooms")[1][
                "joined_rooms"
            ]

        def internal(rid, actor="@guest:hf.test"):
            return call(
                origin,
                {"roomId": rid, "actor": actor},
                secret,
                path="/_hailfreq/voice-check",
            )

        assert query("info", None).get("layouts") is True
        query("layoutState", None, 401)
        edit("initialize", account="@owner:hf.test")
        edit("add", account="@guest:hf.test")
        edit("add", account="@lead:hf.test")
        role = {
            "name": "Pilot",
            "icon": "",
            "color": "#3399aa",
            "separate": False,
            "permissions": [],
        }
        rid = edit("create", role=role)["roles"][0]["id"]
        lead = edit(
            "create",
            role={**role, "name": "Officer", "permissions": ["assign", "roles"]},
        )["roles"][0]["id"]
        edit("set", account="@lead:hf.test", roles=[lead])
        edit("set", account="@guest:hf.test", roles=[rid])
        cat = room(origin, owner, "Hangar")
        child = room(origin, owner, "Dispatch", cat["id"])
        cid = child["id"]
        parent = cat["id"]
        group = {
            **cat,
            "rules": {"@everyone": {"view": False}, rid: {"view": True}},
            "channels": [{**child, "kind": "text", "synced": True, "rules": {}}],
        }
        assert query("layoutState")["categories"] == []
        saved = save([group])
        assert saved["categories"][0]["id"] == parent
        query("layoutSave", peer, 403, revision=saved["revision"], categories=[group])
        assert not query("layoutState", peer)["categories"]
        for roomid in [parent, cid]:
            post(
                owner,
                "rooms/" + quote(roomid, safe="") + "/invite",
                {"user_id": "@guest:hf.test"},
            )
            post(peer, "join/" + quote(roomid, safe=""), {})
        assert event(peer, cid) == 200
        assert not query("voiceKick", peer, roomId=parent, target="@owner:hf.test")[
            "allowed"
        ]
        assert query("voiceKick", owner, roomId=parent, target="@guest:hf.test")[
            "allowed"
        ]
        assert not query("voiceKick", peer, roomId=parent, target="@lead:hf.test")[
            "allowed"
        ]
        assert query("layoutState", peer)["categories"][0]["rules"] == {}
        for op, body in [
            ("set", {"account": "@guest:hf.test", "roles": []}),
            ("delete", {"id": rid}),
        ]:
            query(
                "roleEdit",
                officer,
                403,
                op=op,
                revision=query("roleState")["revision"],
                **body,
            )
        query(
            "roleEdit",
            owner,
            409,
            op="delete",
            id=rid,
            revision=query("roleState")["revision"],
        )
        group["rules"][rid]["send"] = False
        save([group])
        assert event(peer, cid) == 403
        print(
            "PASS: managed private encrypted channel, policy write denial, protected role references"
        )
        assert (
            call(
                origin,
                {"roomId": parent, "actor": "@guest:hf.test"},
                path="/_hailfreq/voice-check",
            )[0]
            == 403
        )
        for invalid in (
            "not-a-user-id",
            "@:hf.test",
            "@guest:elsewhere.test",
            "@unknown:hf.test",
            "@a\n:hf.test",
        ):
            assert internal(parent, invalid)[0] == 403, (
                "invalid local actor must be denied, not a service failure"
            )
        assert internal(parent)[0] == 200
        print("PASS: voice guard denies invalid, absent and non-local actors")
        edit("set", account="@guest:hf.test", roles=[])
        assert not set(joined(peer)).intersection([parent, cid]), (
            "revoked viewer remained joined"
        )
        assert not internal(parent)[1]["connect"]
        assert event(peer, cid) == 403
        assert not query("layoutState", peer)["categories"]
        print("PASS: lost View removes actual Matrix membership and live voice access")
        # Matrix creator power is deliberately NOT transferred with app ownership.
        # The room must stay private even when the successor never joined it.
        edit("proposeOwner", account="@lead:hf.test")
        query(
            "roleEdit",
            officer,
            412,
            op="acceptOwner",
            confirmOwner="@owner:hf.test",
            revision=query("roleState", officer)["revision"],
        )
        assert not query("roleState", officer)["owner"]
        assert query("roleState", owner)["owner"]
        assert {parent, cid} <= set(joined(owner))
        assert not set(joined(officer)).intersection([parent, cid])
        assert event(owner, cid) == 200
        print(
            "PASS: blocked unsafe handoff before committing, no new powers or enrollment"
        )


if __name__ == "__main__":
    test()
