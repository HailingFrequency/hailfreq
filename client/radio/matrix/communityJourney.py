"""A private community from setup to voluntary join and demotion on a loopback homeserver."""

import secrets
import sys
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invitations import room
from registration import call, homeserver, login, seed


def main():
    if not __debug__:
        raise RuntimeError("Assertions required")
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:

        def user(name, admin=False):
            return login(origin, name, seed(origin, secret, name, admin))[1][
                "access_token"
            ]

        owner = user("organizer", True)
        player = user("player")
        account = "@player:hf.test"

        def query(action, token=owner, expect=200, **payload):
            status, body = call(origin, {"action": action, **payload}, token)
            assert status == expect, (action, payload.get("op"), expect, status)
            return body

        def write(op, token=owner, **fields):
            return query(
                "roleEdit",
                token,
                revision=query("roleState", token)["revision"],
                op=op,
                **fields,
            )

        def role(name, kind, self_pick):
            result = write(
                "create",
                role={
                    "name": name,
                    "icon": "",
                    "color": "#77dddd",
                    "separate": False,
                    "kind": kind,
                    "permissions": [],
                    "selfAssignable": self_pick,
                },
            )
            return next(r["id"] for r in result["roles"] if r["name"] == name)

        write("initialize", account="@organizer:hf.test")
        state = write("add", account=account)
        profile = {
            "name": "Film club",
            "welcome": "Hello",
            "question": "Which badges?",
            "fleet": False,
            "events": True,
            "hangar": False,
            "theme": None,
        }
        query(
            "communitySave",
            profile=profile,
            levels=["Curator", "Contributor", "Newcomer"],
            revision=state["revision"],
        )
        high, regular, trial = [r["id"] for r in query("roleState")["roles"][:3]]
        duty = role("Editing", "supplementary", False)
        badge = role("Film buff", "vanity", True)
        write("set", account=account, roles=[trial, duty])
        picked = write("self", player, roles=[badge])
        assert set(picked["own"]) == {trial, duty, badge}
        listed = query("serverRoster")["members"]
        assert (
            next(row for row in listed if row["account"] == account)["rank"]
            == "Newcomer"
        )
        print("PASS self-service badge keeps job, level and primary rank")
        parent = room(origin, owner, "Editing team", version="11")
        child = room(origin, owner, "Screenings", parent["id"], "11")
        rules = {
            "!hf.minimum:" + regular: {"view": True},
            "!hf.all:" + duty: {"view": True},
        }
        group = {
            **parent,
            "rules": rules,
            "channels": [{**child, "kind": "text", "synced": True, "rules": {}}],
        }
        saved = query("layoutSave", revision=picked["revision"], categories=[group])
        ids = [parent["id"], child["id"]]
        query("layoutAccess", revision=saved["revision"], published=ids, archived=[])
        assert not query("layoutSidebar", player)["order"]
        write("set", account=account, roles=[high, badge])
        assert not query("layoutSidebar", player)["order"]
        write("set", account=account, roles=[high, duty, badge])
        access = query("layoutSidebar", player)
        assert access["order"] == ids

        def joined():
            return set(
                call(origin, None, player, "/_matrix/client/v3/joined_rooms")[1][
                    "joined_rooms"
                ]
            )

        assert not joined()
        for rid in ids:
            query("layoutRequest", player, roomId=rid, revision=access["revision"])
            assert (
                call(
                    origin,
                    {},
                    player,
                    "/_matrix/client/v3/rooms/" + quote(rid, safe="") + "/join",
                )[0]
                == 200
            )
        assert joined() == set(ids)
        print(
            "PASS level AND job required; eligible discovery and explicit parent/child join"
        )
        write("set", account=account, roles=[trial, duty, badge])
        assert not joined()
        assert not query("layoutSidebar", player)["order"]
        assert set(query("roleState", player)["own"]) == {trial, duty, badge}
        query("layoutRequest", player, 409, roomId=ids[0], revision=access["revision"])
        write("set", account=account, roles=[regular, duty, badge])
        assert query("layoutSidebar", player)["order"] == ids and not joined()
        print(
            "PASS demotion revokes joined rooms, preserves extras, promotion does not rejoin"
        )


if __name__ == "__main__":
    main()
