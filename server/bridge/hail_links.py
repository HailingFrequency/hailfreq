"""Server-scoped onboarding links. Link codes and application receipts are distinct.

Called under the registration module's single-process lock. Uses are consumed
at application submission, not preview. A link never joins a room or call.
"""

import hashlib
import json
import re
import secrets
import time
import unicodedata

import hail_roles as ranks
from synapse.events import is_creator

SCHEMA = (
    "CREATE TABLE IF NOT EXISTS hail_links (id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, issuer TEXT NOT NULL, created BIGINT NOT NULL, expires BIGINT NOT NULL, max_uses INTEGER NOT NULL, used INTEGER NOT NULL, review INTEGER NOT NULL, starter TEXT NOT NULL, rooms TEXT NOT NULL, revoked INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS hail_claims (request_id TEXT PRIMARY KEY, link_id TEXT NOT NULL, account TEXT NOT NULL, existing INTEGER NOT NULL, delivery TEXT NOT NULL, UNIQUE(link_id,account))",
    "CREATE TABLE IF NOT EXISTS hail_member_roles (account TEXT NOT NULL, role_name TEXT NOT NULL, source_id TEXT NOT NULL, PRIMARY KEY(account,role_name))",
    "CREATE TABLE IF NOT EXISTS hail_link_events (link_id TEXT NOT NULL, actor TEXT NOT NULL, event TEXT NOT NULL, at_ms BIGINT NOT NULL)",
)
COLUMNS = "id,issuer,created,expires,max_uses,used,review,starter,rooms,revoked"
INVALID = (410, {"error": "Invitation unavailable"})
BAD = (400, {"error": "Invalid invitation settings"})
FORBIDDEN = (403, {"error": "Invitation permissions changed"})
ADMIN = ("issue", "links", "revoke")
MEMBER = ("mine", "redeem")
ACTIONS = (*ADMIN, *MEMBER, "preview")


def fingerprint(code):
    if not isinstance(code, str) or not re.fullmatch("HF2-[A-Za-z0-9_-]{24}", code):
        return None
    return hashlib.sha256(code.encode()).hexdigest()


def record(row):
    i, issuer, created, expires, limit, used, review, role, rooms, revoked = row
    return {
        "id": i,
        "issuer": issuer,
        "created": created,
        "expires": expires,
        "limit": limit,
        "used": used,
        "review": bool(review),
        "role": role,
        "rooms": json.loads(rooms),
        "revoked": bool(revoked),
    }


def event(tx, i, actor, action, now):
    tx.execute("INSERT INTO hail_link_events VALUES (?,?,?,?)", (i, actor, action, now))


def active(tx, fp, now):
    if not fp:
        return None
    tx.execute(
        "SELECT "
        + COLUMNS
        + " FROM hail_links WHERE fingerprint=? AND revoked=0 AND (expires=0 OR expires>?) AND (max_uses=0 OR used<max_uses)",
        (fp, now),
    )
    row = tx.fetchone()
    return record(row) if row else None


def issue(tx, actor, b, now):
    tx.execute(
        "SELECT COUNT(*) FROM hail_links WHERE revoked=0 AND (expires=0 OR expires>?) AND (max_uses=0 OR used<max_uses)",
        (now,),
    )
    if tx.fetchone()[0] >= 100:
        return (429, {"error": "Too many active invitations"})
    key = secrets.token_hex(16)
    code = "HF2-" + secrets.token_urlsafe(18)
    expiry = now + b["hours"] * 3600000 if b["hours"] else 0
    tx.execute(
        "INSERT INTO hail_links VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (
            key,
            fingerprint(code),
            actor,
            now,
            expiry,
            b["limit"],
            0,
            int(b["review"]),
            b["role"],
            json.dumps(b["rooms"]),
            0,
        ),
    )
    event(tx, key, actor, "issued", now)
    return 200, {"id": key, "code": code}


def listing(tx, now):
    tx.execute(
        "SELECT "
        + COLUMNS
        # Keep up to 100 issuable links plus up to 250 outstanding claims
        # visible even if more recent exhausted or revoked links exist.
        + " FROM hail_links ORDER BY CASE WHEN revoked=0 AND (expires=0 OR expires>?) AND (max_uses=0 OR used<max_uses OR id IN (SELECT c.link_id FROM hail_claims c JOIN hail_applications a ON c.request_id=a.id WHERE a.state IN ('pending','approved') AND a.until_ms>?)) THEN 0 ELSE 1 END, created DESC,id LIMIT 350",
        (now, now),
    )
    links = [record(r) for r in tx.fetchall()]
    tx.execute(
        "SELECT link_id,actor,event,at_ms FROM hail_link_events ORDER BY at_ms DESC LIMIT 100"
    )
    return 200, {
        "links": links,
        "events": [
            {"id": i, "actor": a, "event": e, "at": t} for i, a, e, t in tx.fetchall()
        ],
    }


