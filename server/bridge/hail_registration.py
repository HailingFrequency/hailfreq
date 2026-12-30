"""Hailing Frequency request queue for single-process Synapse 1.167.1.

Normal Matrix registration stays disabled. An application is NOT a user record.
Only the bearer of an approved receipt can finish creating a non-admin account.
"""

import hashlib
import json
import re
import secrets
import time
import unicodedata
from collections import Counter, OrderedDict, deque

import hail_links as links
import hail_policy as policy
import hail_roles as ranks
from synapse.api.errors import SynapseError
from synapse.http.server import DirectServeJsonResource
from twisted.internet.defer import DeferredLock

CHANNEL_ACTIONS = (*policy.ACTIONS, "layoutSidebar", "communitySave")
PATH = "/_hailfreq/registration"
SCHEMA = (
    "CREATE TABLE IF NOT EXISTS hail_profile (singleton INTEGER PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS hail_applications (id TEXT PRIMARY KEY, receipt TEXT UNIQUE NOT NULL, username TEXT NOT NULL, display TEXT NOT NULL, note TEXT NOT NULL, state TEXT NOT NULL, at_ms BIGINT NOT NULL, until_ms BIGINT NOT NULL)",
    "CREATE UNIQUE INDEX IF NOT EXISTS hf_pending_name ON hail_applications(username) WHERE state IN ('pending','approved','creating')",
    "CREATE TABLE IF NOT EXISTS hf_access_log (id TEXT NOT NULL, username TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, at_ms BIGINT NOT NULL)",
)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def clean(value, maximum):
    return (
        isinstance(value, str)
        and len(value) <= maximum
        and not any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in value)
    )


def queue_text(value, maximum):
    # The desktop validates queue entries in UTF-16 code units, not code points.
    return clean(value, maximum) and len(value.encode("utf-16-le")) <= 2 * maximum


def readable(colors):
    # Same opaque sRGB contrast floor as the desktop, including fixed indicators.
    def light(hex_value):
        channels = [int(hex_value[i : i + 2], 16) / 255 for i in (1, 3, 5)]
        r, g, b = (
            s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4
            for s in channels
        )
        return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05

    def passes(a, b):
        x, y = light(a), light(b)
        return max(x, y) / min(x, y) >= 4.5

    return passes(colors["ink"], colors["accent"]) and all(
        passes(colors[bg], fg)
        for bg in ("frame", "bg", "panel", "field", "soft")
        for fg in (
            colors["text"],
            colors["sub"],
            colors["accent"],
            "#64dfbc",
            "#ffcc80",
            "#ffa39f",
        )
    )


def valid_theme(theme):
    if not isinstance(theme, dict) or set(theme) != {
        "name",
        "version",
        "font",
        "radius",
        "colors",
    }:
        return False
    colors = theme["colors"]
    return (
        type(theme["version"]) is int
        and theme["version"] == 1
        and queue_text(theme["name"], 48)
        and bool(theme["name"])
        and theme["name"] == theme["name"].strip()
        and unicodedata.category(theme["name"][0])[0] in "LN"
        and all(
            unicodedata.category(c)[0] in "LMN" or c in " &'!_-" for c in theme["name"]
        )
        and theme["font"] in ("sans", "mono", "display")
        and type(theme["radius"]) is int
        and 0 <= theme["radius"] <= 16
        and isinstance(colors, dict)
        and set(colors)
        == {
            "frame",
            "bg",
            "panel",
            "field",
            "line",
            "text",
            "sub",
            "accent",
            "soft",
            "ink",
        }
        and all(
            isinstance(c, str) and re.fullmatch("#[0-9a-fA-F]{6}", c)
            for c in colors.values()
        )
        and readable(colors)
    )


def read_profile(tx):
    tx.execute("SELECT value FROM hail_profile WHERE singleton=1")
    row = tx.fetchone()
    return json.loads(row[0]) if row else None


