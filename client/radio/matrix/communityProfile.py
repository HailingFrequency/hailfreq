"""Profile transaction probes. No Matrix accounts or rooms are created."""

import sqlite3
import sys
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server" / "bridge"))
import hail_links as links
import hail_registration as reg
import hail_roles as ranks

OWNER = "@organizer:hf.test"
GUEST = "@reader:hf.test"
PROFILE = {
    "name": "Community Workshop",
    "welcome": "Start here",
    "question": "What interests you?",
    "events": False,
    "hangar": False,
    "fleet": False,
    "theme": None,
}


def main():
    if not __debug__:
        raise RuntimeError("Assertions required")
    with closing(sqlite3.connect(":memory:")) as db:
        tx = db.cursor()
        for sql in (*reg.SCHEMA, *links.SCHEMA):
            tx.execute(sql)
        ranks.initialize(tx)
        tx.execute("UPDATE hail_role_policy SET owner=?", (OWNER,))
        tx.execute("INSERT INTO hail_people VALUES (?)", (OWNER,))

        def save(actor=OWNER, rev=0, seed=None, **kwargs):
            return reg.save_profile(
                tx,
                actor,
                {
                    "action": "communitySave",
                    "revision": rev,
                    "profile": {**PROFILE, **kwargs},
                    "levels": seed or [],
                },
            )

        assert save(GUEST)[0] == 403
        assert save(rev=3)[0] == 409
        for bad in [
            {"welcome": "x" * 301},
            {"name": "\u202espoof"},
            {"events": 1},
            {"theme": {"remote": "https://example.invalid"}},
            {"admin": True},
        ]:
            assert save(**bad)[0] == 400
        for levels in [
            ["Staff", "staff"],
            ["Member"],
            ["@everyone"],
            ["Trusted", False],
            [""],
            ["bad\nname"],
        ]:
            assert save(seed=levels)[0] == 400
        assert ranks.policy(tx)[1] == 0
        result = save(seed=["Coordinator", "Regular", "Trial"])
        assert (
            result[0] == 200
            and result[1]["revision"] == 1
            and result[1]["profile"] == PROFILE
        )
        assert reg.read_profile(tx) == PROFILE
        _, rev, roles = ranks.policy(tx)
        assert rev == 1 and all(
            not r["permissions"] and r["kind"] == "membership" for r in roles[:3]
        )
        assert not ranks.assigned(tx, OWNER)
        assert save(rev=1, seed=["New role"])[0] == 409
        assert save(rev=1, name="Updated")[0] == 200
        assert ranks.policy(tx)[2] == roles
        assert save(rev=1)[0] == 409
        print(
            "PASS profile owner scope, input checks, atomic template, stale revision and no implicit grants"
        )
        theme = {
            "version": 1,
            "name": "Ocean",
            "colors": {
                k: "#14191f"
                for k in [
                    "frame",
                    "bg",
                    "panel",
                    "field",
                    "line",
                    "soft",
                    "ink",
                    "text",
                    "sub",
                    "accent",
                ]
            },
            "font": "sans",
            "radius": 8,
        }
        theme["colors"].update(text="#ffffff", sub="#cccccc", accent="#90ddff")
        assert save(rev=2, theme=theme)[0] == 200
        for changes in [
            {"radius": True},
            {"radius": 1000},
            {"radius": 17},
            {"name": "x" * 49},
            {"name": "Bad:label"},
            {"colors": {**theme["colors"], "text": theme["colors"]["bg"]}},
            {"css": "unsafe"},
            {"font": "url(bad)"},
            {"colors": {**theme["colors"], "text": "var(--bad)"}},
        ]:
            assert save(rev=3, theme={**theme, **changes})[0] == 400
        assert reg.read_profile(tx)["theme"] == theme
        assert save(rev=3)[0] == 200 and reg.read_profile(tx)["theme"] is None
        print("PASS strict theme payload and removal")


if __name__ == "__main__":
    main()
