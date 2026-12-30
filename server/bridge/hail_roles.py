"""One server-scoped role directory. Does not modify Matrix power or radio state.

The registration module serializes requests on its single-process lock. Role
edits, revision and audit writes also share a single database transaction.
"""

import json
import re
import secrets
import time
import unicodedata

from synapse.api.errors import SynapseError
from synapse.types import UserID

ACTIONS = ("roleState", "roleEdit", "serverRoster", "creationAccess")
RIGHTS = ("roles", "assign", "directory", "audit", "missions", "organizations")
KINDS = ("legacy", "membership", "supplementary", "vanity")
STARTERS = {
    "Member": "#6CD5A9",
    "Recruit": "#78BFFA",
    "Guest": "#B4C3D6",
    "@everyone": "#9AA9BC",
}
SCHEMA = (
    "CREATE TABLE IF NOT EXISTS hail_role_policy (singleton INTEGER PRIMARY KEY, owner TEXT NOT NULL, revision BIGINT NOT NULL, definitions TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS hail_people (account TEXT PRIMARY KEY)",
    "CREATE TABLE IF NOT EXISTS hail_owner_offer (singleton INTEGER PRIMARY KEY, owner TEXT NOT NULL, proposer TEXT NOT NULL, recipient TEXT NOT NULL, expires BIGINT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS hail_role_log (revision BIGINT PRIMARY KEY, actor TEXT NOT NULL, operation TEXT NOT NULL, detail TEXT NOT NULL, at_ms BIGINT NOT NULL)",
)
BAD = (400, {"error": "Invalid role edit"})
DENY = (403, {"error": "Not permitted by the current hierarchy"})
STALE = (409, {"error": "Review the latest roles first"})
MISSING = (404, {"error": "Active local account required"})


def layout_protected(tx):
    # Local import: the layout module uses the directory's policy and audit.
    from hail_layout import referenced_roles

    return referenced_roles(tx)


def initialize(tx):
    from hail_layout import initialize as initialize_layout

    initialize_layout(tx)
    for statement in SCHEMA:
        tx.execute(statement)
    defaults = [
        {
            "id": name,
            "name": name,
            "color": color,
            "permissions": [],
            "icon": "",
            "separate": False,
        }
        for name, color in STARTERS.items()
    ]
    tx.execute(
        "INSERT INTO hail_role_policy VALUES (1,?,?,?) ON CONFLICT (singleton) DO NOTHING",
        ("", 0, json.dumps(defaults)),
    )
    # Accepted claims outlive applications and may have no starter role.
    # Restore directory entries only; never reissue grants.
    tx.execute(
        "INSERT INTO hail_people (account) "
        "SELECT account FROM hail_member_roles "
        "UNION SELECT account FROM hail_claims WHERE delivery IN ('none','incomplete','sent') "
        "ON CONFLICT (account) DO NOTHING"
    )


# The previous bridge parses this TEXT field directly with json.loads. A bare
# JSON list here would let it silently ignore minimums and rank vanity badges.
# This versioned envelope is mandatory from the first typed role onward.
POLICY_V2 = "HF-POLICY/2\n"


def store_policy(tx, roles):
    tx.execute("SELECT definitions FROM hail_role_policy WHERE singleton=1")
    current = tx.fetchone()[0]
    typed = current.startswith(POLICY_V2) or any(
        role.get("kind", "legacy") != "legacy" or role.get("selfAssignable")
        for role in roles
    )
    tx.execute(
        "UPDATE hail_role_policy SET definitions=? WHERE singleton=1",
        ((POLICY_V2 if typed else "") + json.dumps(roles),),
    )


def policy(tx):
    tx.execute(
        "SELECT owner,revision,definitions FROM hail_role_policy WHERE singleton=1"
    )
    owner, rev, data = tx.fetchone()
    definitions = json.loads(data.removeprefix(POLICY_V2))
    if not isinstance(definitions, list) or len(definitions) < len(STARTERS):
        raise ValueError("Invalid community role policy")
    return owner, rev, definitions


