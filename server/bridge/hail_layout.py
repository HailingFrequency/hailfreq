"""Owner-managed lounge bindings, shared with the role directory.

Registration dispatch holds service.lock across validation and commit. Matrix
writes can be nested in registration (e.g. invitations), so event checks read
committed policy in a DB interaction and never acquire that lock themselves.
"""

import json
import re

import hail_roles as ranks
from synapse.api.errors import SynapseError
from synapse.types import UserID

ACTIONS = ("layoutState", "layoutSave", "layoutInspect", "voiceAccess", "voiceKick")
BAD = (400, {"error": "Invalid channel layout"})
DENY = (403, {"error": "Channel access denied"})
STALE = (409, {"error": "Review the latest roles and channels first"})


def initialize(tx):
    tx.execute(
        "CREATE TABLE IF NOT EXISTS hail_layout (room_id TEXT PRIMARY KEY, "
        "parent_id TEXT NOT NULL, ordinal INTEGER NOT NULL, name TEXT NOT NULL, "
        "kind TEXT NOT NULL, synced INTEGER NOT NULL, rules TEXT NOT NULL)"
    )


def categories(tx):
    tx.execute(
        "SELECT room_id,parent_id,name,kind,synced,rules FROM hail_layout ORDER BY ordinal"
    )
    groups = {}
    for room_id, parent, name, kind, synced, rules in tx.fetchall():
        item = {"id": room_id, "name": name, "rules": json.loads(rules)}
        if parent:
            groups[parent]["channels"].append(
                {**item, "kind": kind, "synced": bool(synced)}
            )
        else:
            groups[room_id] = {**item, "channels": []}
    return list(groups.values())


def snapshot(actor, owner, revision, groups):
    return 200, {
        "actor": actor,
        "owner": actor == owner,
        "revision": revision,
        "categories": groups,
    }


PRIORITY = "org.hailfreq.net.priority"
CHANNEL = "org.hailfreq.channel.type"
BROADCAST = "org.hailfreq.net.broadcast"
EXCLUDED = (
    "m.room.tombstone",
    ranks.OPERATION,
    ranks.ORGANIZATION,
    "org.hailfreq.ship.type",
    "org.hailfreq.roster",
    "org.hailfreq.lead.room",
)
MEMBER = "m.room.member"
MEGOLM = "m.megolm.v1.aes-sha2"


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"![!-~]{1,254}", value)


DEFAULT = {"view", "send", "connect", "speak", "listen"}
ELEVATED = {"moderate", "kick", "ban", "mute", "deafen", "move", "manage"}
RIGHTS = sorted(DEFAULT | ELEVATED | {"invite"})
EVERYONE = "@everyone"


async def member(api, subject):
    if not ranks.valid_text(subject, 255):
        return False
    try:
        user = UserID.from_string(subject)
    except (ValueError, SynapseError):
        return False
    return bool(
        user.localpart
        and user.to_string() == subject
        and api.is_mine(user)
        and ranks.active(await api.get_userinfo_by_id(subject))
    )


def valid_rules(rules, by_id):
    if not isinstance(rules, dict):
        return False
    for subject, row in rules.items():
        if subject in ranks.STARTERS and subject != EVERYONE:
            return False
        if (
            not isinstance(subject, str)
            or not isinstance(row, dict)
            or any(k not in RIGHTS or type(v) is not bool for k, v in row.items())
        ):
            return False
        # Starter labels and cosmetic roles are assignable by delegates or
        # onboarding links. Don't turn them into moderation credentials.
        if (
            subject in by_id
            and not by_id[subject]["permissions"]
            and any(row.get(k) for k in ELEVATED)
        ):
            return False
    return True


def valid_list(groups, by_id):
    if not isinstance(groups, list) or len(groups) > 50:
        return False
    ids = set()
    group_names = set()

    def valid(item, fields):
        if not isinstance(item, dict) or set(item) != {"id", "name", "rules"} | fields:
            return False
        rid = item["id"]
        if not valid_id(rid) or rid in ids or len(ids) >= len(groups) + 200:
            return False
        ids.add(rid)
        return (
            bool(item["name"])
            and ranks.valid_text(item["name"], 160)
            and valid_rules(item["rules"], by_id)
        )

    for group in groups:
        if not valid(group, {"channels"}) or not isinstance(group["channels"], list):
            return False
        name = ranks.folded(group["name"])
        if name in group_names:
            return False
        group_names.add(name)
        for channel in group["channels"]:
            if (
                not valid(channel, {"kind", "synced"})
                or type(channel["synced"]) is not bool
                or channel["kind"] not in ("text", "voice")
                or (channel["synced"] and channel["rules"])
            ):
                return False
    return True


