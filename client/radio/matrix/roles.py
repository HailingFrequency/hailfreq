"""Run in the same private, disposable Synapse fixture as the invite exercises."""

import concurrent.futures
import http.client
import json
import secrets
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from urllib.parse import quote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from registration import call, homeserver, login, seed


def test_upgrade():
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server" / "bridge"))
    import hail_links
    import hail_registration
    import hail_roles

    with closing(sqlite3.connect(":memory:")) as db:
        tx = db.cursor()
        for sql in (*hail_registration.SCHEMA, *hail_links.SCHEMA):
            tx.execute(sql)
        # Old applications may have expired out of storage; their claims remain.
        tx.executemany(
            "INSERT INTO hail_claims VALUES (?, 'invite', ?, 1, ?)",
            [
                ("a", "@starter:hf.test", "none"),
                ("b", "@plain:hf.test", "none"),
                ("c", "@retry:hf.test", "incomplete"),
                ("d", "@sent:hf.test", "sent"),
                ("e", "@pending:hf.test", "waiting"),
                ("f", "@denied:hf.test", "waiting"),
            ],
        )
        tx.executemany(
            "INSERT INTO hail_applications VALUES (?, ?, ?, '', '', ?, 0, 1)",
            [("e", "e", "pending", "pending"), ("f", "f", "denied", "denied")],
        )
        grants = [
            ("@manual:hf.test", "Member", "manual"),
            ("@starter:hf.test", "Recruit", "invite"),
        ]
        tx.executemany("INSERT INTO hail_member_roles VALUES (?,?,?)", grants)
        for _ in range(2):
            hail_roles.initialize(tx)
            people = {row[0] for row in tx.execute("SELECT account FROM hail_people")}
            assert people == {
                "@manual:hf.test",
                "@starter:hf.test",
                "@plain:hf.test",
                "@retry:hf.test",
                "@sent:hf.test",
            }, people
            assert (
                tx.execute(
                    "SELECT * FROM hail_member_roles ORDER BY account"
                ).fetchall()
                == grants
            )
    print(
        "PASS: upgrade restores accepted invitees only and preserves grants on restart"
    )