def record(tx, actor, op, detail):
    tx.execute("UPDATE hail_role_policy SET revision=revision+1 WHERE singleton=1")
    tx.execute(
        "INSERT INTO hail_role_log SELECT revision,?,?,?,? FROM hail_role_policy WHERE singleton=1",
        (actor, op, detail, int(time.time() * 1000)),
    )


def accepted(tx, account, starter, issuer):
    tx.execute(
        "INSERT INTO hail_people VALUES (?) ON CONFLICT (account) DO NOTHING",
        (account,),
    )
    record(tx, issuer, "invitation", account + " · " + (starter or "no role"))


def enrolled(tx, account):
    tx.execute("SELECT 1 FROM hail_people WHERE account=?", (account,))
    return tx.fetchone() is not None


def assigned(tx, account):
    tx.execute("SELECT role_name FROM hail_member_roles WHERE account=?", (account,))
    return {row[0] for row in tx.fetchall()}


def authority(owner, actor, roles, ids):
    if actor == owner:
        return -1, set(RIGHTS)
    # Membership controls precedence, even over an earlier legacy role. Badges
    # and interests never move a delegate up the management hierarchy.
    fallback = len(roles) - 1
    membership = None
    access = set()
    for index, role in enumerate(roles):
        if role["id"] not in ids or role.get("selfAssignable"):
            continue
        kind = role.get("kind", "legacy")
        if kind == "membership" and membership is None:
            membership = index
        elif kind == "legacy":
            fallback = min(fallback, index)
        if kind in ("legacy", "membership"):
            access.update(role["permissions"])
        elif kind == "supplementary":
            access.update(set(CREATION.values()).intersection(role["permissions"]))
    rank = membership if membership is not None else fallback
    if "assign" in access:
        access.add("directory")
    return rank, access


# Match active() against the pinned standalone Synapse schema, inside the
# transaction that consumes the proposal. No directory lookup for non-managers.
ACTIVE_USER = """u.is_guest=0 AND u.deactivated=0 AND u.appservice_id IS NULL
       AND u.user_type IS NULL AND u.approved IS NOT FALSE AND u.locked IS NOT TRUE
       AND u.suspended IS NOT TRUE AND u.shadow_banned IS NOT TRUE"""


def candidates(tx, owner, actor):
    tx.execute(
        f"SELECT u.name FROM users u JOIN hail_people h ON h.account=u.name WHERE {ACTIVE_USER} ORDER BY u.name"
    )
    return [
        name
        for (name,) in tx.fetchall()
        if name not in (owner, actor)
        and name.partition(":")[2] == actor.partition(":")[2]
    ]


def offer(tx, owner):
    tx.execute(
        "SELECT proposer,recipient,expires FROM hail_owner_offer WHERE singleton=1 AND owner=?",
        (owner,),
    )
    row = tx.fetchone()
    if row:
        return {"proposer": row[0], "recipient": row[1], "expires": row[2]}
    return None


def expire_offer(tx):
    # Lazy expiry under the same lock as edits. A stale accept must see the
    # revised policy even if nobody has opened the panel since the deadline.
    tx.execute(
        "SELECT owner,proposer,recipient FROM hail_owner_offer WHERE singleton=1 AND expires<=?",
        (int(time.time() * 1000),),
    )
    expired = tx.fetchone()
    if expired:
        owner, proposer, recipient = expired
        tx.execute("DELETE FROM hail_owner_offer WHERE singleton=1")
        record(tx, proposer, "expireOwner", f"{owner} → {recipient}")


def active_proposer(tx, account):
    tx.execute(
        f"SELECT u.name FROM users u WHERE u.name=? AND {ACTIVE_USER}", (account,)
    )
    return bool(tx.fetchone())


def recovery_allowed(tx, owner, actor):
    # Missing, suspended, locked, shadow-banned or merely inactive accounts
    # are NOT proof that the current owner has been deactivated.
    if (
        not owner
        or actor == owner
        or owner.partition(":")[2] != actor.partition(":")[2]
    ):
        return False
    tx.execute(
        f"""SELECT u.name FROM users u JOIN users previous ON previous.name=?
            WHERE previous.deactivated=1 AND u.name=? AND u.admin=1 AND {ACTIVE_USER}""",
        (owner, actor),
    )
    return bool(tx.fetchone())