def revoke(tx, i, actor, now):
    tx.execute("UPDATE hail_links SET revoked=1 WHERE id=? AND revoked=0", (i,))
    if not tx.rowcount:
        return INVALID
    tx.execute(
        "UPDATE hail_applications SET state='denied',note='',display='' WHERE state IN ('pending','approved') AND id IN (SELECT request_id FROM hail_claims WHERE link_id=?)",
        (i,),
    )
    event(tx, i, actor, "revoked", now)
    return 200, {"revoked": True}


def reserve(tx, code, rid, account, existing, now):
    link = active(tx, fingerprint(code), now)
    if not link:
        return None
    i = link["id"]
    tx.execute(
        "SELECT request_id FROM hail_claims WHERE link_id=? AND account=?", (i, account)
    )
    if tx.fetchone():
        return False
    tx.execute(
        "UPDATE hail_links SET used=used+1 WHERE id=? AND revoked=0 AND (expires=0 OR expires>?) AND (max_uses=0 OR used<max_uses)",
        (i, now),
    )
    if tx.rowcount != 1:
        return None
    tx.execute(
        "INSERT INTO hail_claims VALUES (?,?,?,?,?)",
        (rid, i, account, int(existing), "waiting"),
    )
    event(tx, i, account, "claimed", now)
    return link


def source(tx, rid):
    tx.execute("SELECT link_id,existing FROM hail_claims WHERE request_id=?", (rid,))
    row = tx.fetchone()
    if not row:
        return None
    tx.execute("SELECT " + COLUMNS + " FROM hail_links WHERE id=?", (row[0],))
    return {**record(tx.fetchone()), "existing": bool(row[1])}


def mine(tx, account):
    tx.execute(
        "SELECT role_name FROM hail_member_roles WHERE account=? AND role_name IN ('Guest','Recruit','Member') ORDER BY role_name",
        (account,),
    )
    roles = [r[0] for r in tx.fetchall()]
    tx.execute(
        "SELECT a.state,c.delivery,c.link_id,c.request_id FROM hail_claims c JOIN hail_applications a ON c.request_id=a.id WHERE c.account=? ORDER BY CASE WHEN a.state='pending' THEN 0 ELSE 1 END,a.at_ms DESC LIMIT 10",
        (account,),
    )
    return 200, {
        "roles": roles,
        "claims": [
            {"state": s, "delivery": d, "id": i, "requestId": rid}
            for s, d, i, rid in tx.fetchall()
        ],
    }


def grant(tx, rid):
    link = source(tx, rid)
    if not link:
        return
    tx.execute("SELECT account FROM hail_claims WHERE request_id=?", (rid,))
    account = tx.fetchone()[0]
    if link["role"]:
        tx.execute(
            "INSERT INTO hail_member_roles VALUES (?,?,?) ON CONFLICT (account,role_name) DO NOTHING",
            (account, link["role"], link["id"]),
        )
    tx.execute(
        "UPDATE hail_claims SET delivery=? WHERE request_id=?",
        ("incomplete" if link["rooms"] else "none", rid),
    )
    ranks.accepted(tx, account, link["role"], link["issuer"])
    event(tx, link["id"], account, "accepted", int(time.time() * 1000))


def delivered(tx, rid):
    tx.execute("UPDATE hail_claims SET delivery='sent' WHERE request_id=?", (rid,))


def room_list(rooms):
    if not isinstance(rooms, list) or len(rooms) > 5:
        return False
    seen = set()
    for room in rooms:
        if not isinstance(room, dict) or set(room) != {"id", "name"}:
            return False
        i, n = room["id"], room["name"]
        if not isinstance(i, str) or not re.fullmatch(r"![!-~]{1,254}", i) or i in seen:
            return False
        if (
            not isinstance(n, str)
            or not n.strip()
            or len(n) > 128
            or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in n)
            or len(n.encode("utf-16-le")) > 256
        ):
            return False
        seen.add(i)
    return True


async def entitled(api, issuer):
    u = await api.get_userinfo_by_id(issuer)
    return (
        u
        and u.is_admin
        and not (
            u.is_deactivated
            or u.locked
            or u.suspended
            or u.is_guest
            or u.is_shadow_banned
        )
    )


