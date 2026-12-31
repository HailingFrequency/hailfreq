"""Owner-managed lounge bindings, shared with the role directory.

Registration dispatch holds service.lock across validation and commit. Matrix
writes can be nested in registration (e.g. invitations), so event checks read
committed policy in a DB interaction and never acquire that lock themselves.
"""

import json
import re
from typing import NamedTuple

import hail_roles as ranks
from synapse.api.errors import SynapseError
from synapse.event_auth import get_user_power_level
from synapse.types import UserID

ACTIONS = (
    "layoutState",
    "layoutSave",
    "layoutAccess",
    "layoutDirectory",
    "layoutRequest",
    "layoutInspect",
    "layoutCreate",
    "voiceAccess",
    "voiceKick",
)
BAD = (400, {"error": "Invalid channel layout"})
DENY = (403, {"error": "Channel access denied"})
STALE = (409, {"error": "Review the latest roles and channels first"})


def initialize(tx):
    tx.execute(
        "CREATE TABLE IF NOT EXISTS hail_layout (room_id TEXT PRIMARY KEY, "
        "parent_id TEXT NOT NULL, ordinal INTEGER NOT NULL, name TEXT NOT NULL, "
        "kind TEXT NOT NULL, synced INTEGER NOT NULL, rules TEXT NOT NULL)"
    )
    # Legacy layoutSave replaces the bindings, never these opt-in selections.
    tx.execute(
        "CREATE TABLE IF NOT EXISTS hail_channel_access (room_id TEXT PRIMARY KEY, "
        "mode TEXT NOT NULL)"
    )
    tx.execute(
        "CREATE TABLE IF NOT EXISTS hail_layout_evictions (room_id TEXT NOT NULL, "
        "account TEXT NOT NULL, event_id TEXT NOT NULL, PRIMARY KEY(room_id,account))"
    )


def record_eviction(tx, room, account, event_id):
    # Only an exact policy-generated leave can be reversed by a fresh request.
    # Never trust a client-supplied reason string to distinguish a manual kick.
    tx.execute(
        "INSERT INTO hail_layout_evictions VALUES (?,?,?) "
        "ON CONFLICT (room_id,account) DO UPDATE SET event_id=excluded.event_id",
        (room, account, event_id),
    )


def policy_eviction(tx, room, account, event_id):
    tx.execute(
        "SELECT 1 FROM hail_layout_evictions WHERE room_id=? AND account=? AND event_id=?",
        (room, account, event_id),
    )
    return tx.fetchone() is not None


def channel_access(tx):
    result = {"published": [], "archived": []}
    tx.execute(
        "SELECT a.room_id,a.mode FROM hail_channel_access a "
        "JOIN hail_layout r ON r.room_id=a.room_id ORDER BY r.ordinal"
    )
    for room, mode in tx.fetchall():
        result[mode].append(room)
    return result


def categories(tx, target=None):
    query = "SELECT room_id,parent_id,name,kind,synced,rules FROM hail_layout"
    if target:
        # Invite creation, acceptance and pending-invite reconciliation only
        # need the requested binding and its parent, not every room's ACL.
        tx.execute(
            query + " WHERE room_id=? OR room_id=(SELECT parent_id FROM hail_layout "
            "WHERE room_id=?) ORDER BY ordinal",
            (target, target),
        )
    else:
        tx.execute(query + " ORDER BY ordinal")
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


