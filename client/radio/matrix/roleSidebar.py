"""Role-filtered sidebar snapshots against a disposable Synapse service."""

import hashlib
import hmac
import json
import secrets
import sys
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server" / "bridge"))
from hail_registration import SidebarBudget
from invitations import room
from registration import call, homeserver, login, seed


def polling_user(origin, secret, name):
    # Request a session at bootstrap, leaving Synapse's login burst limit intact.
    path = "/_synapse/admin/v1/register"
    nonce = call(origin, None, path=path)[1]["nonce"]
    password = secrets.token_urlsafe(25)
    message = f"{nonce}\0{name}\0{password}\0notadmin".encode()
    status, data = call(
        origin,
        {
            "nonce": nonce,
            "username": name,
            "password": password,
            "admin": False,
            "mac": hmac.new(secret.encode(), message, hashlib.sha1).hexdigest(),
        },
        path=path,
    )
    assert status == 200, status
    return data["user_id"], data["access_token"]


def test():
    if not __debug__:
        raise SystemExit("Assertions required")
    budget = SidebarBudget(0)
    for _ in range(90):
        assert budget.reserve("unverified")
    assert not budget.reserve("unverified")
    for i in range(1200 - 90):
        assert budget.reserve("proxy")
        assert budget.authenticated("proxy", f"@watch{i}:hf.test", True)
    assert not budget.reserve("another-proxy")
    print("PASS: unverified requests limited per IP and all attempts capped globally")

    budget = SidebarBudget(1)
    for probe, limit in [(True, 24), (False, 12)]:
        for i in range(limit + 1):
            ip = f"proxy{i}"
            assert budget.reserve(ip)
            assert budget.authenticated(ip, "@watch:hf.test", probe) == (i < limit)

    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:

        def user(name, admin=False):
            return login(origin, name, seed(origin, secret, name, admin))[1][
                "access_token"
            ]

        owner = user("chief", True)
        pilot = user("pilot")
        visitor = user("visitor", True)
        account = "@pilot:hf.test"

        def query(action, token=owner, expect=200, **fields):
            status, data = call(origin, {"action": action, **fields}, token)
            assert status == expect, (action, expect, status)
            return data

        def edit(op, **fields):
            return query(
                "roleEdit", op=op, revision=query("roleState")["revision"], **fields
            )

        query("layoutSidebar", None, 401)
        assert query("info", None)["roleSidebar"] is True
        edit("initialize", account="@chief:hf.test")
        edit("add", account=account)
        edit("set", account=account, roles=["Member"])
        rid = edit(
            "create",
            role={
                "name": "Crew",
                "icon": "",
                "separate": False,
                "permissions": [],
                "color": "#884422",
            },
        )["roles"][0]["id"]
        cat = room(origin, owner, "Station")
        public = room(origin, owner, "common", cat["id"])
        private = room(origin, owner, "crew-only", cat["id"])
        quiet = room(origin, owner, "unlisted", cat["id"])
        locked = room(origin, owner, "Vault")
        deny = {"@everyone": {"view": False}, rid: {"view": True}}
        group = {
            **cat,
            "rules": {},
            "channels": [
                {**private, "kind": "text", "synced": False, "rules": deny},
                {**public, "kind": "text", "synced": True, "rules": {}},
                {**quiet, "kind": "text", "synced": True, "rules": {}},
            ],
        }
        groups = [group, {**locked, "rules": deny, "channels": []}]

        def save():
            return query(
                "layoutSave",
                revision=query("layoutState")["revision"],
                categories=groups,
            )

        saved = save()
        assert query("layoutSidebar", pilot)["available"]["categories"] == []
        query(
            "layoutAccess",
            revision=saved["revision"],
            published=[r["id"] for r in [cat, public, private, locked]],
            archived=[],
        )
        query("layoutSidebar", pilot, 400, actor="@chief:hf.test")
        query("layoutSidebar", pilot, 400, known=True)
        query("layoutSidebar", pilot, 400, known=-1)
        assert query("layoutSidebar", visitor)["available"]["categories"] == []
        assert query("layoutSidebar", owner)["available"]["categories"] == []
        assert query("layoutSidebar", visitor)["enrolled"] is False
        initial = query("layoutSidebar", pilot)
        assert initial["enrolled"] is True
        assert initial["categories"] == [] and initial["order"] == [
            cat["id"],
            public["id"],
        ]
        assert initial["available"]["categories"] == [
            {**cat, "channels": [{**public, "kind": "text"}]}
        ]
        assert all(
            x not in json.dumps(initial)
            for x in [
                rid,
                "crew-only",
                "Vault",
                private["id"],
                locked["id"],
                quiet["id"],
            ]
        )
        previous = initial["revision"]
        assert query("layoutSidebar", pilot, known=previous) == {
            "actor": account,
            "revision": previous,
            "unchanged": True,
        }
        query("layoutRequest", pilot, 403, roomId=locked["id"], revision=previous)
        print(
            "PASS: Member label sees common only; no private IDs, ACLs, enrollment by login or admin bypass"
        )
        edit("set", account=account, roles=[rid, "Member"])
        crew = query("layoutSidebar", pilot, known=previous)
        assert crew["available"]["revision"] == crew["revision"] > previous
        assert crew["order"] == [r["id"] for r in [cat, private, public, locked]]
        assert crew["categories"] == [] and quiet["id"] not in json.dumps(crew)
        assert rid not in json.dumps(crew) and "@everyone" not in json.dumps(crew)
        for row in [cat, public, private, quiet, locked]:
            path = (
                "/_matrix/client/v3/rooms/"
                + quote(row["id"], safe="")
                + "/state/m.room.member/"
                + quote(account, safe="")
            )
            assert call(origin, None, owner, path)[0] == 404
        print(
            "PASS: a real server role changes the ordered sidebar without sending any invitation"
        )
        group["channels"][0]["rules"] = {**deny, account: {"view": False}}
        save()
        denied = query("layoutSidebar", pilot, known=crew["revision"])
        assert (
            private["id"] not in json.dumps(denied) and locked["id"] in denied["order"]
        )
        edit("set", account=account, roles=["Member"])
        after = query("layoutSidebar", pilot, known=denied["revision"])
        assert after["order"] == initial["order"]
        query(
            "layoutRequest", pilot, 409, roomId=locked["id"], revision=crew["revision"]
        )
        print(
            "PASS: member deny wins; role loss invalidates the old join and removes the category"
        )

        clients = [polling_user(origin, secret, f"watch{i}") for i in range(13)]
        revision = after["revision"]
        query("layoutSidebar", None, 401, known=revision)
        query("layoutSidebar", "invalid", 401, known=revision)
        # All sessions arrive from the same loopback address, like one proxy.
        for _ in range(8):
            for actor, token in clients:
                assert query("layoutSidebar", token, known=revision) == {
                    "actor": actor,
                    "revision": revision,
                    "unchanged": True,
                }
        # Periodic full reads and membership events must not hit a shared 90/IP
        # bucket either, even when each user refreshes on every tick.
        for _ in range(8):
            for actor, token in clients:
                full = query("layoutSidebar", token)
                assert full["actor"] == actor and "categories" in full
        print("PASS: 13 clients sharing one proxy each probe and refresh eight times")

        def exhaust(token, limit, expected=200, **fields):
            # Allow for the fixed minute rolling over once during a burst.
            for _ in range(2 * limit + 1):
                code, _ = call(origin, {"action": "layoutSidebar", **fields}, token)
                if code == 429:
                    return
                assert code == expected, code
            raise AssertionError("Sidebar burst was not throttled")

        probes, reads, stale = [token for _, token in clients[:3]]
        exhaust(probes, 24, known=revision)
        query("layoutSidebar", probes)
        exhaust(reads, 12)
        assert query("layoutSidebar", reads, known=revision)["unchanged"]
        # A stale revision generates a full snapshot, not a cheap no-op.
        exhaust(stale, 12, known=revision - 1)
        assert query("layoutSidebar", stale, known=revision)["unchanged"]
        query("layoutSidebar", pilot)
        print("PASS: actor limits isolate probes and count stale probes as full reads")
        exhaust(None, 90, 401, known=revision)
        print("PASS: unauthenticated probes are refused and throttled")


if __name__ == "__main__":
    test()