async def check_rooms(api, issuer, rooms, recipient=None):
    if not room_list(rooms) or not await entitled(api, issuer):
        return None
    targets = []
    for pos, room in enumerate(rooms):
        types = [
            "m.room.create",
            "m.room.join_rules",
            "m.room.power_levels",
            "m.room.name",
            "m.room.encryption",
            "org.hailfreq.net.priority",
            "org.hailfreq.channel.type",
            "org.hailfreq.ship.type",
            "org.hailfreq.operation",
            "org.hailfreq.net.broadcast",
            "m.room.tombstone",
        ]
        query = [(k, "") for k in types] + [("m.room.member", issuer)]
        if not pos:
            query.extend(("m.space.child", item["id"]) for item in rooms[1:])
        if recipient:
            query.append(("m.room.member", recipient))
        state = await api.get_room_state(room["id"], query)

        def value(kind, key="", events=state):
            e = events.get((kind, key))
            return e.content if e else {}

        create = state.get(("m.room.create", ""))
        if not create or value("m.room.member", issuer).get("membership") != "join":
            return None
        power = value("m.room.power_levels")
        level = power.get("users", {}).get(issuer, power.get("users_default", 0))
        implicit_power = (
            create.room_version.msc4289_creator_power_enabled
            and is_creator(create, issuer)
        )
        if not implicit_power and level < max(50, power.get("invite", 0)):
            return None
        if (
            value("m.room.join_rules").get("join_rule") != "invite"
            or value("m.room.encryption").get("algorithm") != "m.megolm.v1.aes-sha2"
            or value("m.room.name").get("name") != room["name"]
        ):
            return None
        if any(
            (tag, "") in state
            for tag in (
                "org.hailfreq.operation",
                "org.hailfreq.ship.type",
                "m.room.tombstone",
            )
        ) or value("org.hailfreq.net.broadcast").get("value"):
            return None
        if not pos:
            if (
                create.content.get("type") != "m.space"
                or ("org.hailfreq.net.priority", "") not in state
            ):
                return None
            if any(
                not value("m.space.child", item["id"]).get("via") for item in rooms[1:]
            ):
                return None
        elif value("org.hailfreq.channel.type").get("value") not in (
            "text",
            "voice",
            "voice-room",
        ):
            return None
        member = (
            value("m.room.member", recipient).get("membership") if recipient else None
        )
        if member == "ban":
            return None
        if member not in ("invite", "join"):
            targets.append(room["id"])
    return targets


async def deliver(service, link, rid, account):
    if not link or not link["rooms"]:
        return "none"
    try:
        issuer = link["issuer"]
        rooms = link["rooms"]
        for item in rooms:
            targets = await check_rooms(service.api, issuer, rooms, account)
            if targets is None:
                return "incomplete"
            if item["id"] in targets:
                await service.api.update_room_membership(
                    issuer, account, item["id"], "invite"
                )
        await service.db(delivered, rid)
        return "sent"
    except Exception:  # noqa: BLE001 - never repeat account creation after a partial invite
        return "incomplete"


async def handle(service, actor, action, b, now):
    if action == "issue":
        if (
            set(b) != {"action", "hours", "limit", "role", "rooms", "review"}
            or type(b["hours"]) is not int
            or b["hours"] not in (0, 1, 24, 168, 720)
            or type(b["limit"]) is not int
            or not 0 <= b["limit"] <= 100
            or type(b["review"]) is not bool
            or b["role"] not in ("", "Guest", "Recruit", "Member")
            or not room_list(b["rooms"])
        ):
            return BAD
        if await check_rooms(service.api, actor, b["rooms"]) is None:
            return FORBIDDEN
        return await service.db(issue, actor, b, now)
    if action == "links":
        return await service.db(listing, now)
    if action == "revoke":
        if not isinstance(b.get("id"), str) or not re.fullmatch(
            "[0-9a-f]{32}", b["id"]
        ):
            return BAD
        return await service.db(revoke, b["id"], actor, now)
    if action == "mine":
        await service.db(service.cleanup, now)
        return await service.db(mine, actor)
    if set(b) != {"action", "code"}:
        return BAD
    link = await service.db(active, fingerprint(b["code"]), now)
    if (
        not link
        or await check_rooms(service.api, link["issuer"], link["rooms"]) is None
    ):
        return INVALID
    if action == "preview":
        return 200, link
    if actor == link["issuer"]:
        return BAD
    name = actor[1:].split(":", 1)[0]
    # Already authenticated by Synapse. Never reapply the new signup policy.
    if not name or len(name) > 255 or any(ord(c) < 32 or ord(c) == 127 for c in name):
        return BAD
    return await service.enroll(name, "", "", b["code"], actor)