def transfer(tx, owner, actor, admin, b):
    op = b["op"]
    pending = offer(tx, owner)
    if op in ("proposeOwner", "recoverOwner"):
        if b["account"] in (actor, owner):
            return DENY
        if op == "recoverOwner":
            if not admin or not recovery_allowed(tx, owner, actor):
                return DENY
            if b["confirmOwner"] != owner:
                return STALE
        elif actor != owner or not active_proposer(tx, actor):
            return DENY
        if pending:
            return STALE
        recipient = b["account"]
        if not isinstance(recipient, str):
            return BAD
        if recipient not in candidates(tx, owner, actor):
            return MISSING
        expires = int(time.time() * 1000) + 86_400_000
        tx.execute(
            "INSERT INTO hail_owner_offer VALUES (1,?,?,?,?)",
            (owner, actor, recipient, expires),
        )
    else:
        if not pending:
            return STALE
        recipient = pending["recipient"]
        if op == "cancelOwner":
            if actor not in (owner, recipient) and not (
                admin and recovery_allowed(tx, owner, actor)
            ):
                return DENY
        else:
            if actor != recipient or actor == owner:
                return DENY
            if b["confirmOwner"] != owner:
                return STALE
            proposer = pending["proposer"]
            if proposer == owner:
                if not active_proposer(tx, owner):
                    return DENY
            elif actor == proposer or not recovery_allowed(tx, owner, proposer):
                return DENY
            if recipient not in candidates(tx, owner, proposer):
                return MISSING
            # Ownership is never a role assignment. Keep explicit grants intact.
            tx.execute(
                "UPDATE hail_role_policy SET owner=? WHERE singleton=1", (recipient,)
            )
        tx.execute("DELETE FROM hail_owner_offer WHERE singleton=1")
    record(tx, actor, op, f"{owner} → {recipient}")
    return None


def snapshot(tx, actor, admin):
    expire_offer(tx)
    return _snapshot(tx, actor, admin)


def _snapshot(tx, actor, admin):
    owner, revision, roles = policy(tx)
    ids = assigned(tx, actor)
    rank, access = authority(owner, actor, roles, ids)
    members = []
    events = []
    if access.intersection({"assign", "roles"}):
        protected = layout_protected(tx)
        for role in roles:
            if role["id"] in protected:
                role["channelRules"] = True
    if "directory" in access:
        tx.execute(
            "SELECT p.account,m.role_name FROM hail_people p LEFT JOIN hail_member_roles m ON p.account=m.account ORDER BY p.account,m.role_name"
        )
        for acct, rid in tx.fetchall():
            if not members or members[-1]["account"] != acct:
                members.append({"account": acct, "owner": acct == owner, "roles": []})
            if rid:
                members[-1]["roles"].append(rid)
    if "audit" in access:
        tx.execute(
            "SELECT revision,actor,operation,detail,at_ms FROM hail_role_log ORDER BY revision DESC LIMIT 100"
        )
        events = [
            {"revision": v, "actor": a, "op": op, "detail": detail, "at": stamp}
            for v, a, op, detail, stamp in tx.fetchall()
        ]
    pending = offer(tx, owner)
    extra = {}
    can_recover = admin and recovery_allowed(tx, owner, actor)
    if actor == owner or can_recover or (pending and pending["recipient"] == actor):
        extra["ownership"] = {
            "owner": owner,
            "canRecover": can_recover,
            "candidates": candidates(tx, owner, actor)
            if actor == owner or can_recover
            else [],
            "pending": pending,
        }
    return 200, {
        **extra,
        "revision": revision,
        "actor": actor,
        "owner": actor == owner,
        "initialized": bool(owner),
        "roleKinds": True,
        "enrolled": enrolled(tx, actor),
        "canSetup": not owner and admin,
        "access": sorted(access),
        "rank": rank,
        "roles": roles,
        "own": sorted(ids),
        "members": members,
        "audit": events,
    }


OPERATION = "org.hailfreq.operation"
ORGANIZATION = "org.hailfreq.organization"
CREATION = {OPERATION: "missions", ORGANIZATION: "organizations"}


