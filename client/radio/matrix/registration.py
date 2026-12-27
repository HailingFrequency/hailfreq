"""Private local signup exercise. No host accounts or network access."""

import concurrent.futures
import hashlib
import hmac
import http.client
import json
import secrets
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import homeserver

PATH = "/_hailfreq/registration"


def call(origin, data, token=None, path=PATH):
    url = urlsplit(origin)
    if url.hostname != "127.0.0.1":
        raise RuntimeError("loopback only")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    conn = http.client.HTTPConnection("127.0.0.1", url.port, timeout=10)
    try:
        conn.request(
            "GET" if data is None else "POST",
            path,
            None if data is None else json.dumps(data),
            headers,
        )
        res = conn.getresponse()
        return res.status, json.loads(res.read())
    finally:
        conn.close()


def seed(origin, secret, name="alpha", admin=True):
    path = "/_synapse/admin/v1/register"
    nonce = call(origin, None, path=path)[1]["nonce"]
    password = secrets.token_urlsafe(25)
    msg = "\0".join([nonce, name, password, "admin" if admin else "notadmin"]).encode()
    mac = hmac.new(secret.encode(), msg, hashlib.sha1).hexdigest()
    code, body = call(
        origin,
        {
            "nonce": nonce,
            "username": name,
            "password": password,
            "admin": admin,
            "mac": mac,
            "inhibit_login": True,
        },
        path=path,
    )
    if code != 200 or "access_token" in body:
        raise RuntimeError("bootstrap fixture")
    return password


def login(origin, name, password):
    return call(
        origin,
        {
            "type": "m.login.password",
            "identifier": {"type": "m.id.user", "user": name},
            "password": password,
        },
        path="/_matrix/client/v3/login",
    )


def test():
    if not __debug__:
        raise RuntimeError("Assertions required")
    secret = secrets.token_urlsafe(32)
    with homeserver(secret) as origin:
        owner = seed(origin, secret)
        token = login(origin, "alpha", owner)[1]["access_token"]
        member = login(origin, "ordinary", seed(origin, secret, "ordinary", False))[1][
            "access_token"
        ]

        def check(action, expected=200, auth=None, **args):
            status, body = call(origin, dict(action=action, **args), auth)
            assert status == expected, (action, status, expected)
            return body

        assert check("info")["mode"] == "approval"
        check("queue", 401)
        check("queue", 403, member)
        assert (
            call(
                origin,
                {
                    "username": "direct",
                    "password": secrets.token_urlsafe(20),
                    "auth": {"type": "m.login.dummy"},
                },
                path="/_matrix/client/v3/register",
            )[0]
            == 403
        )
        check("apply", 409, username="alpha", display="A")
        x = check("apply", username="bravo", display="Vector", note="voice test")
        key = x["receipt"]
        id = x["id"]
        pw = secrets.token_urlsafe(25)
        assert check("status", receipt=key)["state"] == "pending"
        assert check("status", receipt=key)["id"] == id
        check("finish", 409, receipt=key, password=pw)
        assert login(origin, "bravo", pw)[0] != 200
        check("apply", 409, username="bravo")
        check("decide", 403, member, id=id, decision="approve")
        assert check("count", auth=token) == {"pending": 1}
        check("count", 403, member)
        review = check("queue", auth=token)
        assert review["requests"][0]["note"] == "voice test" and key not in json.dumps(
            review
        )
        check("decide", auth=token, id=id, decision="approve")
        check("decide", 409, token, id=id, decision="deny")
        assert check("status", receipt=key)["state"] == "approved"
        check("finish", 400, receipt=key, password="short")
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            statuses = sorted(
                pool.map(
                    lambda _: call(
                        origin, {"action": "finish", "receipt": key, "password": pw}
                    )[0],
                    range(2),
                )
            )
        assert statuses == [200, 409], statuses
        assert check("status", receipt=key)["state"] == "created"
        status, new_user = login(origin, "bravo", pw)
        assert status == 200
        assert (
            call(origin, None, token, path="/_matrix/client/v3/account/whoami")[1][
                "user_id"
            ]
            == "@alpha:hf.test"
        )
        check("finish", 409, receipt=key, password=pw)
        print(
            "PASS: signup closed, pending blocked, admin-only approval, single-use completion and real login"
        )
        member_login = new_user["access_token"]
        check("queue", 403, member_login)
        assert (
            call(origin, None, member_login, path="/_matrix/client/v3/joined_rooms")[1][
                "joined_rooms"
            ]
            == []
        )
        y = check("apply", username="charlie")
        check("decide", auth=token, id=y["id"], decision="deny")
        check("finish", 409, receipt=y["receipt"], password=pw)
        assert check("status", receipt=y["receipt"])["state"] == "denied"
        denied_status = login(origin, "charlie", pw)[0]
        assert denied_status in (401, 403), denied_status
        queue = check("queue", auth=token)
        assert not queue["requests"]
        assert len(queue["audit"]) >= 3
        assert not any(
            s in json.dumps(queue) for s in [key, pw, y["receipt"], "voice test"]
        )
    with homeserver(secrets.token_urlsafe(32)) as origin:
        check("apply", 400, username="unsafe", admin=True)
        check("apply", 400, username="unsafe", note="bad\u202etext")
        display, note = "🚀" * 32, "🚀" * 150
        overflow = [
            call(origin, dict(action="apply", username=name, **fields))[0]
            for name, fields in (
                ("longdisplay", {"display": display + "x"}),
                ("longnote", {"note": note + "x"}),
            )
        ]
        assert overflow == [400, 400], overflow
        check("apply", username="boundary", display=display, note=note)
        print("PASS: UTF-16 display and note limits enforced at 64 and 300 units")
        for _ in range(10):
            response = call(origin, {"action": "apply", "username": "bad name"})[0]
            if response == 429:
                break
            assert response == 400
        assert response == 429
        print("PASS: no automatic rooms, role, unsafe note, or unbounded signup burst")
        print(
            "PASS: denied user blocked, stale actions rejected, secrets absent from audit"
        )
    secret = secrets.token_urlsafe(32)
    # Scope the fault to this disposable Synapse's SQLite database.
    with (
        tempfile.TemporaryDirectory() as root,
        patch.object(tempfile, "tempdir", root),
        homeserver(secret) as origin,
    ):
        token = login(origin, "alpha", seed(origin, secret))[1]["access_token"]
        request = check("apply", username="delta", display="Delta", note="test")
        check("decide", auth=token, id=request["id"], decision="approve")
        key = request["receipt"]
        pw = secrets.token_urlsafe(25)
        (database,) = Path(root).glob("hf-synapse-*/homeserver.db")
        with closing(sqlite3.connect(database)) as db:
            db.execute("""
                CREATE TRIGGER fail_completion BEFORE UPDATE OF state ON hail_applications
                WHEN NEW.state='created' BEGIN SELECT RAISE(ABORT, 'test'); END
            """)
            check("finish", 503, receipt=key, password=pw)
            db.execute("DROP TRIGGER fail_completion")
            assert db.execute("SELECT state FROM hail_applications").fetchone() == (
                "creating",
            )
            state = check("status", receipt=key)["state"]
            assert state == "interrupted", state
            assert db.execute(
                "SELECT state,display,note FROM hail_applications"
            ).fetchone() == ("interrupted", "", "")
        check("finish", 409, receipt=key, password=secrets.token_urlsafe(25))
        assert login(origin, "delta", pw)[0] == 200
        assert check("status", receipt=key)["state"] == "interrupted"
        print("PASS: completion failure recovered without restart or password reset")


if __name__ == "__main__":
    test()