def flatten(groups):
    for group in groups:
        yield "", group
        for channel in group["channels"]:
            yield group["id"], channel


def content(state, kind, key=""):
    event = state.get((kind, key))
    return event.content if event else {}


async def binding(api, owner, room, new):
    if ":" in room["id"] and room["id"].partition(":")[2] != owner.partition(":")[2]:
        return False
    kinds = (
        "m.room.create",
        "m.room.join_rules",
        "m.room.encryption",
        "m.room.name",
        "m.room.power_levels",
        "m.room.history_visibility",
        PRIORITY,
        CHANNEL,
        BROADCAST,
        *EXCLUDED,
    )
    keys = [(k, "") for k in kinds] + [(MEMBER, owner)]
    keys.extend(("m.space.child", c["id"]) for c in room.get("channels", []))
    state = await api.get_room_state(room["id"], keys)
    create = state.get(("m.room.create", ""))
    if (
        not create
        or (new and create.sender != owner)
        or content(state, MEMBER, owner).get("membership") != "join"
        or content(state, "m.room.join_rules").get("join_rule") != "invite"
        or content(state, "m.room.encryption").get("algorithm") != MEGOLM
        or content(state, "m.room.history_visibility").get(
            "history_visibility", "shared"
        )
        not in ("shared", "invited", "joined")
        or (new and content(state, "m.room.name").get("name") != room["name"])
        or any((kind, "") in state for kind in EXCLUDED)
        or content(state, BROADCAST).get("value", False) is not False
    ):
        return False
    # V12 gives the creator implicit power. In earlier rooms creation alone
    # does not imply that the owner can still invite or remove members.
    if create.sender != owner or not create.room_version.msc4289_creator_power_enabled:
        power = content(state, "m.room.power_levels")
        level = power.get("users", {}).get(owner, power.get("users_default", 0))
        needed = (50, power.get("invite", 0), power.get("kick", 50))
        if any(type(i) is not int for i in (level, *needed)) or level < max(needed):
            return False
    if "kind" in room:
        expected = "text" if room["kind"] == "text" else "voice-room"
        return (
            not create.content.get("type")
            and (PRIORITY, "") not in state
            and content(state, CHANNEL).get("value") == expected
        )
    priority = content(state, PRIORITY).get("value")
    if (
        create.content.get("type") != "m.space"
        or (CHANNEL, "") in state
        or type(priority) is not int
        or not 0 <= priority <= 100
    ):
        return False
    for child in room["channels"]:
        via = content(state, "m.space.child", child["id"]).get("via")
        if not isinstance(via, (list, tuple)) or owner.partition(":")[2] not in via:
            return False
    return True


def save(tx, actor, revision, groups):
    owner, current, _ = ranks.policy(tx)
    if actor != owner or revision != current:
        return STALE
    tx.execute("DELETE FROM hail_layout")
    for i, (parent, item) in enumerate(flatten(groups)):
        tx.execute(
            "INSERT INTO hail_layout VALUES (?,?,?,?,?,?,?)",
            (
                item["id"],
                parent,
                i,
                item["name"],
                item.get("kind", "category"),
                int(item.get("synced", False)),
                json.dumps(item["rules"]),
            ),
        )
    ranks.record(
        tx,
        actor,
        "layoutSave",
        f"{len(groups)} categories, {sum(len(g['channels']) for g in groups)} channels",
    )
    return snapshot(actor, owner, current + 1, groups)


def referenced_roles(tx):
    """Guard role deletion and delegated assignment/removal in ranks.write."""
    tx.execute("SELECT rules FROM hail_layout")
    return {
        key
        for row in tx.fetchall()
        for key in json.loads(row[0])
        if not key.startswith("@")
    }


def rules_for(tx, room_id):
    tx.execute(
        "SELECT r.synced,r.rules,p.rules FROM hail_layout r "
        "LEFT JOIN hail_layout p ON p.room_id=r.parent_id WHERE r.room_id=?",
        (room_id,),
    )
    row = tx.fetchone()
    if row is not None:
        return json.loads(row[2] if row[0] else row[1])
    return None