def creation_access(tx, actor):
    owner, _, roles = policy(tx)
    _, access = authority(owner, actor, roles, assigned(tx, actor))
    return {
        "actor": actor,
        "initialized": bool(owner),
        "missions": "missions" in access,
        "organizations": "organizations" in access,
    }


def active(identity):
    return bool(
        identity
        and not identity.is_deactivated
        and not identity.is_guest
        and not identity.locked
        and not identity.suspended
        and not identity.is_shadow_banned
        and identity.approved
        and not identity.appservice_id
        and not identity.user_type
    )


class CreationRules:
    """Standalone local Synapse only. Unrelated room events do not query the directory."""

    def __init__(self, service):
        self.service = service
        service.api.register_third_party_rules_callbacks(
            on_create_room=self.room, check_event_allowed=self.event
        )

    async def allowed(self, actor, types):
        service = self.service
        try:
            if not service.api.is_mine(UserID.from_string(actor)) or not active(
                await service.api.get_userinfo_by_id(actor)
            ):
                return False
            await service.lock.acquire()
            try:
                if not service.ready:
                    await service.db(service.setup)
                    service.ready = True
                access = await service.db(creation_access, actor)
                return all(access[CREATION[kind]] for kind in types)
            finally:
                service.lock.release()
        except Exception:  # noqa: BLE001 - deny if authority cannot be established
            return False

    async def room(self, requester, config, is_admin):
        types = {
            ev.get("type")
            for ev in config.get("initial_state", [])
            if isinstance(ev, dict) and ev.get("type") in CREATION
        }
        if types and not await self.allowed(requester.user.to_string(), types):
            raise SynapseError(
                403, "Community role required to create this mission or organization"
            )

    async def event(self, event, state):
        # Also guard markers added to existing rooms. A commander's subsequent
        # status updates do not create new missions or confer any new authority.
        if event.type not in CREATION or not event.is_state():
            return True, None
        if event.state_key != "":
            return False, None
        prior = state.get((event.type, ""))
        if event.type == OPERATION:
            if event.content.get("commanderId") != event.sender:
                return False, None
            if prior is not None and prior.content.get("commanderId") == prior.sender:
                if prior.sender != event.sender:
                    return False, None
                mutable = {"state", "actualStart", "actualEnd"}

                def fields(content):
                    return {k: v for k, v in content.items() if k not in mutable}

                if fields(event.content) == fields(prior.content):
                    return True, None
        return await self.allowed(event.sender, [event.type]), None


def roster(tx, actor):
    # Read only account name and public display name from the pinned standalone
    # Synapse schema. Do not return server admin flags, room lists or presence.
    owner, _, roles = policy(tx)
    _, access = authority(owner, actor, roles, assigned(tx, actor))
    scope = (
        "server" if actor == owner else "community" if "directory" in access else "self"
    )
    tx.execute(
        f"""SELECT u.name,p.displayname,m.role_name FROM users u
       LEFT JOIN profiles p ON p.full_user_id=u.name
       LEFT JOIN hail_people h ON h.account=u.name
       LEFT JOIN hail_member_roles m ON m.account=u.name
       WHERE {ACTIVE_USER}
       AND (?='server' OR (?='community' AND h.account IS NOT NULL) OR u.name=?)
       ORDER BY u.name""",
        (scope, scope, actor),
    )
    local = actor.partition(":")[2]
    people = {}
    for account, name, rid in tx.fetchall():
        if account.partition(":")[2] != local:
            continue
        if account not in people:
            display = "".join(
                c for c in (name or "") if not unicodedata.category(c).startswith("C")
            ).strip()[:80]
            people[account] = (display, set())
        if rid:
            people[account][1].add(rid)
    members = []
    for account, (display, ids) in people.items():
        order, _ = authority(owner, account, roles, ids)
        if account == owner:
            rank, icon, color = "Community owner", "★", "#FFD071"
        elif order == len(roles) - 1:
            rank, icon, color = "Unranked", "", "#9AA9BC"
        else:
            highest = roles[order]
            rank, icon, color = highest["name"], highest["icon"], highest["color"]
        members.append(
            {
                "account": account,
                "display": display,
                "rank": rank,
                "icon": icon,
                "color": color,
                "order": order,
            }
        )
    members.sort(
        key=lambda m: (
            m["order"],
            (m["display"] or m["account"]).casefold(),
            m["account"],
        )
    )
    return 200, {"actor": actor, "scope": scope, "members": members}