def save_profile(tx, actor, body):
    # The same transaction and revision protect branding and initial rank creation.
    owner, current, roles = ranks.policy(tx)
    if not owner or actor != owner:
        return ranks.DENY
    if (
        set(body) != {"action", "revision", "profile", "levels"}
        or type(body["revision"]) is not int
    ):
        return ranks.BAD
    if body["revision"] != current:
        return ranks.STALE
    fields = body["profile"]
    levels = body["levels"]
    if (
        not isinstance(fields, dict)
        or set(fields)
        != {"name", "welcome", "question", "events", "hangar", "fleet", "theme"}
        or not queue_text(fields["name"], 64)
        or not fields["name"].strip()
        or not queue_text(fields["welcome"], 300)
        or not queue_text(fields["question"], 120)
        or any(type(fields[k]) is not bool for k in ("events", "hangar", "fleet"))
        or fields["theme"] is not None
        and not valid_theme(fields["theme"])
        or not isinstance(levels, list)
        or len(levels) > 12
    ):
        return ranks.BAD
    if levels:
        if len(roles) != len(ranks.STARTERS):
            return ranks.STALE
        fresh = []
        for name in levels:
            draft = {
                "name": name,
                "permissions": [],
                "color": "#62C9CF",
                "icon": "",
                "separate": True,
                "kind": "membership",
                "selfAssignable": False,
            }
            if (
                not queue_text(name, 36)
                or name != name.strip()
                or not ranks.valid_role(draft, fresh + roles, None)
            ):
                return ranks.BAD
            fresh.append({"id": secrets.token_hex(12), **draft})
        ranks.store_policy(tx, fresh + roles)
    tx.execute(
        "INSERT INTO hail_profile VALUES (1,?) ON CONFLICT (singleton) DO UPDATE SET value=excluded.value",
        (json.dumps(fields),),
    )
    ranks.record(
        tx,
        actor,
        "profile",
        "Community settings · " + str(len(levels)) + " new membership levels",
    )
    return 200, {"actor": actor, "revision": current + 1, "profile": read_profile(tx)}


def log(tx, rid, name, actor, action, now):
    tx.execute(
        "INSERT INTO hf_access_log VALUES (?,?,?,?,?)", (rid, name, actor, action, now)
    )


def problem(code, reason):
    return code, {"error": reason}


class SidebarBudget:
    """One minute of sidebar requests, bounded by the pre-auth ceiling."""

    def __init__(self, minute):
        self.minute = minute
        self.attempts = 0
        self.unverified = Counter()
        self.probes = Counter()
        self.reads = Counter()

    def reserve(self, ip):
        if self.attempts >= 1200 or self.unverified[ip] >= 90:
            return False
        self.attempts += 1
        self.unverified[ip] += 1
        return True

    def authenticated(self, ip, actor, probe):
        # Only verified users release their pre-auth slot. Successful requests
        # still count toward the server ceiling, irrespective of IP or device.
        self.unverified[ip] -= 1
        if probe:
            self.probes[actor] += 1
            return self.probes[actor] <= 24
        return self.read(actor)

    def read(self, actor):
        self.reads[actor] += 1
        return self.reads[actor] <= 12