def test_expiry():
    import hail_links
    import hail_registration
    import hail_roles

    with closing(sqlite3.connect(":memory:")) as db:
        tx = db.cursor()
        for sql in (*hail_registration.SCHEMA, *hail_links.SCHEMA):
            tx.execute(sql)
        hail_roles.initialize(tx)
        tx.execute("""CREATE TABLE users (name TEXT PRIMARY KEY, is_guest INTEGER DEFAULT 0,
                   deactivated INTEGER DEFAULT 0, appservice_id TEXT, user_type TEXT,
                   approved INTEGER, locked INTEGER, suspended INTEGER, shadow_banned INTEGER,
                   admin INTEGER DEFAULT 0)""")
        owner, recipient = "@owner:hf.test", "@member:hf.test"
        for user in (owner, recipient):
            tx.execute("INSERT INTO users (name) VALUES (?)", (user,))
            tx.execute("INSERT INTO hail_people VALUES (?)", (user,))
        tx.execute("UPDATE hail_role_policy SET owner=?", (owner,))
        proposal = {"op": "proposeOwner", "revision": 0, "account": recipient}
        assert hail_roles.write(tx, owner, False, proposal)[0] == 200
        hail_roles.initialize(tx)
        assert hail_roles.snapshot(tx, recipient, False)[1]["ownership"]["pending"]
        tx.execute("UPDATE hail_owner_offer SET expires=1")
        accept = {"op": "acceptOwner", "revision": 1, "confirmOwner": owner}
        assert hail_roles.write(tx, recipient, False, accept)[0] == 409, (
            "Expired transfer accepted"
        )
        state = hail_roles.snapshot(tx, owner, False)[1]
        assert state["owner"] and state["revision"] == 2
        assert (
            state["ownership"]["pending"] is None
            and state["audit"][0]["op"] == "expireOwner"
        )
        assert hail_roles.write(tx, owner, False, {**proposal, "revision": 2})[0] == 200
        tx.execute("UPDATE users SET suspended=1 WHERE name=?", (recipient,))
        assert (
            hail_roles.write(tx, recipient, False, {**accept, "revision": 3})[0] == 404
        )
        tx.execute("UPDATE users SET suspended=0, locked=1 WHERE name=?", (owner,))
        tx.execute("UPDATE users SET suspended=0 WHERE name=?", (recipient,))
        assert (
            hail_roles.write(tx, recipient, False, {**accept, "revision": 3})[0] == 403
        )
        tx.execute("UPDATE users SET locked=0")
        tx.execute("DELETE FROM hail_people WHERE account=?", (recipient,))
        assert (
            hail_roles.write(tx, recipient, False, {**accept, "revision": 3})[0] == 404
        )
        tx.execute("UPDATE hail_owner_offer SET expires=1")
        assert "ownership" not in hail_roles.snapshot(tx, recipient, False)[1]
        assert hail_roles.policy(tx)[:2] == (owner, 4)

        # A lookup failure or a temporary lock must never authorize recovery.
        admin = "@operator:hf.test"
        tx.execute("INSERT INTO users (name,admin) VALUES (?,1)", (admin,))
        tx.execute("INSERT INTO hail_people VALUES (?)", (recipient,))
        recovery = {
            "op": "recoverOwner",
            "account": recipient,
            "confirmOwner": owner,
            "revision": 4,
        }
        tx.execute("UPDATE users SET locked=1 WHERE name=?", (owner,))
        assert hail_roles.write(tx, admin, True, recovery)[0] == 403
        tx.execute("DELETE FROM users WHERE name=?", (owner,))
        assert hail_roles.write(tx, admin, True, recovery)[0] == 403
        tx.execute("INSERT INTO users (name,deactivated) VALUES (?,1)", (owner,))
        assert hail_roles.write(tx, admin, True, recovery)[0] == 200
        tx.execute("UPDATE users SET deactivated=0 WHERE name=?", (owner,))
        assert (
            hail_roles.write(tx, recipient, False, {**accept, "revision": 5})[0] == 403
        )
        tx.execute("UPDATE users SET deactivated=1 WHERE name=?", (owner,))
        tx.execute("UPDATE users SET admin=0 WHERE name=?", (admin,))
        assert (
            hail_roles.write(tx, recipient, False, {**accept, "revision": 5})[0] == 403
        )
        assert hail_roles.policy(tx)[:2] == (owner, 5)
    print(
        "PASS: reinitialization, expiry on read or write, live eligibility, admin demotion and owner reactivation"
    )


def test_channel_roles():
    import hail_layout
    import hail_links
    import hail_roles

    with closing(sqlite3.connect(":memory:")) as db:
        tx = db.cursor()
        for sql in hail_links.SCHEMA:
            tx.execute(sql)
        hail_roles.initialize(tx)
        hail_layout.initialize(tx)
        owner, delegate, member = "@owner:hf.test", "@officer:hf.test", "@rook:hf.test"
        tx.executemany(
            "INSERT INTO hail_people VALUES (?)", [(owner,), (delegate,), (member,)]
        )
        _, _, starters = hail_roles.policy(tx)
        officer, guard, pilot = (str(i) * 24 for i in range(3))
        custom = [
            {**starters[0], "id": rid, "name": name, "permissions": perms}
            for rid, name, perms in [
                (officer, "Officer", ["assign", "roles"]),
                (guard, "Guard", []),
                (pilot, "Pilot", []),
            ]
        ]
        tx.execute(
            "UPDATE hail_role_policy SET owner=?,definitions=?",
            (owner, json.dumps(custom + starters)),
        )
        tx.execute(
            "INSERT INTO hail_member_roles VALUES (?,?, 'manual')", (delegate, officer)
        )
        tx.execute(
            "INSERT INTO hail_layout VALUES ('!net','',0,'Net','category',0,?)",
            (json.dumps({guard: {"view": True}, "Recruit": {"send": False}}),),
        )

        def attempt(**fields):
            return hail_roles.write(tx, delegate, False, {"revision": 0, **fields})[0]

        assert attempt(op="set", account=member, roles=[guard]) == 403, (
            "Delegate assigned channel access"
        )
        assert attempt(op="set", account=member, roles=["Recruit"]) == 403
        assert attempt(op="move", id=pilot, index=1) == 403
        assert (
            attempt(
                op="update",
                id=guard,
                role={k: v for k, v in custom[1].items() if k != "id"},
            )
            == 403
        )
        assert attempt(op="delete", id=guard) == 403
        tx.execute(
            "INSERT INTO hail_member_roles VALUES (?,?, 'manual')", (member, guard)
        )
        assert attempt(op="set", account=member, roles=[]) == 403
        assert hail_roles.assigned(tx, member) == {guard}
        assert hail_roles.policy(tx)[1] == 0
        view = hail_roles.snapshot(tx, delegate, False)[1]
        assert {r["id"] for r in view["roles"] if r.get("channelRules")} == {
            guard,
            "Recruit",
        }
    print(
        "PASS: channel overrides protect even cosmetic roles against delegated manipulation"
    )


