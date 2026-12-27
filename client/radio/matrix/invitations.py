"""Isolated invitation exercises. No real users or external services."""

import concurrent.futures
import json
import secrets
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from registration import call, homeserver, login, seed


def room(origin, admin, name, parent=None, version=None):
    initial = [
        {
            "type": "m.room.encryption",
            "state_key": "",
            "content": {"algorithm": "m.megolm.v1.aes-sha2"},
        },
        {
            "type": "org.hailfreq.channel.type"
            if parent
            else "org.hailfreq.net.priority",
            "state_key": "",
            "content": {"value": "text" if parent else 1},
        },
    ]
    payload = {
        "name": name,
        "preset": "private_chat",
        "power_level_content_override": {"invite": 50},
        "initial_state": initial,
    }
    if version:
        payload["room_version"] = version
    if not parent:
        payload["creation_content"] = {"type": "m.space"}
    code, data = call(origin, payload, admin, "/_matrix/client/v3/createRoom")
    if code != 200:
        raise RuntimeError("test room failed")
    rid = data["room_id"]
    if parent:
        import http.client
        from urllib.parse import urlsplit

        conn = http.client.HTTPConnection("127.0.0.1", urlsplit(origin).port, timeout=8)
        try:
            conn.request(
                "PUT",
                f"/_matrix/client/v3/rooms/{quote(parent, safe='')}/state/m.space.child/{quote(rid, safe='')}",
                json.dumps({"via": ["hf.test"]}),
                {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + admin,
                },
            )
            if conn.getresponse().status != 200:
                raise RuntimeError("link failed")
        finally:
            conn.close()
    return {"id": rid, "name": name}


