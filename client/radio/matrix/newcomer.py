"""Self-service onboarding with a single community link and no room offers."""

import json
import secrets
import sys
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invitations import room
from registration import call, homeserver, login, seed


def test():
    if not __debug__:
        raise SystemExit("Assertions required")
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:
        owner = login(origin, "chief", seed(origin, secret, "chief"))[1]["access_token"]

        def query(action, token=owner, expect=200, **fields):
            status, result = call(origin, {"action": action, **fields}, token)
            assert status == expect, (action, status, expect)
            return result

        def edit(op, **fields):
            return query(
                "roleEdit", revision=query("roleState")["revision"], op=op, **fields
            )

        edit("initialize", account="@chief:hf.test")
        role = edit(
            "create",
            role={
                "name": "Regulars",
                "color": "#5070ff",
                "icon": "",
                "separate": False,
                "permissions": [],
            },
        )["roles"][0]["id"]
        public = room(origin, owner, "Public")
        channels = [room(origin, owner, f"topic-{i}", public["id"]) for i in range(6)]
        protected = room(origin, owner, "Staff")
        denied = {"@everyone": {"view": False}}
        groups = [
            {
                **public,
                "rules": {},
                "channels": [
                    {
                        **ch,
                        "kind": "text",
                        "synced": i != 5,
                        "rules": {} if i != 5 else {**denied, role: {"view": True}},
                    }
                    for i, ch in enumerate(channels)
                ],
            },
            {**protected, "rules": denied, "channels": []},
        ]
        layout = query(
            "layoutSave", revision=query("layoutState")["revision"], categories=groups
        )
        link = query("issue", hours=1, limit=1, review=True, role="Member", rooms=[])
        preview = query("preview", None, code=link["code"])
        assert preview["rooms"] == [] and "topic-" not in json.dumps(preview)
        claim = query(
            "apply", None, username="newcomer", display="NewComer", invite=link["code"]
        )
        assert claim["state"] == "pending"
        query("decide", id=claim["id"], decision="approve")
        password = secrets.token_urlsafe(24)
        assert (
            query("finish", None, receipt=claim["receipt"], password=password)[
                "delivery"
            ]
            == "none"
        )
        token = login(origin, "newcomer", password)[1]["access_token"]
        account = "@newcomer:hf.test"
        assert query("mine", token)["roles"] == ["Member"]
        start = query("layoutSidebar", token)
        assert start["enrolled"] and not start["available"]["categories"]
        assert start["revision"] >= layout["revision"]
        query(
            "layoutAccess",
            revision=start["revision"],
            published=[public["id"], *[c["id"] for c in channels], protected["id"]],
            archived=[],
        )

        def visible(count):
            state = query("layoutSidebar", token)
            assert state["categories"] == []
            assert protected["id"] not in json.dumps(
                state
            ) and "Staff" not in json.dumps(state)
            assert state["order"] == [
                public["id"],
                *[c["id"] for c in channels[:count]],
            ]
            return state["revision"]

        visible(5)
        edit("set", account=account, roles=["Member", role])
        rev = visible(6)
        query("layoutRequest", token, 403, roomId=protected["id"], revision=rev)
        for item in [public, *channels, protected]:
            path = (
                "/_matrix/client/v3/rooms/"
                + quote(item["id"], safe="")
                + "/state/m.room.member/"
                + quote(account, safe="")
            )
            assert call(origin, None, owner, path)[0] == 404
        print(
            "PASS reviewed Member link: six channels plus category, no invitations, no hidden staff entry"
        )
        for item in (public, channels[-1]):
            rid = item["id"]
            assert (
                query("layoutRequest", token, roomId=rid, revision=rev)["roomId"] == rid
            )
            assert (
                call(
                    origin,
                    {},
                    token,
                    "/_matrix/client/v3/rooms/" + quote(rid, safe="") + "/join",
                )[0]
                == 200
            )
        sync = call(origin, None, token, "/_matrix/client/v3/sync?timeout=0")[1][
            "rooms"
        ]
        assert not sync.get("invite") and set(sync["join"]) == {
            public["id"],
            channels[-1]["id"],
        }
        print(
            "PASS selected sixth channel joined with parent only, no invitation burst or sibling joins"
        )


if __name__ == "__main__":
    test()