def snapshot(actor, owner, revision, groups, access):
    return 200, {
        "actor": actor,
        "owner": actor == owner,
        **({"importRooms": True} if actor == owner else {}),
        "revision": revision,
        "categories": groups,
        "channelAccess": access
        if actor == owner
        else {"published": [], "archived": []},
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
REQUESTED = "org.hailfreq.channel.requested"
WITHDRAW_REQUEST = "org.hailfreq.channel.withdraw_request"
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


def channel_role(role):
    return (
        role["id"] not in ranks.STARTERS
        and role.get("kind", "legacy") in ("legacy", "membership", "supplementary")
        and not role.get("selfAssignable", False)
    )


def moderation_role(role):
    # Supplementary creation privileges are not moderation credentials.
    return role.get("kind", "legacy") in ("legacy", "membership") and bool(
        role["permissions"]
    )


class Requirements(NamedTuple):
    minimum: str
    mode: str
    extras: set


def requirements(rules, by_id):
    """Reserved subjects are constraints, never grants or Matrix accounts."""
    minimum = mode = ""
    extras = set()
    for subject, row in rules.items():
        if not isinstance(subject, str):
            return None
        if not subject.startswith("!"):
            continue
        key, _, rid = subject.partition(":")
        role = by_id.get(rid)
        if (
            not role
            or not channel_role(role)
            or not isinstance(row, dict)
            or len(row) != 1
            or row.get("view") is not True
        ):
            return None
        if key == "!hf.minimum" and not minimum and role.get("kind") == "membership":
            minimum = rid
        elif (
            key in ("!hf.any", "!hf.all")
            and mode in ("", key)
            and role.get("kind") == "supplementary"
        ):
            mode = key
            extras.add(rid)
        else:
            return None
    return Requirements(minimum, mode, extras)


def qualifying_memberships(roles, minimum):
    # Only memberships count. Rank never implies ordinary ACL grants below it.
    for role in roles:
        if role.get("kind") == "membership" and channel_role(role):
            yield role["id"]
            if role["id"] == minimum:
                break


def requirement_denial(roles, ids, rules):
    if not any(key.startswith("!") for key in rules):
        return None
    by_id = {role["id"]: role for role in roles}
    required = requirements(rules, by_id)
    if required is None:
        return "Invalid View requirements"
    minimum, mode, extras = required
    if minimum and not any(r in ids for r in qualifying_memberships(roles, minimum)):
        return "Minimum membership: " + by_id[minimum]["name"]
    if extras:
        matches = all if mode == "!hf.all" else any
        if not matches(r in ids for r in extras):
            names = ", ".join(r["name"] for r in roles if r["id"] in extras)
            return ("Requires ALL: " if matches is all else "Requires ANY: ") + names
    return None


def valid_rules(rules, by_id):
    if not isinstance(rules, dict) or requirements(rules, by_id) is None:
        return False
    for subject, row in rules.items():
        if subject != EVERYONE and (
            subject in ranks.STARTERS
            or (subject in by_id and not channel_role(by_id[subject]))
        ):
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
            and not moderation_role(by_id[subject])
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
        if not isinstance(item, dict):
            return False
        if item.get("requirementsReviewed") is True:
            fields = fields | {"requirementsReviewed"}
        if set(item) != {"id", "name", "rules"} | fields:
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


async def binding_state(api, owner, room, actor=None):
    if ":" in room["id"] and room["id"].partition(":")[2] != owner.partition(":")[2]:
        return {}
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
    if actor and actor != owner:
        keys.append((MEMBER, actor))
    return await api.get_room_state(room["id"], keys)


async def binding(api, owner, room, new, *, require_creator=False):
    state = await binding_state(api, owner, room)
    return valid_binding(state, owner, room, new, require_creator=require_creator)


def valid_binding(state, owner, room, new, *, require_creator=False):
    create = state.get(("m.room.create", ""))
    if (
        not create
        or ((new or require_creator) and create.sender != owner)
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


def managed_category(tx, room_id):
    tx.execute(
        "SELECT 1 FROM hail_layout WHERE room_id=? AND parent_id='' AND kind='category'",
        (room_id,),
    )
    return tx.fetchone() is not None


def import_config(kind, name):
    """Fixed layoutApply.ts profile. Never forward caller-supplied Matrix options."""

    def event(key, **content):
        return {"type": key, "state_key": "", "content": content}

    creation = {"m.federate": False}
    initial = [
        event("m.room.encryption", algorithm=MEGOLM),
        event("m.room.history_visibility", history_visibility="joined"),
    ]
    if kind == "category":
        creation["type"] = "m.space"
        initial.extend(
            [
                event(PRIORITY, value=1),
                event("org.hailfreq.net.name", value=name),
                event("org.hailfreq.net.color", value="#65C7DB"),
            ]
        )
    else:
        initial.append(
            event(CHANNEL, value="voice-room" if kind == "voice" else "text")
        )
    return {
        "name": name,
        "visibility": "private",
        "preset": "private_chat",
        "invite": [],
        "creation_content": creation,
        "power_level_content_override": {"invite": 50},
        "initial_state": initial,
    }


async def create_room(service, actor, revision, b):
    if set(b) != {"action", "revision", "kind", "name", "parentId"}:
        return BAD
    kind, name, parent = b["kind"], b["name"], b["parentId"]
    if (
        type(b["revision"]) is not int
        or kind not in ("category", "text", "voice")
        or not name
        or not ranks.valid_text(name, 80)
        or (parent != "" if kind == "category" else not valid_id(parent))
    ):
        return BAD
    if b["revision"] != revision:
        return STALE
    if parent:
        managed = await service.db(managed_category, parent)
        if not await binding(
            service.api,
            actor,
            {"id": parent, "channels": []},
            new=False,
            require_creator=not managed,
        ):
            return DENY

    # Only this fixed operation spends the owner budget instead of the normal
    # Matrix createRoom bucket. Never return a retryable throttle after a write.
    if not service.reserve_import():
        return 429, {"error": "Room import limit reached"}
    room_id, _ = await service.api.create_room(
        actor, import_config(kind, name), ratelimit=False
    )
    result = {
        "actor": actor,
        "revision": revision,
        "roomId": room_id,
        "parentId": parent,
    }
    if parent:
        try:
            await service.api.create_and_send_event_into_room(
                {
                    "room_id": parent,
                    "sender": actor,
                    "type": "m.space.child",
                    "state_key": room_id,
                    "content": {"via": [actor.partition(":")[2]]},
                }
            )
        except Exception:  # noqa: BLE001 - creation succeeded; link may have committed
            return 503, {**result, "error": "Room created; link not confirmed"}
    return 200, result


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
    # Return only persisted fields, never the one-shot review acknowledgement.
    return snapshot(actor, owner, current + 1, categories(tx), channel_access(tx))


def access_change(tx, actor, body):
    if (
        set(body) != {"action", "revision", "published", "archived"}
        or type(body["revision"]) is not int
    ):
        return BAD
    owner, current, _ = ranks.policy(tx)
    if actor != owner or body["revision"] != current:
        return STALE
    groups = categories(tx)
    parents = {room["id"]: parent for parent, room in flatten(groups)}
    selected = {}
    for mode in ("published", "archived"):
        rooms = body[mode]
        if not isinstance(rooms, list) or len(rooms) > len(parents):
            return BAD
        for room in rooms:
            if not valid_id(room) or room not in parents or room in selected:
                return BAD
            selected[room] = mode
    if any(not parents[r] for r in body["archived"]) or any(
        parents[r] and selected.get(parents[r]) != "published"
        for r in body["published"]
    ):
        return BAD
    restoring = set(channel_access(tx)["archived"]).difference(body["archived"])
    return 200, (groups, selected, restoring)


def non_owner_members(state, owner):
    """Use the same set for archive eviction and restore confirmation."""
    return [
        account
        for (kind, account), event in state.items()
        if kind == MEMBER
        and account != owner
        and event.content["membership"] in ("join", "invite")
    ]


async def save_access(service, actor, body):
    status, change = await service.db(access_change, actor, body)
    if status != 200:
        return status, change
    groups, selected, restoring = change
    # Registration holds the policy lock. Archived rooms still reject new
    # joins/invites, so verify all removals before lifting any freeze.
    if restoring:
        service.retry_evictions = True
        blocked = 412, {"error": "Confirm channel removals before restoring"}
        for room in restoring:
            try:
                state = await service.api.get_room_state(room, [(MEMBER, None)])
                if (MEMBER, actor) not in state or non_owner_members(state, actor):
                    return blocked
            except Exception:  # noqa: BLE001 - unknown membership cannot prove removal
                return blocked
    return await service.db(commit_access, actor, body, groups, selected)


def commit_access(tx, actor, body, groups, selected):
    owner, current, _ = ranks.policy(tx)
    if actor != owner or body["revision"] != current:
        return STALE
    tx.execute("DELETE FROM hail_channel_access")
    for room, mode in selected.items():
        tx.execute("INSERT INTO hail_channel_access VALUES (?,?)", (room, mode))
    ranks.record(
        tx,
        actor,
        "layoutAccess",
        f"{len(body['published'])} published, {len(body['archived'])} archived",
    )
    return snapshot(actor, owner, current + 1, groups, channel_access(tx))


def referenced_roles(tx):
    """Guard role deletion and delegated assignment/removal in ranks.write."""
    tx.execute("SELECT rules FROM hail_layout")
    subjects = {key for (raw,) in tx.fetchall() for key in json.loads(raw)}
    protected = {key for key in subjects if not key.startswith(("@", "!"))}
    # A delegate assigning a higher membership would also grant access.
    minima = set()
    for subject in subjects:
        if subject.startswith("!"):
            key, _, rid = subject.partition(":")
            protected.add(rid)
            if key == "!hf.minimum":
                minima.add(rid)
    if minima:
        _, _, roles = ranks.policy(tx)
        for minimum in minima:
            protected.update(qualifying_memberships(roles, minimum))
    return protected


class RoomPolicy(NamedTuple):
    rules: dict
    parent: dict
    archived: bool

    def rights(self, owner, roles, ids, actor):
        # An independent child has its own ACL but cannot grant access past
        # a category View denial. Resolve each ACL's precedence separately.
        rights = resolve(owner, roles, ids, actor, self.rules)["rights"]
        if self.parent and rights["view"]:
            parent = resolve(owner, roles, ids, actor, self.parent)["rights"]
            rights["view"] = parent["view"]
        return rights

    def may_deny_view(self):
        return any(
            subject.startswith("!") or row.get("view") is False
            for rules in (self.rules, self.parent)
            for subject, row in rules.items()
        )


def room_policy(tx, room_id):
    tx.execute(
        "SELECT r.synced,r.rules,p.rules,a.mode,r.parent_id FROM hail_layout r "
        "LEFT JOIN hail_layout p ON p.room_id=r.parent_id "
        "LEFT JOIN hail_channel_access a ON a.room_id=r.room_id WHERE r.room_id=?",
        (room_id,),
    )
    row = tx.fetchone()
    if row is None:
        return None
    synced, rules, parent_rules, mode, parent_id = row
    parent = json.loads(parent_rules) if parent_id else {}
    if synced:
        return RoomPolicy(parent, {}, mode == "archived")
    return RoomPolicy(json.loads(rules), parent, mode == "archived")


def rules_for(tx, room_id):
    # layoutInspect previews the selected ACL, not eligibility to enter.
    policy = room_policy(tx, room_id)
    return policy.rules if policy else None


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
            if rid in ids and channel_role(role):
                apply(rid, "Role: " + role["name"], decision, moderation_role(role))
    if actor:
        apply(actor, "Member: " + actor, protected=True)
    if rights["view"]:
        denial = requirement_denial(roles, ids, rules)
        if denial:
            rights["view"] = False
            reasons["view"] = denial
    return {"rights": rights, "reasons": reasons}


def rights_for(tx, actor, room_id):
    """Return effective policy flags, or None for an unmanaged room."""
    policy = room_policy(tx, room_id)
    if policy is None:
        return None
    if policy.archived:
        return dict.fromkeys(RIGHTS, False)
    owner, _, roles = ranks.policy(tx)
    return policy.rights(owner, roles, ranks.assigned(tx, actor), actor)


async def joined(api, actor, room_id):
    state = await api.get_room_state(room_id, [(MEMBER, actor)])
    return content(state, MEMBER, actor).get("membership") == "join"


async def visible(service, actor, owner, roles, groups, archived):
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
            if child["id"] not in archived and await can_see(child, rules):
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


def membership_allowed(tx, event, state, owner, roles, policy, rights):
    actor, target = event.sender, event.state_key
    op = event.content.get("membership")
    if op == "join":
        return actor == target and rights["view"]
    if op == "invite":
        if not rights["invite"] or target.partition(":")[2] != owner.partition(":")[2]:
            return False
        ids = ranks.assigned(tx, target)
        return policy.rights(owner, roles, ids, target)["view"]
    if op not in ("ban", "leave") or target == owner:
        return False
    if WITHDRAW_REQUEST in event.content:
        # Match Synapse's state immediately before this leave, not another
        # preflight read. This condition never grants moderation authority.
        invite = state.get((MEMBER, target))
        if not (
            op == "leave"
            and actor == owner
            and invite
            and requested_invite(invite)
            and invite.event_id == event.content[WITHDRAW_REQUEST]
        ):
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
    policy = room_policy(tx, event.room_id)
    if policy is None:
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
    if policy.archived:
        # Freeze traffic immediately, including from the owner. Leave the
        # normal moderation checks in place for removals and redactions.
        if actor != owner:
            return False
        if membership:
            if event.content.get("membership") not in ("leave", "ban"):
                return False
        elif event.type != "m.room.redaction":
            return False
    rights = policy.rights(owner, roles, ranks.assigned(tx, actor), actor)
    if not rights["view"]:
        return False
    if membership:
        return membership_allowed(tx, event, state, owner, roles, policy, rights)
    # A policy write commits before the Matrix leave events. Do not deliver
    # new traffic to denied viewers in that gap or after an interrupted kick.
    if not policy.archived and policy.may_deny_view():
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


def requested_invite(event):
    return (
        event.content.get("membership") == "invite"
        and event.content.get(REQUESTED) is True
    )


async def request_current(service, invite):
    # The registration lock serializes policy changes, not ordinary Matrix
    # events. Check again at invite creation and when accepting that invite.
    actor, target = invite.state_key, invite.room_id
    owner, _, roles = await service.db(ranks.policy)
    if (
        invite.sender != owner
        or not await member(service.api, owner)
        or not await member(service.api, actor)
    ):
        return False
    groups = await service.db(directory_groups, owner, actor, roles, target)
    if not groups:
        return False
    current = await request_membership(service, owner, actor, groups[0], target)
    return bool(current)


async def check_event(service, event, state):
    try:
        if not await service.db(event_allowed, event, state):
            return False
        if event.type == MEMBER and event.is_state():
            if requested_invite(event):
                return await request_current(service, event)
            if event.content.get("membership") == "join":
                previous = state.get((MEMBER, event.state_key))
                if previous and requested_invite(previous):
                    return await request_current(service, previous)
        return True
    except Exception:  # noqa: BLE001 - a failed lookup is not an unmanaged room
        return False


def denied_members(tx, room_id, accounts):
    """Filter a supplied list of current joins/invites for the eviction pass."""
    policy = room_policy(tx, room_id)
    if policy is None:
        return []
    owner, _, roles = ranks.policy(tx)
    if policy.archived:
        return [account for account in accounts if account != owner]
    return [
        actor
        for actor in accounts
        if not policy.rights(owner, roles, ranks.assigned(tx, actor), actor)["view"]
    ]


def directory_groups(tx, owner, actor, roles, target):
    # A valid login (even a homeserver administrator) is not enrollment.
    if actor != owner:
        tx.execute("SELECT 1 FROM hail_people WHERE account=?", (actor,))
        if tx.fetchone() is None:
            return None
    selected = set(channel_access(tx)["published"])
    ids = ranks.assigned(tx, actor)

    def listed(room, rules):
        return (
            room["id"] in selected
            and resolve(owner, roles, ids, actor, rules)["rights"]["view"]
        )

    result = []
    for group in categories(tx, target):
        if not listed(group, group["rules"]):
            continue
        children = [
            {"id": child["id"], "name": child["name"], "kind": child["kind"]}
            for child in group["channels"]
            if listed(child, group["rules"] if child["synced"] else child["rules"])
        ]
        if not target or group["id"] == target or children:
            result.append(
                {"id": group["id"], "name": group["name"], "channels": children}
            )
    return result


async def directory_membership(service, owner, actor, room):
    state = await binding_state(service.api, owner, room, actor)
    if not valid_binding(state, owner, room, False):
        return None
    event = state.get((MEMBER, actor))
    # Never open a new grant that the owner cannot later revoke. Synapse's
    # comparison includes implicit v12 creators, not just explicit levels.
    if (
        actor != owner
        and content(state, MEMBER, actor).get("membership") != "join"
        and get_user_power_level(actor, state) >= get_user_power_level(owner, state)
    ):
        return None
    if not event:
        return "absent"
    current = event.content.get("membership")
    if current in ("join", "invite") or (
        current == "leave"
        and (
            event.sender == actor
            or await service.db(policy_eviction, room["id"], actor, event.event_id)
        )
    ):
        return current
    # Never turn a ban or a moderator's removal into a fresh invitation.
    return None


async def request_membership(service, owner, actor, group, target):
    parent = await directory_membership(service, owner, actor, group)
    if target == group["id"]:
        return parent
    if parent == "join":
        return await directory_membership(service, owner, actor, group["channels"][0])
    return None


async def directory(service, actor, owner, revision, roles, body):
    target = None
    if body["action"] == "layoutRequest":
        if (
            set(body) != {"action", "revision", "roomId"}
            or type(body["revision"]) is not int
            or not valid_id(body["roomId"])
        ):
            return BAD
        if body["revision"] != revision:
            return STALE
        target = body["roomId"]
    elif set(body) != {"action"}:
        return BAD
    if not await member(service.api, owner) or not await member(service.api, actor):
        return DENY
    groups = await service.db(directory_groups, owner, actor, roles, target)
    if groups is None:
        return DENY
    if target:
        if not groups:
            return DENY
        current = await request_membership(service, owner, actor, groups[0], target)
        if not current:
            return DENY
        if current not in ("join", "invite"):
            try:
                await service.api.update_room_membership(
                    owner, actor, target, "invite", {REQUESTED: True}
                )
            except SynapseError as error:
                if error.code == 429:
                    return 429, {"error": "Please wait before retrying"}
                return DENY
        return 200, {"actor": actor, "revision": revision, "roomId": target}
    visible = []
    for group in groups:
        if not await directory_membership(service, owner, actor, group):
            continue
        children = [
            child
            for child in group["channels"]
            if await directory_membership(service, owner, actor, child)
        ]
        visible.append({**group, "channels": children})
    return 200, {"actor": actor, "revision": revision, "categories": visible}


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
    if action in ("layoutDirectory", "layoutRequest"):
        return await directory(service, actor, owner, rev, roles, b)
    if action == "layoutState" and set(b) == {"action"}:
        groups = await service.db(categories)
        access = await service.db(channel_access)
        if actor != owner:
            groups = await visible(
                service, actor, owner, roles, groups, set(access["archived"])
            )
        return snapshot(actor, owner, rev, groups, access)
    if (
        action in ("layoutSave", "layoutInspect", "layoutCreate", "layoutAccess")
        and actor != owner
    ):
        return DENY
    if action == "layoutAccess":
        return await save_access(service, actor, b)
    if action == "layoutCreate":
        return await create_room(service, actor, rev, b)
    by_id = {r["id"]: r for r in roles}
    if action == "layoutInspect" and set(b) == {"action", "roomId", "subject"}:
        subject = b["subject"]
        if not valid_id(b["roomId"]) or not isinstance(subject, str):
            return BAD
        rules = await service.db(rules_for, b["roomId"])
        if rules is None:
            return BAD
        if subject in by_id:
            if subject != EVERYONE and not channel_role(by_id[subject]):
                return BAD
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
            if not subject.startswith("!") and not await member(service.api, subject):
                return BAD
        # A transfer of community ownership does not transfer Matrix creator
        # power. Keep established bindings immutable, including the parent,
        # but let the new owner tighten policy without recreating old rooms.
        previous = await service.db(categories)
        old = {r["id"]: (p, r.get("kind")) for p, r in flatten(previous)}
        proposed = {r["id"]: (p, r.get("kind")) for p, r in flatten(groups)}
        if not old.items() <= proposed.items():
            return BAD
        # Old editors can resync a child without understanding the constraints
        # they would erase. Only a reviewed edit can remove a reserved row.
        proposed_rooms = {r["id"]: r for _, r in flatten(groups)}
        for _, before in flatten(previous):
            after = proposed_rooms[before["id"]]
            removed = before["rules"].keys() - after["rules"].keys()
            if not after.get("requirementsReviewed") and any(
                key.startswith("!") for key in removed
            ):
                return 409, {
                    "error": "Review channel requirements in an updated client"
                }
        for _, room in flatten(groups):
            new = room["id"] not in old
            added_child = any(c["id"] not in old for c in room.get("channels", []))
            if (new or added_child) and not await binding(
                service.api, actor, room, new
            ):
                return DENY
        return await service.db(save, actor, rev, groups)
    return BAD