def resolve(owner, roles, ids, actor, rules):
    """Resolve policy only: the Matrix membership and power checks are separate."""
    rights = {r: r in DEFAULT for r in RIGHTS}
    reasons = dict.fromkeys(RIGHTS, "Default")
    if actor == owner:
        return {
            "rights": dict.fromkeys(RIGHTS, True),
            "reasons": dict.fromkeys(RIGHTS, "Community owner"),
        }

    def apply(who, label, match=None, protected=False):
        for key, value in rules.get(who, {}).items():
            if value and key in ELEVATED and not protected:
                continue
            if match is None or value is match:
                rights[key] = value
                reasons[key] = label

    apply(EVERYONE, EVERYONE)
    for decision in (False, True):
        for role in roles:
            rid = role["id"]
            if rid in ids and rid not in ranks.STARTERS:
                apply(rid, "Role: " + role["name"], decision, bool(role["permissions"]))
    if actor:
        apply(actor, "Member: " + actor, protected=True)
    return {"rights": rights, "reasons": reasons}


def rights_for(tx, actor, room_id):
    """Return effective policy flags, or None for an unmanaged room."""
    rules = rules_for(tx, room_id)
    if rules is None:
        return None
    owner, _, roles = ranks.policy(tx)
    return resolve(owner, roles, ranks.assigned(tx, actor), actor, rules)["rights"]


async def joined(api, actor, room_id):
    state = await api.get_room_state(room_id, [(MEMBER, actor)])
    return content(state, MEMBER, actor).get("membership") == "join"


async def visible(service, actor, owner, roles, groups):
    ids = await service.db(ranks.assigned, actor)

    async def can_see(item, rules):
        rights = resolve(owner, roles, ids, actor, rules)["rights"]
        return rights["view"] and await joined(service.api, actor, item["id"])

    result = []
    for group in groups:
        if not await can_see(group, group["rules"]):
            continue
        children = []
        for child in group["channels"]:
            rules = group["rules"] if child["synced"] else child["rules"]
            if await can_see(child, rules):
                children.append({**child, "rules": {}})
        result.append({**group, "rules": {}, "channels": children})
    return result


async def voice_for(service, actor, room_id):
    rights = await service.db(rights_for, actor, room_id)
    if rights is None:
        # No additional restriction. The caller must still check Matrix auth.
        return {"managed": False, "connect": True, "listen": True, "speak": True}
    connect = (
        rights["view"]
        and rights["connect"]
        and await joined(service.api, actor, room_id)
    )
    return {
        "managed": True,
        "connect": connect,
        "listen": connect and rights["listen"],
        "speak": connect and rights["speak"],
    }


def membership_allowed(tx, event, state, owner, roles, rules, rights):
    actor, target = event.sender, event.state_key
    op = event.content.get("membership")
    if op == "join":
        return actor == target and rights["view"]
    if op == "invite":
        if not rights["invite"] or target.partition(":")[2] != owner.partition(":")[2]:
            return False
        ids = ranks.assigned(tx, target)
        return resolve(owner, roles, ids, target, rules)["rights"]["view"]
    if op not in ("ban", "leave") or target == owner:
        return False
    previous = content(state, MEMBER, target).get("membership")
    if op == "ban" or previous == "ban":
        return rights["ban"]
    return rights["kick"]


def state_allowed(event, state, owner, rights):
    if not rights["manage"]:
        return False
    kind = event.type
    if kind in EXCLUDED or kind in ("m.room.third_party_invite", CHANNEL, BROADCAST):
        return False
    if kind in ("m.room.message", "m.room.encrypted", "m.reaction"):
        return rights["send"]
    if kind == PRIORITY:
        value = event.content.get("value")
        return (PRIORITY, "") in state and type(value) is int and 0 <= value <= 100
    if kind == "m.room.encryption":
        return event.content.get("algorithm") == MEGOLM
    if kind == "m.room.history_visibility":
        return event.content.get("history_visibility") in (
            "joined",
            "shared",
            "invited",
        )
    if kind == "m.room.join_rules":
        return event.content.get("join_rule") == "invite"
    if kind == "m.room.power_levels":
        return event.sender == owner
    if kind == "m.space.child":
        via = event.content.get("via")
        return isinstance(via, (tuple, list)) and owner.partition(":")[2] in via
    return True