def valid_text(value, maximum):
    return (
        isinstance(value, str)
        and value == value.strip()
        and len(value) <= maximum
        and not any(unicodedata.category(c).startswith("C") for c in value)
        and len(value.encode("utf-16-le")) <= maximum * 2
    )


def folded(name):
    return unicodedata.normalize("NFKC", name).strip().casefold()


def valid_role(value, roles, rid):
    if not isinstance(value, dict) or set(value) - {"kind", "selfAssignable"} != {
        "name",
        "icon",
        "color",
        "separate",
        "permissions",
    }:
        return False
    name = value["name"]
    perms = value["permissions"]
    if (
        not valid_text(name, 36)
        or not name
        or not valid_text(value["icon"], 8)
        or type(value["separate"]) is not bool
    ):
        return False
    if folded(name) in (
        "owner",
        "server owner",
        "community owner",
        "server administrator",
        "members",
        "unranked",
        "@everyone",
    ) or any(folded(r["name"]) == folded(name) and r["id"] != rid for r in roles):
        return False
    if not isinstance(value["color"], str) or not re.fullmatch(
        "#[0-9a-fA-F]{6}", value["color"]
    ):
        return False
    kind = value.get("kind", "legacy")
    pick = value.get("selfAssignable", False)
    return (
        kind in KINDS
        and type(pick) is bool
        and isinstance(perms, list)
        and all(p in RIGHTS for p in perms)
        and len(set(perms)) == len(perms)
        and (kind != "vanity" or not perms)
        and (kind != "supplementary" or set(perms).issubset(CREATION.values()))
        and (not pick or (kind in ("supplementary", "vanity") and not perms))
    )


def layout_compatible(tx, before, after, rid):
    # Revalidate references to this id, including compound requirements.
    # Editing an *unreferenced* id above a minimum can also change who gets
    # in. Compare the qualifying set at every threshold, not just their union.
    from hail_layout import ELEVATED, qualifying_memberships, valid_rules

    proposed = {r["id"]: r for r in after}
    minima = set()
    tx.execute("SELECT rules FROM hail_layout")
    for (raw,) in tx.fetchall():
        for subject, row in json.loads(raw).items():
            if subject.startswith("!hf.minimum:"):
                minima.add(subject.partition(":")[2])
            references = subject == rid or (
                subject.startswith("!") and subject.partition(":")[2] == rid
            )
            if references and not valid_rules({subject: row}, proposed):
                return False
            if (
                subject == rid
                and proposed[rid].get("kind") == "supplementary"
                and any(row.get(k) for k in ELEVATED)
            ):
                return False
    return all(
        set(qualifying_memberships(before, minimum))
        == set(qualifying_memberships(after, minimum))
        for minimum in minima
    )


def classification_error(tx, roles, previous, draft):
    # Legacy clients replace entire drafts. Never interpret a missing field
    # as a request to undo an explicit classification or end self-service.
    if ("kind" in previous and "kind" not in draft) or (
        previous.get("selfAssignable") and "selfAssignable" not in draft
    ):
        return 409, {"error": "Use a client that supports role kinds"}
    rid = previous["id"]
    if previous.get("selfAssignable") and not draft["selfAssignable"]:
        if previous["kind"] != draft["kind"] or draft["permissions"]:
            return 409, {"error": "Disable self-service separately first"}
        # The same id must not become an ACL or rank credential while any
        # self-picked grants survive. An unrelated set preserves source_id.
        tx.execute(
            "SELECT 1 FROM hail_member_roles WHERE role_name=? AND source_id='self' LIMIT 1",
            (rid,),
        )
        if tx.fetchone():
            return 409, {"error": "Remove self-picked assignments first"}
    if draft.get("kind") == "membership" and previous.get("kind") != "membership":
        memberships = {r["id"] for r in roles if r.get("kind") == "membership"}
        tx.execute(
            "SELECT DISTINCT b.role_name FROM hail_member_roles a "
            "JOIN hail_member_roles b ON a.account=b.account WHERE a.role_name=?",
            (rid,),
        )
        if any(row[0] in memberships for row in tx.fetchall()):
            return 409, {"error": "Resolve overlapping memberships first"}
    return None