def test():
    if not __debug__:
        raise SystemExit("Assertions required")
    test_upgrade()
    test_expiry()
    test_channel_roles()
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:

        def account(name, admin=False):
            return login(origin, name, seed(origin, secret, name, admin))[1][
                "access_token"
            ]

        operator = account("operator", True)
        rock = account("rock")
        rook = account("rook")
        vector = account("vector")
        lane = account("lane")

        def request(token, action="roleState", status=200, **body):
            code, data = call(origin, {"action": action, **body}, token)
            assert status == code, (action, body.get("op"), status, code)
            return data

        def edit(token, op, status=200, rev=None, **fields):
            if rev is None:
                rev = request(token)["revision"]
            return request(token, "roleEdit", status, op=op, revision=rev, **fields)

        operation = "org.hailfreq.operation"
        organization = "org.hailfreq.organization"

        def marker(kind, name):
            return (
                {"version": 1}
                if kind == organization
                else {
                    "commanderId": f"@{name}:hf.test",
                    "name": "Practice",
                    "state": "planning",
                    "createdAt": "2026-01-01T00:00:00Z",
                }
            )

        def space(token, name, kind, status=200):
            body = {
                "preset": "private_chat",
                "creation_content": {"type": "m.space"},
                "initial_state": [],
            }
            if kind:
                body["initial_state"].append(
                    {"type": kind, "state_key": "", "content": marker(kind, name)}
                )
            actual, result = call(origin, body, token, "/_matrix/client/v3/createRoom")
            assert actual == status, ("creation policy", name, kind, status, actual)
            return result.get("room_id")

        def publish(token, room, kind, content, status):
            with closing(
                http.client.HTTPConnection(
                    "127.0.0.1", urlsplit(origin).port, timeout=8
                )
            ) as conn:
                conn.request(
                    "PUT",
                    f"/_matrix/client/v3/rooms/{quote(room, safe='')}/state/{kind}/",
                    json.dumps(content),
                    {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + token,
                    },
                )
                actual = conn.getresponse().status
                assert actual == status, ("state policy", kind, status, actual)

        space(rook, "rook", operation, 403)
        request(None, status=401)
        assert not request(rook)["canSetup"]
        edit(rook, "initialize", 403, account="@rook:hf.test")
        edit(operator, "initialize", 400, account="@rock:elsewhere.invalid")
        edit(operator, "initialize", 404, account="@missing:hf.test")
        state = edit(operator, "initialize", account="@rock:hf.test")
        assert not state["canSetup"] and not state["owner"] and not state["members"]
        edit(operator, "initialize", 409, account="@operator:hf.test")
        assert request(rock)["owner"] and not request(rock)["canSetup"]
        request(rock, "queue", 403)
        assert request(rook)["members"] == [] and request(rook)["audit"] == []
        print(
            "PASS: explicit server-admin initialization; owner is separate from homeserver admin"
        )

        def data(name, permissions=None):
            return {
                "name": name,
                "color": "#60C9FF",
                "icon": "⚓",
                "separate": True,
                "permissions": permissions or [],
            }

        edit(rook, "create", 403, role=data("Unauthorized"))
        for name in [
            "@everyone",
            "Owner",
            "Members",
            "Member",
            "  ",
            "x" * 48,
            "hidden\u202etext",
        ]:
            edit(rock, "create", 400, role=data(name))
        edit(rock, "create", 400, role=data("Operator", ["serverAdmin"]))
        role = edit(
            rock,
            "create",
            role=data("Officer", ["assign", "roles", "directory", "audit"]),
        )["roles"][0]
        officer = role["id"]
        edit(rock, "create", 400, role=data("OFFICER"))
        state = edit(rock, "create", role=data("Miner"))
        miner = next(r["id"] for r in state["roles"] if r["name"] == "Miner")
        state = edit(rock, "move", id=officer, index=0)
        assert state["roles"][0]["id"] == officer
        edit(rock, "delete", 403, id="Recruit")
        edit(rock, "move", 403, id="@everyone", index=0)
        edit(rock, "add", account="@rook:hf.test")
        edit(rock, "add", account="@vector:hf.test")
        edit(rock, "set", account="@rook:hf.test", roles=[officer])
        state = request(rook)
        assert set(state["access"]) == {"roles", "assign", "directory", "audit"}
        edit(rook, "set", 403, account="@rook:hf.test", roles=[])
        edit(rook, "set", 403, account="@rock:hf.test", roles=[officer])
        edit(rook, "set", 403, account="@vector:hf.test", roles=[officer])
        edit(rook, "update", 403, id=officer, role=data("Mine"))
        edit(rook, "update", 403, id=miner, role=data("Mine", ["roles"]))
        edit(rook, "move", 403, id=miner, index=0)
        edit(rook, "create", 403, role=data("Privilege", ["roles"]))
        edit(rook, "update", id=miner, role=data("Mining"))
        edit(rook, "set", account="@vector:hf.test", roles=[miner, "Member"])
        state = request(vector)
        assert (
            set(state["own"]) == {miner, "Member"}
            and not state["access"]
            and not state["members"]
        )
        assert request(vector, "mine")["roles"] == ["Member"]
        request(
            rook, "issue", 403, hours=1, limit=1, role="Guest", rooms=[], review=False
        )
        print(
            "PASS: combined roles, safe delegation, self/peer/owner protections, no registration authority"
        )
        request(None, "serverRoster", 401)

        def roster(token, scope):
            result = request(token, "serverRoster")
            assert result["scope"] == scope
            assert all(
                set(m) == {"account", "display", "rank", "icon", "color", "order"}
                for m in result["members"]
            )
            return {m["account"]: m["rank"] for m in result["members"]}

        assert roster(rock, "server") == {
            "@rock:hf.test": "Community owner",
            "@operator:hf.test": "Unranked",
            "@lane:hf.test": "Unranked",
            "@rook:hf.test": "Officer",
            "@vector:hf.test": "Mining",
        }
        assert roster(rook, "community") == {
            "@rock:hf.test": "Community owner",
            "@rook:hf.test": "Officer",
            "@vector:hf.test": "Mining",
        }
        assert roster(vector, "self") == {"@vector:hf.test": "Mining"}
        assert roster(operator, "self") == {"@operator:hf.test": "Unranked"}
        print(
            "PASS: owner sees all active local players, officers see the directory, private ranks stay scoped"
        )
        rev = state["revision"]

        def concurrent_update(name):
            return call(
                origin,
                {
                    "action": "roleEdit",
                    "op": "update",
                    "revision": rev,
                    "id": miner,
                    "role": data(name),
                },
                rock,
            )[0]

        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            assert sorted(pool.map(concurrent_update, ("Survey", "Refine"))) == [
                200,
                409,
            ]
        link = request(
            operator, "issue", hours=1, limit=1, role="Recruit", rooms=[], review=False
        )
        rev = request(rock)["revision"]
        request(lane, "redeem", code=link["code"])
        edit(rock, "delete", 409, rev=rev, id=miner)
        state = request(rock)
        assert any(
            m["account"] == "@lane:hf.test" and m["roles"] == ["Recruit"]
            for m in state["members"]
        )
        edit(rock, "delete", id=miner)
        assert request(vector)["own"] == ["Member"]
        assert roster(rock, "server")["@vector:hf.test"] == "Member"
        edit(rock, "set", account="@rook:hf.test", roles=[])
        assert request(rook)["access"] == [] and not request(rook)["audit"]
        assert roster(rook, "self") == {"@rook:hf.test": "Unranked"}
        # Existing accounts including server admins need explicit community authority.
        space(operator, "operator", organization, 403)
        space(rock, "rock", operation)
        space(rock, "rock", organization)
        ordinary = space(rook, "rook", None)
        for kind in (operation, organization):
            space(rook, "rook", kind, 403)
            publish(rook, ordinary, kind, marker(kind, "rook"), 403)
        assert request(rook, "creationAccess") == {
            "actor": "@rook:hf.test",
            "initialized": True,
            "missions": False,
            "organizations": False,
        }
        planner = edit(rock, "create", role=data("Planner", ["missions"]))["roles"][0][
            "id"
        ]
        founder = edit(rock, "create", role=data("Founder", ["organizations"]))[
            "roles"
        ][0]["id"]
        edit(rock, "set", account="@rook:hf.test", roles=[planner])
        assert request(rook, "creationAccess")["missions"]
        mission = space(rook, "rook", operation)
        space(rook, "rook", organization, 403)
        edit(rock, "set", account="@rook:hf.test", roles=[founder])
        assert (
            not request(rook, "creationAccess")["missions"]
            and request(rook, "creationAccess")["organizations"]
        )
        space(rook, "rook", organization)
        space(rook, "rook", operation, 403)
        publish(rook, ordinary, operation, marker(operation, "rook"), 403)
        publish(
            rook,
            mission,
            operation,
            {**marker(operation, "rook"), "state": "active"},
            200,
        )
        publish(
            rook,
            mission,
            operation,
            {**marker(operation, "rook"), "name": "Different mission"},
            403,
        )
        edit(rock, "set", account="@rook:hf.test", roles=[])
        space(rook, "rook", organization, 403)
        print(
            "PASS: server-enforced mission and organization creation, independent grants and revocation; existing command preserved"
        )
        edit(rook, "create", 403, role=data("Denied"))
        audit = request(rock)["audit"]
        assert audit[0]["actor"] == "@rock:hf.test" and any(
            row["op"] == "delete" for row in audit
        )
        assert all(t not in str(audit) for t in [rock, rook, link["code"]])
        assert (
            call(origin, None, vector, path="/_matrix/client/v3/joined_rooms")[1][
                "joined_rooms"
            ]
            == []
        )
        print(
            "PASS: concurrent conflict, starter role sync, atomic deletion, revocation and audit"
        )

        owner, recipient = "@rock:hf.test", "@vector:hf.test"
        current = request(rock)
        assert "ownership" in current, "Owner cannot propose a transfer"
        assert current["ownership"] == {
            "owner": owner,
            "canRecover": False,
            "candidates": ["@lane:hf.test", "@rook:hf.test", recipient],
            "pending": None,
        }
        rev = current["revision"]
        edit(rook, "proposeOwner", 403, rev, account=recipient)
        edit(operator, "proposeOwner", 403, rev, account=recipient)
        edit(rock, "proposeOwner", 403, rev, account=owner)
        edit(rock, "proposeOwner", 404, rev, account="@operator:hf.test")
        edit(rock, "proposeOwner", 404, rev, account="@vector:remote.test")
        offer = edit(rock, "proposeOwner", rev=rev, account=recipient)
        pending = offer["ownership"]["pending"]
        assert offer["owner"] and offer["revision"] == rev + 1
        assert pending["recipient"] == recipient and pending["proposer"] == owner
        assert 0 < pending["expires"] - offer["audit"][0]["at"] <= 86_400_000
        assert "ownership" not in request(rook)
        invitee = request(vector)
        assert invitee["ownership"] == {
            "owner": owner,
            "canRecover": False,
            "candidates": [],
            "pending": pending,
        }
        assert not invitee["owner"] and not invitee["access"] and not invitee["members"]
        rev = offer["revision"]
        edit(rock, "proposeOwner", 409, rev, account="@lane:hf.test")
        edit(rook, "cancelOwner", 403, rev)
        edit(rook, "acceptOwner", 403, rev, confirmOwner=owner)
        edit(rock, "acceptOwner", 403, rev, confirmOwner=owner)
        edit(vector, "acceptOwner", 400, rev)
        edit(vector, "acceptOwner", 409, rev, confirmOwner=recipient)
        canceled = edit(rock, "cancelOwner", rev=rev)
        assert canceled["ownership"]["pending"] is None
        assert "ownership" not in request(vector)
        edit(vector, "acceptOwner", 409, rev, confirmOwner=owner)
        edit(vector, "acceptOwner", 409, canceled["revision"], confirmOwner=owner)
        offered = edit(rock, "proposeOwner", account=recipient)
        rev = offered["revision"]

        def accept(_):
            return call(
                origin,
                {
                    "action": "roleEdit",
                    "op": "acceptOwner",
                    "revision": rev,
                    "confirmOwner": owner,
                },
                vector,
            )[0]

        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            assert sorted(pool.map(accept, range(2))) == [200, 409]
        transferred = request(vector)
        assert transferred["owner"] and transferred["own"] == ["Member"]
        assert transferred["ownership"]["pending"] is None
        assert len(transferred["access"]) == len(set(transferred["access"])) == 6
        assert [m["account"] for m in transferred["members"] if m["owner"]] == [
            recipient
        ]
        previous = request(rock)
        assert not previous["owner"] and not previous["access"] and not previous["own"]
        assert not request(rock, "creationAccess")["missions"]
        assert request(vector, "creationAccess")["missions"]
        edit(rock, "add", 403, account="@operator:hf.test")
        log = transferred["audit"][:4]
        assert [a["op"] for a in log] == [
            "acceptOwner",
            "proposeOwner",
            "cancelOwner",
            "proposeOwner",
        ]
        assert all(owner in a["detail"] and recipient in a["detail"] for a in log)
        assert all(t not in str(log) for t in [rock, vector, link["code"]])
        print(
            "PASS: private owner proposal, cancellation, revision race, sole successor and no new role grants"
        )

        # Synapse admin status is not ownership. Only a confirmed deactivation
        # opens recovery, and the nominated member still has to consent.
        rev = transferred["revision"]
        assert "ownership" not in request(operator)
        recovery = {"account": "@rook:hf.test", "confirmOwner": recipient}
        edit(operator, "recoverOwner", 403, rev, **recovery)
        edit(vector, "proposeOwner", rev=rev, account=owner)
        assert (
            call(
                origin,
                {"erase": False},
                operator,
                "/_synapse/admin/v1/deactivate/" + quote(recipient, safe=""),
            )[0]
            == 200
        )
        admin = request(operator)
        rev = admin["revision"]
        assert not admin["owner"] and not admin["members"] and not admin["audit"]
        assert (
            admin["ownership"]["owner"] == recipient
            and admin["ownership"]["canRecover"]
        )
        assert admin["ownership"]["pending"]["recipient"] == owner
        edit(rock, "acceptOwner", 403, rev, confirmOwner=recipient)
        edit(operator, "cancelOwner", rev=rev)
        rev += 1
        edit(rock, "recoverOwner", 403, rev, **recovery)
        edit(operator, "recoverOwner", 400, rev, account="@rook:hf.test")
        edit(
            operator,
            "recoverOwner",
            409,
            rev,
            account="@rook:hf.test",
            confirmOwner=owner,
        )
        edit(
            operator,
            "recoverOwner",
            403,
            rev,
            account="@operator:hf.test",
            confirmOwner=recipient,
        )
        edit(
            operator,
            "recoverOwner",
            404,
            rev,
            account="@missing:hf.test",
            confirmOwner=recipient,
        )
        proposal = edit(operator, "recoverOwner", rev=rev, **recovery)
        assert not proposal["access"] and not proposal["owner"]
        assert proposal["ownership"]["pending"]["proposer"] == "@operator:hf.test"
        rev = proposal["revision"]
        edit(operator, "acceptOwner", 403, rev, confirmOwner=recipient)
        assert "ownership" not in request(rock)
        restored = edit(rook, "acceptOwner", rev=rev, confirmOwner=recipient)
        assert restored["owner"] and not restored["own"]
        assert restored["ownership"]["pending"] is None
        assert recipient not in restored["ownership"]["candidates"]
        assert "ownership" not in request(operator)
        assert [a["op"] for a in restored["audit"][:2]] == [
            "acceptOwner",
            "recoverOwner",
        ]
        assert restored["audit"][1]["actor"] == "@operator:hf.test"
        assert all(
            t not in str(restored) for t in [rock, vector, operator, link["code"]]
        )
        print(
            "PASS: only deactivated-owner recovery by server admin, explicit confirmation and recipient consent"
        )


if __name__ == "__main__":
    test()