def event_allowed(tx, event, state):
    rules = rules_for(tx, event.room_id)
    if rules is None:
        return True
    actor = event.sender
    membership = event.type == MEMBER and event.is_state()
    # Leaving or rejecting an invitation must remain possible even after denial.
    if (
        membership
        and actor == event.state_key
        and event.content.get("membership") == "leave"
    ):
        return True
    owner, _, roles = ranks.policy(tx)
    rights = resolve(owner, roles, ranks.assigned(tx, actor), actor, rules)["rights"]
    if not rights["view"]:
        return False
    if membership:
        return membership_allowed(tx, event, state, owner, roles, rules, rights)
    # A policy write commits before the Matrix leave events. Do not deliver
    # new traffic to denied viewers in that gap or after an interrupted kick.
    if any(row.get("view") is False for row in rules.values()):
        viewers = [
            key
            for (kind, key), member_event in state.items()
            if kind == MEMBER
            and member_event.content.get("membership") == "join"
            and key != owner
        ]
        if viewers and denied_members(tx, event.room_id, viewers):
            return False
    if event.type == "m.room.redaction":
        target = (
            event.content if event.room_version.updated_redaction_rules else event
        ).get("redacts")
        if not isinstance(target, str):
            return False
        # Pin the same event ID field as Synapse v11+ or legacy room auth.
        # Moderation is for timeline events, never stripping state bindings.
        tx.execute(
            "SELECT sender FROM events WHERE event_id=? AND room_id=? AND state_key IS NULL",
            (target, event.room_id),
        )
        row = tx.fetchone()
        return bool(
            row and (rights["moderate"] or (rights["send"] and row[0] == actor))
        )
    if event.is_state():
        return state_allowed(event, state, owner, rights)
    # Gate all timeline formats, not just plaintext and encrypted chat.
    return rights["send"]


async def check_event(service, event, state):
    try:
        return await service.db(event_allowed, event, state)
    except Exception:  # noqa: BLE001 - a failed lookup is not an unmanaged room
        return False


def denied_members(tx, room_id, accounts):
    """Filter a supplied list of current joins/invites for the eviction pass."""
    rules = rules_for(tx, room_id)
    if rules is None:
        return []
    owner, _, roles = ranks.policy(tx)
    return [
        actor
        for actor in accounts
        if not resolve(owner, roles, ranks.assigned(tx, actor), actor, rules)["rights"][
            "view"
        ]
    ]


async def handle(service, actor, b):
    if not ranks.active(await service.api.get_userinfo_by_id(actor)):
        return DENY
    action = b["action"]
    if action == "voiceKick":
        if (
            set(b) != {"action", "roomId", "target"}
            or not valid_id(b["roomId"])
            or not isinstance(b["target"], str)
            or not b["target"].startswith("@")
        ):
            return BAD
        room = b["roomId"]
        if not await joined(service.api, actor, room):
            return DENY
        rights = await service.db(rights_for, actor, room)
        owner, _, _ = await service.db(ranks.policy)
        allowed = actor != b["target"] and (
            rights is None
            or (rights["view"] and rights["kick"] and b["target"] != owner)
        )
        return 200, {**await voice_for(service, actor, room), "allowed": allowed}
    if action == "voiceAccess":
        if set(b) != {"action", "roomId"} or not valid_id(b["roomId"]):
            return BAD
        return 200, await voice_for(service, actor, b["roomId"])
    owner, rev, roles = await service.db(ranks.policy)
    if action == "layoutState" and set(b) == {"action"}:
        groups = await service.db(categories)
        if actor != owner:
            groups = await visible(service, actor, owner, roles, groups)
        return snapshot(actor, owner, rev, groups)
    if action in ("layoutSave", "layoutInspect") and actor != owner:
        return DENY
    by_id = {r["id"]: r for r in roles}
    if action == "layoutInspect" and set(b) == {"action", "roomId", "subject"}:
        subject = b["subject"]
        if not valid_id(b["roomId"]) or not isinstance(subject, str):
            return BAD
        rules = await service.db(rules_for, b["roomId"])
        if rules is None:
            return BAD
        if subject in by_id:
            return 200, resolve(owner, roles, {subject}, None, rules)
        if not await member(service.api, subject):
            return BAD
        ids = await service.db(ranks.assigned, subject)
        return 200, resolve(owner, roles, ids, subject, rules)
    if action == "layoutSave" and set(b) == {"action", "revision", "categories"}:
        if type(b["revision"]) is not int or b["revision"] != rev:
            return STALE
        groups = b["categories"]
        if not valid_list(groups, by_id):
            return BAD
        subjects = {subject for _, room in flatten(groups) for subject in room["rules"]}
        for subject in subjects - by_id.keys():
            if not await member(service.api, subject):
                return BAD
        # A transfer of community ownership does not transfer Matrix creator
        # power. Keep established bindings immutable, including the parent,
        # but let the new owner tighten policy without recreating old rooms.
        old = {
            r["id"]: (p, r.get("kind"))
            for p, r in flatten(await service.db(categories))
        }
        proposed = {r["id"]: (p, r.get("kind")) for p, r in flatten(groups)}
        if not old.items() <= proposed.items():
            return BAD
        for _, room in flatten(groups):
            new = room["id"] not in old
            added_child = any(c["id"] not in old for c in room.get("channels", []))
            if (new or added_child) and not await binding(
                service.api, actor, room, new
            ):
                return DENY
        return await service.db(save, actor, rev, groups)
    return BAD