def self_choices(tx, roles):
    protected = layout_protected(tx)
    return {
        r["id"]
        for r in roles
        if r.get("selfAssignable") is True
        and r.get("kind") in ("supplementary", "vanity")
        and not r["permissions"]
        and r["id"] not in STARTERS
        and r["id"] not in protected
    }


def delegable(role):
    return (
        role.get("kind", "legacy") == "legacy"
        and not role.get("selfAssignable")
        and not role["permissions"]
    )


def editable(role, index, rank, owner):
    # Protected roles cannot be moved, edited or granted by delegates, even
    # if their own highest cosmetic role happens to be above one.
    return role["id"] not in STARTERS and (owner or (index > rank and delegable(role)))


def write(tx, actor, admin, b):
    expire_offer(tx)
    owner, rev, roles = policy(tx)
    if type(b.get("revision")) is not int or b["revision"] != rev:
        return STALE
    op = b.get("op")
    allowed = {
        "initialize": {"account"},
        "proposeOwner": {"account"},
        "recoverOwner": {"account", "confirmOwner"},
        "cancelOwner": set(),
        "acceptOwner": {"confirmOwner"},
        "add": {"account"},
        "create": {"role"},
        "update": {"id", "role"},
        "move": {"id", "index"},
        "delete": {"id"},
        "set": {"account", "roles"},
        "self": {"roles"},
    }
    if (
        not isinstance(op, str)
        or op not in allowed
        or set(b) - {"action", "revision", "op"} != allowed[op]
    ):
        return BAD
    if op in ("proposeOwner", "recoverOwner", "cancelOwner", "acceptOwner"):
        error = transfer(tx, owner, actor, admin, b)
        return error or _snapshot(tx, actor, admin)
    me = owner == actor
    rank, access = authority(owner, actor, roles, assigned(tx, actor))
    by_id = {r["id"]: r for r in roles}
    account = b.get("account")
    rid = b.get("id")
    detail = ""
    if op == "initialize":
        if owner:
            return STALE
        if not admin:
            return DENY
        tx.execute("UPDATE hail_role_policy SET owner=? WHERE singleton=1", (account,))
        tx.execute(
            "INSERT INTO hail_people VALUES (?) ON CONFLICT (account) DO NOTHING",
            (account,),
        )
        detail = account
    elif op == "add":
        if not me:
            return DENY
        tx.execute(
            "INSERT INTO hail_people VALUES (?) ON CONFLICT (account) DO NOTHING",
            (account,),
        )
        if not tx.rowcount:
            return STALE
        detail = account
    elif op in ("set", "self"):
        if op == "self":
            account = actor
            if not owner or not enrolled(tx, actor):
                return DENY
        elif "assign" not in access or account in (actor, owner):
            return DENY
        elif not enrolled(tx, account):
            return MISSING
        selection = b["roles"]
        if (
            not isinstance(selection, list)
            or not all(
                isinstance(x, str) and x in by_id and x != "@everyone"
                for x in selection
            )
            or len(set(selection)) != len(selection)
            or sum(by_id[x].get("kind") == "membership" for x in selection) > 1
        ):
            return BAD
        before = assigned(tx, account)
        after = set(selection)
        if op == "self":
            choices = self_choices(tx, roles)
            if not after <= choices:
                return DENY
            after |= before - choices
        elif not me:
            # Check removals as well as grants. In particular a membership
            # can outrank the actor even if the target has no permissions.
            affected = before | after
            if affected & layout_protected(tx) or any(
                r["id"] in affected and (i <= rank or not delegable(r))
                for i, r in enumerate(roles)
            ):
                return DENY
        if before == after:
            return STALE
        for role_id in before - after:
            tx.execute(
                "DELETE FROM hail_member_roles WHERE account=? AND role_name=?",
                (account, role_id),
            )
        for role_id in after - before:
            tx.execute(
                "INSERT INTO hail_member_roles VALUES (?,?,?)",
                (account, role_id, "self" if op == "self" else "manual"),
            )
        detail = (
            account
            + " · "
            + ", ".join(
                ("+" if i in after else "−") + by_id[i]["name"]
                for i in sorted(before ^ after)
            )
        )
    else:
        if "roles" not in access:
            return DENY
        original = roles.copy()
        boundary = len(roles) - len(STARTERS)
        if op != "create":
            if not isinstance(rid, str) or rid not in by_id:
                return BAD
            previous = by_id[rid]
            index = roles.index(previous)
            protected = set() if me else layout_protected(tx)
            if rid in protected or not editable(previous, index, rank, me):
                return DENY
        if op in ("create", "update"):
            draft = b["role"]
            if not valid_role(draft, roles, rid):
                return BAD
            if not me and not delegable(draft):
                return DENY
            if op == "create":
                if boundary >= 64:
                    return BAD
                rid = secrets.token_hex(12)
                roles.insert(0 if me else boundary, {"id": rid, **draft})
            else:
                error = classification_error(tx, roles, previous, draft)
                if error:
                    return error
                roles[index] = {"id": rid, **draft}
            detail = (
                (previous["name"] + " → " if op == "update" else "")
                + draft["name"]
                + " · "
                + (", ".join(draft["permissions"]) or "no permissions")
            )
            if "kind" in draft:
                detail += " · " + draft["kind"]
                detail += " · self-service " + (
                    "on" if draft.get("selfAssignable") else "off"
                )
        elif op == "move":
            pos = b["index"]
            if type(pos) is not int or pos < 0 or pos >= boundary:
                return BAD
            if pos <= rank or (
                not me
                and any(
                    not delegable(r) or r["id"] in protected
                    for r in roles[min(index, pos) : max(index, pos) + 1]
                )
            ):
                return DENY
            roles.insert(pos, roles.pop(index))
            detail = f"{previous['name']} · {index + 1} → {pos + 1}"
        else:
            if rid in layout_protected(tx):
                return STALE if me else DENY
            tx.execute("DELETE FROM hail_member_roles WHERE role_name=?", (rid,))
            detail = f"{previous['name']} · removed from {tx.rowcount} members"
            roles.pop(index)
        if op in ("move", "update") and not layout_compatible(tx, original, roles, rid):
            return 409, {
                "error": "Review affected channel rules before changing this role"
            }
        store_policy(tx, roles)
    record(tx, actor, op, detail)
    return _snapshot(tx, actor, admin)