def test():
    if not __debug__:
        raise SystemExit("Assertions required")
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:
        admin = login(origin, "owner", seed(origin, secret, "owner"))[1]["access_token"]
        other = login(origin, "rook", seed(origin, secret, "rook", False))[1][
            "access_token"
        ]

        def check(action, status=200, t=None, **kw):
            code, res = call(origin, {"action": action, **kw}, t)
            assert status == code, (action, status, code)
            return res

        options = {
            "hours": 24,
            "limit": 1,
            "review": True,
            "role": "Recruit",
            "rooms": [],
        }
        check("issue", 401, **options)
        check("issue", 403, other, **options)
        check("issue", 400, admin, **{**options, "role": "Administrator"})
        x = check("issue", 200, admin, **options)
        code = x["code"]
        assert code not in json.dumps(check("links", 200, admin))
        assert check("preview", code=code)["issuer"] == "@owner:hf.test"
        assert check("preview", code=code)["used"] == 0

        def reserve(username):
            return call(
                origin, {"action": "apply", "username": username, "invite": code}
            )

        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = list(pool.map(reserve, ["vector", "nova"]))
        assert sorted(k for k, _ in results) == [200, 410]
        request = next(b for k, b in results if k == 200)
        assert request["state"] == "pending"
        check("preview", 410, code=code)
        pending = check("queue", 200, admin)["requests"][0]
        assert pending["source"]["id"] == x["id"] and code not in json.dumps(pending)
        check("revoke", 403, other, id=x["id"])
        check("revoke", 200, admin, id=x["id"])
        assert check("status", receipt=request["receipt"])["state"] == "denied"
        check("decide", 409, admin, id=request["id"], decision="approve")
        print(
            "PASS: scoped issuance, previews, simultaneous last-use claims, no code in listings, revocation"
        )
        root = room(origin, admin, "General")
        text = room(origin, admin, "general", root["id"])
        options.update({"hours": 0, "limit": 0, "review": False, "rooms": [root, text]})
        check("issue", 403, admin, **{**options, "rooms": [text]})
        direct = check("issue", 200, admin, **options)
        app = check("apply", username="bravo", invite=direct["code"])
        assert app["state"] == "approved"
        pwd = secrets.token_urlsafe(24)
        assert (
            check("finish", receipt=app["receipt"], password=pwd)["state"] == "created"
        )
        user = login(origin, "bravo", pwd)[1]["access_token"]
        rooms = call(origin, None, user, "/_matrix/client/v3/sync?timeout=0")[1][
            "rooms"
        ]
        assert not rooms.get("join") and set(rooms["invite"]) == {
            root["id"],
            text["id"],
        }
        assert check("mine", 200, user)["roles"] == ["Recruit"]
        check("queue", 403, user)
        check("redeem", 409, user, code=direct["code"])
        check("revoke", 200, admin, id=direct["id"])
        check("preview", 410, code=direct["code"])
        print(
            "PASS: immediate account, starting role, encrypted net and child invited without joining or admin"
        )
        existing = check(
            "issue", 200, admin, **{**options, "review": True, "role": "Member"}
        )
        check("redeem", 401, code=existing["code"])
        check("redeem", 400, other, code=existing["code"], username="owner")
        claim = check("redeem", 200, other, code=existing["code"])
        assert claim["state"] == "pending"
        assert check("mine", 200, other)["roles"] == []
        item = check("queue", 200, admin)["requests"][0]
        assert item["existing"] and item["username"] == "rook"
        assert (
            claim["id"]
            == item["id"]
            == check("mine", 200, other)["claims"][0]["requestId"]
        )
        check("decide", 200, admin, id=item["id"], decision="approve")
        assert check("mine", 200, other)["roles"] == ["Member"]
        assert check("links", 200, admin)["links"][0]["used"] == 1
        assert check("mine", 200, user)["roles"] == ["Recruit"]
        print(
            "PASS: authenticated existing-account review, no duplicate use, isolated role assignments"
        )

    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:
        admin = login(origin, "owner", seed(origin, secret, "owner"))[1]["access_token"]
        shared = check(
            "issue", 200, admin, hours=1, limit=0, review=True, role="Guest", rooms=[]
        )
        ids = set()
        for name in ("x", "9pilot", "a" * 65, "legacy=user"):
            member = login(origin, name, seed(origin, secret, name, False))[1][
                "access_token"
            ]
            check("apply", 400, username=name)
            receipt = check("redeem", 200, member, code=shared["code"])
            item = check("queue", 200, admin)["requests"][0]
            assert item["existing"] and item["username"] == name
            ref = check("mine", 200, member)["claims"][0]["requestId"]
            assert ref == item["id"] == receipt["id"] and ref not in ids
            ids.add(ref)
            check("decide", 200, admin, id=ref, decision="approve")
            assert check("mine", 200, member)["roles"] == ["Guest"]
        print(
            "PASS: existing local identities preserved, distinct references match admin review"
        )

    secret = secrets.token_urlsafe(32)
    with (
        tempfile.TemporaryDirectory() as scratch,
        patch.object(tempfile, "tempdir", scratch),
        homeserver(secret) as origin,
    ):
        admin = login(origin, "owner", seed(origin, secret, "owner"))[1]["access_token"]
        settings = {
            "hours": 1,
            "limit": 1,
            "review": False,
            "role": "Guest",
            "rooms": [],
        }
        one = check("issue", 200, admin, **settings)
        app = check("apply", username="delta", invite=one["code"])
        check("revoke", 200, admin, id=one["id"])
        check("finish", 409, receipt=app["receipt"], password=secrets.token_urlsafe(20))
        exp = check("issue", 200, admin, **settings)
        request = check("apply", username="echo", invite=exp["code"])
        assert request["expires"] == check("links", 200, admin)["links"][0]["expires"]
        unused = check("issue", 200, admin, **settings)
        (database,) = Path(scratch).glob("hf-synapse-*/homeserver.db")
        with closing(sqlite3.connect(database)) as db:
            db.execute("UPDATE hail_links SET expires=1 WHERE id=?", (unused["id"],))
            db.execute(
                "UPDATE hail_applications SET until_ms=at_ms-1 WHERE id=?",
                (request["id"],),
            )
            db.commit()
        check("preview", 410, code=unused["code"])
        check("apply", 410, username="foxtrot", invite=unused["code"])
        assert check("status", receipt=request["receipt"])["state"] == "expired"
        print(
            "PASS: revoked preapproval blocked, expired links refused, original deadline caps activation"
        )
        # The issue list must retain a way to revoke reserved but unactivated invitations.
        reserve = check("issue", 200, admin, **settings)
        check("apply", username="hold", invite=reserve["code"])
        with closing(sqlite3.connect(database)) as db:
            db.executemany(
                "INSERT INTO hail_links VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (
                        secrets.token_hex(16),
                        secrets.token_hex(32),
                        "@owner:hf.test",
                        3000000000000 + j,
                        0,
                        1,
                        1,
                        1,
                        "",
                        "[]",
                        1,
                    )
                    for j in range(220)
                ],
            )
            db.commit()
        assert reserve["id"] in [
            x["id"] for x in check("links", 200, admin)["links"]
        ], "active reservation hidden by old links"
        print("PASS: reserved single-use links stay revocable amid historical links")

    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:
        from http.client import HTTPConnection
        from urllib.parse import urlsplit

        admin = login(origin, "owner", seed(origin, secret, "owner"))[1]["access_token"]
        old = room(origin, admin, "Former", version="11")
        old_settings = {**settings, "rooms": [old]}
        offered = check("issue", 200, admin, **old_settings)
        path = (
            "/_matrix/client/v3/rooms/"
            + quote(old["id"], safe="")
            + "/state/m.room.power_levels"
        )
        powers = call(origin, None, admin, path)[1]
        powers["users"]["@owner:hf.test"] = 0
        with closing(
            HTTPConnection("127.0.0.1", urlsplit(origin).port, timeout=8)
        ) as conn:
            conn.request(
                "PUT",
                path,
                json.dumps(powers),
                {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + admin,
                },
            )
            assert conn.getresponse().status == 200
        check("issue", 403, admin, **old_settings)
        check("preview", 410, code=offered["code"])
        check("apply", 410, username="delta", invite=offered["code"])
        print("PASS: demoted room creator cannot issue or activate stale room offers")


if __name__ == "__main__":
    test()
