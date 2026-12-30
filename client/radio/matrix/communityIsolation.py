"""End-to-end setup on two disposable loopback Synapse installations."""

import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from registration import call, homeserver, login, seed


def setup(origin, secret, name):
    def user(who, admin=False):
        return login(origin, who, seed(origin, secret, who, admin))[1]["access_token"]

    owner = user("host", True)
    reader = user("reader")
    visitor = user("visitor", True)

    def query(action, token=owner, expected=200, **params):
        status, data = call(origin, {"action": action, **params}, token)
        assert status == expected, (action, status, expected)
        return data

    def edit(op, **kw):
        return query("roleEdit", op=op, revision=query("roleState")["revision"], **kw)

    edit("initialize", account="@host:hf.test")
    edit("add", account="@reader:hf.test")
    rev = query("roleState")["revision"]
    profile = {
        "name": name,
        "events": False,
        "fleet": False,
        "hangar": False,
        "question": "What are your interests?",
        "welcome": "Welcome to " + name,
        "theme": None,
    }
    levels = ["Organizer", "Participant", "Newcomer"]
    body = {"revision": rev, "profile": profile, "levels": levels}
    query("communitySave", None, 401, **body)
    query("communitySave", visitor, 403, **body)
    query("communitySave", reader, 403, **body)
    assert query("communitySave", **body) == {
        "actor": "@host:hf.test",
        "revision": rev + 1,
        "profile": profile,
    }
    query("communitySave", expected=409, **body)
    assert query("layoutSidebar", reader)["profile"] == profile
    assert query("roleState", owner)["profile"] == profile
    assert "profile" not in query("roleState", visitor)
    assert "profile" not in query("layoutSidebar", visitor)
    assert query("roleState", reader)["own"] == []
    assert [r["name"] for r in query("roleState")["roles"][:3]] == levels
    assert query("layoutSidebar", owner)["categories"] == []
    return query


def main():
    if not __debug__:
        raise RuntimeError("Assertions required")
    first, second = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    with homeserver(first) as a, homeserver(second) as b:
        community = setup(a, first, "Film club")
        other = setup(b, second, "School")
        assert community("layoutSidebar")["profile"]["name"] == "Film club"
        assert other("layoutSidebar")["profile"]["name"] == "School"
        assert not {r["id"] for r in community("roleState")["roles"][:3]} & {
            r["id"] for r in other("roleState")["roles"][:3]
        }
        print(
            "PASS separate installations, identical usernames, independent profiles and ranks"
        )
        print(
            "PASS nonmember admin denied, member read only, no enrollment or channel side effects"
        )


if __name__ == "__main__":
    main()