async def handle(service, actor, b):
    api = service.api
    identity = await api.get_userinfo_by_id(actor)
    if not active(identity):
        return DENY
    if b["action"] == "serverRoster":
        return await service.db(roster, actor)
    if b["action"] == "creationAccess":
        return 200, await service.db(creation_access, actor)
    admin = await api.is_user_admin(actor)
    if b["action"] == "roleState":
        return await service.db(snapshot, actor, admin)
    op = b.get("op")
    if op in ("initialize", "add", "set"):
        owner, _, roles = await service.db(policy)
        if op == "initialize":
            if owner:
                return STALE
            if not admin:
                return DENY
        elif (
            op == "add"
            and actor != owner
            or (
                op == "set"
                and "assign"
                not in authority(
                    owner, actor, roles, await service.db(assigned, actor)
                )[1]
            )
        ):
            return DENY
        account = b.get("account")
        if not valid_text(account, 255):
            return BAD
        try:
            target = UserID.from_string(account)
        except (ValueError, SynapseError):
            return BAD
        if (
            not target.localpart
            or not api.is_mine(target)
            or target.to_string() != account
        ):
            return BAD
        # A delegate only edits an existing roster entry; do not offer a global directory lookup.
        if op != "set":
            u = await api.get_userinfo_by_id(account)
            if not active(u):
                return MISSING
    return await service.db(write, actor, admin, b)