class Registration(DirectServeJsonResource):
    def __init__(self, config, api):
        super().__init__()
        self.api = api
        self.mode = config.get("mode", "disabled")
        self.signup = config.get("signup", True) is True
        if self.mode not in ("disabled", "approval"):
            raise ValueError("Invalid registration mode")
        self.note = config.get("require_note", False)
        days = config.get("days", 7)
        if type(days) is not int or not 1 <= days <= 30 or type(self.note) is not bool:
            raise ValueError("Invalid registration settings")
        self.duration = days * 86400000
        self.rates = OrderedDict()
        self.sidebar_budget = SidebarBudget(None)
        self.import_starts = deque()
        self.lock = DeferredLock()
        self.ready = False
        self.active = 0
        if self.mode == "approval":
            cfg = api._hs.config
            if (
                cfg.registration.enable_registration
                or not cfg.auth.password_enabled_for_login
                or not cfg.auth.password_localdb_enabled
            ):
                raise ValueError(
                    "Registration requires closed signup and local password login"
                )
            policy.bind(self, config)
            ranks.CreationRules(self)
            api.register_web_resource(PATH, self)

    def limited(self, ip, action):
        period = int(time.monotonic() / 60)
        for key, limit in [
            ((ip, action), {"apply": 5, "finish": 10, "status": 24}.get(action, 90)),
            (("*", action), {"apply": 50, "finish": 40}.get(action, 1200)),
        ]:
            at, n = self.rates.get(key, (period, 0))
            if at != period:
                n = 0
            if n >= limit:
                return True
            self.rates[key] = (period, n + 1)
            self.rates.move_to_end(key)
            if len(self.rates) > 4096:
                self.rates.popitem(last=False)
        return False

    def reserve_import(self):
        """Single-process, server-wide rolling budget. Called under self.lock."""
        now = time.monotonic()
        starts = self.import_starts
        while starts and now - starts[0] >= 3600:
            starts.popleft()
        if len(starts) >= 250 or (starts and now - starts[-1] < 0.75):
            return False
        starts.append(now)  # A lost response or failed link still costs a slot.
        return True

    async def db(self, func, *args):
        return await self.api.run_db_interaction("hail_registration", func, *args)

    def setup(self, tx):
        for sql in (*SCHEMA, *links.SCHEMA):
            tx.execute(sql)
        ranks.initialize(tx)
        # Crash during account creation: never retry a potentially completed write.
        tx.execute(
            "UPDATE hail_applications SET state='interrupted',note='',display='' WHERE state='creating'"
        )

    async def _async_render_POST(self, req):
        req.setHeader(b"Cache-Control", b"no-store")
        if req.args or req.path != PATH.encode():
            return problem(400, "Invalid endpoint")
        if (req.getHeader("Content-Type") or "").split(";")[
            0
        ].strip().lower() != "application/json":
            return problem(415, "JSON required")
        limit = 1048576 if req.getHeader("Authorization") else 8192
        raw = req.content.read(limit + 1)
        if len(raw) > limit:
            return problem(413, "Request too large")
        try:
            body = json.loads(raw)
        except (ValueError, RecursionError):
            return problem(400, "Invalid JSON")
        if not isinstance(body, dict) or not isinstance(body.get("action"), str):
            return problem(400, "Invalid request")
        action = body["action"]
        if not self.signup and action not in ("info", *ranks.ACTIONS, *CHANNEL_ACTIONS):
            return problem(403, "Account requests are paused")
        if len(raw) > 8192 and action not in ("layoutSave", "layoutAccess"):
            return problem(413, "Request too large")
        if action not in (
            *CHANNEL_ACTIONS,
            *ranks.ACTIONS,
            *links.ACTIONS,
            "info",
            "count",
            "queue",
            "decide",
            "apply",
            "status",
            "finish",
        ):
            return problem(400, "Invalid action")
        ip = req.getClientAddress().host
        budget = None
        if action == "layoutSidebar":
            minute = int(time.monotonic() / 60)
            if self.sidebar_budget.minute != minute:
                self.sidebar_budget = SidebarBudget(minute)
            # Keep the reservation in its original minute across awaits.
            budget = self.sidebar_budget
            limited = not budget.reserve(ip)
        else:
            limited = self.limited(ip, action)
        if limited or self.active >= 32:
            return problem(429, "Please wait before retrying")
        if action == "info":
            return 200, {
                "invitations": self.signup,
                **({} if self.signup else {"signup": False}),
                "layouts": True,
                "roleSidebar": True,
                "creationPolicy": True,
                "mode": self.mode,
                "days": self.duration // 86400000,
                "requireNote": self.note,
            }
        self.active += 1
        try:
            actor = ""
            if action in (
                "count",
                "queue",
                "decide",
                *links.ADMIN,
                *links.MEMBER,
                *CHANNEL_ACTIONS,
                *ranks.ACTIONS,
            ):
                if not req.getHeader("Authorization"):
                    return problem(401, "Sign in first")
                try:
                    requester = await self.api.get_user_by_req(req)
                    actor = requester.user.to_string()
                except SynapseError:
                    return problem(401, "Sign in first")
                # Module-generated events do not inherit the token's requester.
                # Roster, roles and ownership also control who can request them.
                if (
                    action.startswith("layout")
                    or action in ("roleEdit", "communitySave")
                ) and (
                    requester.shadow_banned or requester.authenticated_entity != actor
                ):
                    return policy.layout.DENY
                if (
                    not self.api.is_mine(requester.user)
                    or requester.is_guest
                    or requester.app_service_id is not None
                    or (
                        action not in (*links.MEMBER, *ranks.ACTIONS, *CHANNEL_ACTIONS)
                        and not await self.api.is_user_admin(actor)
                    )
                ):
                    return problem(403, "Server administrator required")
                if budget is not None and not budget.authenticated(
                    ip, actor, "known" in body
                ):
                    return problem(429, "Please wait before retrying")
            await self.lock.acquire()
            try:
                if not self.ready:
                    await self.db(self.setup)
                    self.ready = True
                if budget is not None:
                    return await self.sidebar(actor, body, budget)
                if (
                    action == "roleEdit"
                    and body.get("op") == "acceptOwner"
                    and not await policy.handoff_ready(self, actor)
                ):
                    return problem(
                        412, "Check management of existing rooms before accepting"
                    )
                status, result = await self.handle(actor, action, body)
                if status == 200 and (
                    action
                    in ("layoutSave", "layoutAccess", "finish", "decide", "redeem")
                    or (
                        action == "roleEdit"
                        and body.get("op")
                        in ("acceptOwner", "set", "move", "update", "delete")
                    )
                ):
                    try:
                        await policy.reconcile(self)
                    except Exception:
                        if action != "finish":
                            raise
                        # Activation and grants already committed. Reconcile armed
                        # the background retry; keep the service ready for it.
                return status, result
            except Exception:
                if action == "finish":
                    # A claim may have committed without a completion. Arm startup
                    # recovery before releasing the lock to the next request.
                    self.ready = False
                raise
            finally:
                self.lock.release()
        except Exception:  # noqa: BLE001 - sanitize server failures at the HTTP boundary
            # Never log applicant payloads or password errors.
            return problem(503, "Registration service unavailable")
        finally:
            self.active -= 1

    @staticmethod
    def enrolled(tx, actor):
        tx.execute("SELECT 1 FROM hail_people WHERE account=?", (actor,))
        return tx.fetchone() is not None

    async def sidebar(self, actor, body, budget):
        """Return joined and discoverable rooms under the same policy lock.

        A revision only tracks policy. Clients must also request a full read
        on Matrix membership changes and periodically for out-of-band changes.
        """
        layout = policy.layout
        if set(body) not in ({"action"}, {"action", "known"}):
            return layout.BAD
        if "known" in body and (type(body["known"]) is not int or body["known"] < 0):
            return layout.BAD
        if not ranks.active(await self.api.get_userinfo_by_id(actor)):
            return layout.DENY
        owner, revision, roles = await self.db(ranks.policy)
        if body.get("known") == revision:
            return 200, {"actor": actor, "revision": revision, "unchanged": True}
        # A stale revision must not bypass the full snapshot budget.
        if "known" in body and not budget.read(actor):
            return problem(429, "Please wait before retrying")
        groups = await self.db(layout.categories)
        access = await self.db(layout.channel_access)
        enrolled = actor == owner or await self.db(self.enrolled, actor)
        joined = groups
        available = {"actor": actor, "revision": revision, "categories": []}
        withheld = []
        if actor != owner:
            joined = await layout.visible(
                self, actor, owner, roles, groups, set(access["archived"])
            )
            # Only include IDs already joined by this account; never disclose
            # hidden categories. A failed eviction must not make a denied net
            # look like an unmanaged, unrestricted Matrix space in the sidebar.
            seen = {c["id"] for c in joined}
            for group in groups:
                if group["id"] not in seen and await layout.joined(
                    self.api, actor, group["id"]
                ):
                    withheld.append(group["id"])
            if owner and enrolled and access["published"]:
                status, result = await layout.directory(
                    self, actor, owner, revision, roles, {"action": "layoutDirectory"}
                )
                if status == 200:
                    available = result
                elif status != 403:
                    return status, result
        _, result = layout.snapshot(actor, owner, revision, joined, access)
        visible = {
            item["id"]
            for rows in (joined, available["categories"])
            for _, item in layout.flatten(rows)
        }
        # Send relative order of authorized entries only, never hidden counts.
        result["order"] = [
            item["id"] for _, item in layout.flatten(groups) if item["id"] in visible
        ]
        if enrolled:
            result["profile"] = await self.db(read_profile)
            result["interests"] = any(r.get("selfAssignable") is True for r in roles)
        result["enrolled"] = enrolled
        result["withheld"] = withheld
        result["available"] = available
        return 200, result

    async def handle(self, actor, action, b):
        now = int(time.time() * 1000)
        if action == "communitySave":
            if not ranks.active(await self.api.get_userinfo_by_id(actor)):
                return ranks.DENY
            return await self.db(save_profile, actor, b)
        if action in policy.ACTIONS:
            return await policy.layout.handle(self, actor, b)
        if action in ranks.ACTIONS:
            status, result = await ranks.handle(self, actor, b)
            # Owner settings must not rely on the independently throttled sidebar.
            if action == "roleState" and status == 200 and result.get("owner"):
                result["profile"] = await self.db(read_profile)
            return status, result
        if (
            actor
            and action not in links.MEMBER
            and not await self.api.is_user_admin(actor)
        ):
            return problem(403, "Server administrator required")
        if action in links.ACTIONS:
            return await links.handle(self, actor, action, b, now)
        if action == "apply":
            username = b.get("username")
            display = b.get("display", "")
            note = b.get("note", "")
            if (
                set(b) - {"action", "username", "display", "note", "invite"}
                or ("invite" in b and not links.fingerprint(b["invite"]))
                or not clean(username, 32)
                or not re.fullmatch("[a-z][a-z0-9._-]{1,31}", username)
                or not queue_text(display, 64)
                or not queue_text(note, 300)
                or (self.note and not note.strip())
            ):
                return problem(400, "Check the name and application note")
            try:
                await self.api.check_username(username)
            except SynapseError:
                return problem(409, "That username is unavailable")
            return await self.enroll(
                username, display.strip(), note.strip(), b.get("invite")
            )
        if action == "count":
            return await self.db(self.count, now)
        if action == "queue":
            return await self.db(self.queue, now)
        if action == "decide":
            rid = b.get("id")
            decision = b.get("decision")
            if (
                set(b) != {"action", "id", "decision"}
                or not clean(rid, 32)
                or not re.fullmatch("[0-9a-f]{32}", rid)
                or decision not in ("approve", "deny")
            ):
                return problem(400, "Invalid decision")
            link = await self.db(links.source, rid)
            if (
                decision == "approve"
                and link
                and await links.check_rooms(self.api, link["issuer"], link["rooms"])
                is None
            ):
                return links.FORBIDDEN
            status, data = await self.db(
                self.decide, actor, rid, decision, int(time.time() * 1000), link
            )
            if status == 200 and "account" in data:
                data["delivery"] = await links.deliver(
                    self, link, rid, data.pop("account")
                )
            return status, data
        receipt = b.get("receipt")
        if not clean(receipt, 43) or not re.fullmatch("[a-zA-Z0-9_-]{43}", receipt):
            return problem(404, "Request not found")
        row = await self.db(self.lookup, digest(receipt), now)
        if not row:
            return problem(404, "Request not found")
        rid, username, display, state, expiry = row
        if action == "status":
            return 200, {
                "id": rid,
                "state": state,
                "username": username,
                "expires": expiry,
            }
        if state != "approved":
            return problem(409, "Not available for activation")
        password = b.get("password")
        if (
            set(b) != {"action", "receipt", "password"}
            or not isinstance(password, str)
            or len(password) > 128
            or len(password.strip()) < 12
            or not clean(password, 128)
        ):
            return problem(400, "Use at least 12 characters")
        hs = self.api._hs
        if (
            len(
                unicodedata.normalize("NFKC", password).encode()
                + hs.config.auth.password_pepper.encode()
            )
            > 72
        ):
            return problem(400, "Choose a shorter password")
        try:
            hs.get_password_policy_handler().validate_password(password)
            await self.api.check_username(username)
        except SynapseError:
            return problem(400, "Check username or password policy")
        link = await self.db(links.source, rid)
        if link and (
            link["existing"]
            or link["revoked"]
            or await links.check_rooms(
                self.api,
                link["issuer"],
                link["rooms"],
                self.api.get_qualified_user_id(username),
            )
            is None
        ):
            return links.INVALID
        password_hash = await hs.get_auth_handler().hash(password)
        if not await self.db(self.claim, rid, int(time.time() * 1000)):
            return problem(409, "Request expired")
        try:
            uid = await hs.get_registration_handler().register_user(
                localpart=username,
                password_hash=password_hash,
                default_display_name=display or username,
                admin=False,
                approved=True,
            )
            if uid != self.api.get_qualified_user_id(username):
                raise RuntimeError()
        except Exception:  # noqa: BLE001 - ambiguous creation must fail closed
            await self.db(self.complete, rid, username, "interrupted")
            return problem(
                409,
                "Creation not confirmed. Try signing in or contact an administrator.",
            )
        await self.db(self.complete, rid, username, "created")
        delivery = await links.deliver(self, link, rid, uid)
        return 200, {"state": "created", "username": username, "delivery": delivery}

    async def enroll(self, username, display, note, invite, actor=""):
        account = actor or self.api.get_qualified_user_id(username)
        if invite:
            link = await self.db(
                links.active, links.fingerprint(invite), int(time.time() * 1000)
            )
            if (
                not link
                or await links.check_rooms(
                    self.api, link["issuer"], link["rooms"], account
                )
                is None
            ):
                return links.INVALID
        status, data = await self.db(
            self.submit,
            username,
            display,
            note,
            secrets.token_urlsafe(32),
            int(time.time() * 1000),
            invite,
            account,
            bool(actor),
        )
        if status == 200 and actor:
            data.pop("receipt")
            if data["state"] == "created":
                data["delivery"] = await links.deliver(self, link, data["id"], actor)
        return status, data

    def cleanup(self, tx, now):
        tx.execute(
            "UPDATE hail_applications SET state='expired',note='',display='' WHERE until_ms<=? AND state IN ('pending','approved')",
            (now,),
        )
        tx.execute(
            "DELETE FROM hail_applications WHERE until_ms<?", (now - 7 * 86400000,)
        )
        tx.execute("DELETE FROM hf_access_log WHERE at_ms<?", (now - 90 * 86400000,))

    def submit(
        self, tx, username, display, note, receipt, now, invite, account, existing
    ):
        self.cleanup(tx, now)
        tx.execute(
            "SELECT COUNT(*) FROM hail_applications WHERE state IN ('pending','approved')"
        )
        if tx.fetchone()[0] >= 250:
            return problem(429, "Queue full")
        tx.execute(
            "SELECT id FROM hail_applications WHERE username=? AND state IN ('pending','approved')",
            (username,),
        )
        if tx.fetchone():
            return problem(409, "That username is unavailable")
        rid = secrets.token_hex(16)
        state = "pending"
        expiry = now + self.duration
        if invite:
            link = links.reserve(tx, invite, rid, account, existing, now)
            if link is None:
                return links.INVALID
            if not link:
                return problem(409, "Already claimed")
            if link["expires"]:
                expiry = min(expiry, link["expires"])
            if not link["review"]:
                state = "created" if existing else "approved"
        tx.execute(
            "INSERT INTO hail_applications VALUES (?,?,?,?,?,?,?,?)",
            (
                rid,
                digest(receipt),
                username,
                display,
                note,
                state,
                now,
                expiry,
            ),
        )
        log(tx, rid, username, "applicant", "requested", now)
        if state == "created":
            links.grant(tx, rid)
        return 200, {
            "state": state,
            "id": rid,
            "receipt": receipt,
            "expires": expiry,
            "username": username,
        }

    def count(self, tx, now):
        tx.execute(
            "SELECT COUNT(*) FROM hail_applications WHERE state='pending' AND until_ms>?",
            (now,),
        )
        return 200, {"pending": tx.fetchone()[0]}

    def queue(self, tx, now):
        self.cleanup(tx, now)
        tx.execute(
            "SELECT id,username,display,note,at_ms,until_ms FROM hail_applications WHERE state='pending' ORDER BY at_ms,id"
        )
        items = [
            {"id": i, "username": u, "display": d, "note": n, "at": a, "expires": e}
            for i, u, d, n, a, e in tx.fetchall()
        ]
        for item in items:
            link = links.source(tx, item["id"])
            if link:
                item.update(source=link, existing=link["existing"])
        tx.execute(
            "SELECT username,actor,action,at_ms FROM hf_access_log ORDER BY at_ms DESC LIMIT 100"
        )
        return 200, {
            "requests": items,
            "audit": [
                {"username": u, "actor": a, "action": s, "at": t}
                for u, a, s, t in tx.fetchall()
            ],
        }

    def decide(self, tx, actor, rid, decision, now, link):
        self.cleanup(tx, now)
        tx.execute(
            "SELECT username FROM hail_applications WHERE id=? AND state='pending'",
            (rid,),
        )
        user = tx.fetchone()
        if not user:
            return problem(409, "No longer pending")
        if link and link["existing"]:
            tx.execute(
                "SELECT account FROM hail_claims WHERE request_id=? AND existing=1",
                (rid,),
            )
            identity = tx.fetchone()
            if not identity:
                return problem(409, "Missing authenticated claimant")
            account = identity[0]
        else:
            account = self.api.get_qualified_user_id(user[0])
        if actor == account:
            return problem(409, "No longer pending")
        state = "approved" if decision == "approve" else "denied"
        tx.execute(
            "UPDATE hail_applications SET state=?,note='',display=CASE WHEN ?='denied' THEN '' ELSE display END WHERE id=? AND state='pending'",
            (state, state, rid),
        )
        if tx.rowcount != 1:
            return problem(409, "No longer pending")
        log(tx, rid, user[0], actor, state, now)
        if link and link["existing"] and state == "approved":
            tx.execute(
                "UPDATE hail_applications SET state='created' WHERE id=?", (rid,)
            )
            links.grant(tx, rid)
            return 200, {
                "state": state,
                "account": account,
            }
        return 200, {"state": state}

    def lookup(self, tx, key, now):
        self.cleanup(tx, now)
        tx.execute(
            "SELECT id,username,display,state,until_ms FROM hail_applications WHERE receipt=?",
            (key,),
        )
        return tx.fetchone()

    def claim(self, tx, rid, now):
        tx.execute(
            "UPDATE hail_applications SET state='creating' WHERE id=? AND state='approved' AND until_ms>?",
            (rid, now),
        )
        return tx.rowcount == 1

    def complete(self, tx, rid, username, state):
        tx.execute(
            "UPDATE hail_applications SET state=?,display='',note='' WHERE id=? AND state='creating'",
            (state, rid),
        )
        if state == "created":
            links.grant(tx, rid)
        log(tx, rid, username, "applicant", state, int(time.time() * 1000))
