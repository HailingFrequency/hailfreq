"""Bind managed layout policy to the single-process approval bridge.

The internal LiveKit recheck has a separate credential and is never proxied.
Do not call registration.handle recursively from Matrix event callbacks.
"""

import json
import secrets
from pathlib import Path

import hail_layout as layout
import hail_roles as ranks
from synapse.http.server import DirectServeJsonResource

ACTIONS = layout.ACTIONS
VOICE_PATH = "/_hailfreq/voice-check"


class VoiceCheck(DirectServeJsonResource):
    def __init__(self, service, filename):
        super().__init__()
        self.service = service
        self.key = Path(filename).read_bytes().strip()
        if not 32 <= len(self.key) <= 128:
            raise ValueError("Invalid voice checker configuration")

    async def _async_render_POST(self, req):
        req.setHeader(b"Cache-Control", b"no-store")
        deny = (403, {"error": "Internal service required"})
        auth = req.getHeader(b"Authorization") or b""
        if (
            req.path != VOICE_PATH.encode()
            or req.args
            or req.getHeader("Origin")
            or not secrets.compare_digest(auth, b"Bearer " + self.key)
        ):
            return deny
        try:
            raw = req.content.read(2049)
            if len(raw) > 2048:
                return deny
            data = json.loads(raw)
            if not isinstance(data, dict) or set(data) != {"actor", "roomId"}:
                return deny
            actor = data["actor"]
            room = data["roomId"]
            if not layout.valid_id(room):
                return deny
            svc = self.service
            # Apply the same canonical local-user check as the layout ACLs.
            if not await layout.member(svc.api, actor):
                return deny
            await ready(svc)
            result = await layout.voice_for(svc, actor, room)
            state = await svc.api.get_room_state(room, [("m.room.member", actor)])
            event = state.get(("m.room.member", actor))
            if not event or event.content.get("membership") != "join":
                result = {**result, "speak": False, "listen": False, "connect": False}
            return 200, result
        except Exception:  # noqa: BLE001 - never log internal payloads
            return 503, {"error": "Cannot confirm access"}


async def ready(service):
    if service.ready:
        return
    await service.lock.acquire()
    try:
        if not service.ready:
            await service.db(service.setup)
            service.ready = True
    finally:
        service.lock.release()


def bind(service, config):
    if config.get("voice_guard_file"):
        service.api.register_web_resource(
            VOICE_PATH, VoiceCheck(service, config["voice_guard_file"])
        )

    async def filter_event(event, state):
        await ready(service)
        return await layout.check_event(service, event, state), None

    service.api.register_third_party_rules_callbacks(check_event_allowed=filter_event)
    service.retry_evictions = True

    async def retry():
        if not service.retry_evictions or service.lock.locked:
            return
        # Recheck memberships inherited on upgrade even on an idle server.
        # Initialize before taking the lock: evictions trigger filter_event.
        await ready(service)
        await service.lock.acquire()
        try:
            if service.ready and service.retry_evictions:
                await reconcile(service)
        finally:
            service.lock.release()

    service.api.looping_background_call(retry, 15000)


async def handoff_ready(service, actor):
    owner, _, roles = await service.db(ranks.policy)
    pending = await service.db(ranks.offer, owner)
    if not pending or pending["recipient"] != actor:
        return True  # The normal transaction rejects expired or unrelated offers.
    ids = await service.db(ranks.assigned, owner)
    for _, room in layout.flatten(await service.db(layout.categories)):
        if not await layout.binding(service.api, actor, room, False):
            return False
        policy = await service.db(layout.room_policy, room["id"])
        if policy is None:
            return False
        if (
            policy.archived or not policy.rights(actor, roles, ids, owner)["view"]
        ) and await layout.joined(service.api, owner, room["id"]):
            return False
    return True


async def reconcile(service):
    # State events are checked at write time. Also revoke existing membership:
    # removing a menu item alone cannot stop future encrypted room traffic.
    service.retry_evictions = True
    categories = await service.db(layout.categories)
    owner, _, _ = await service.db(ranks.policy)
    failed = False
    for category in categories:
        for item in [*category["channels"], category]:
            room = item["id"]
            state = await service.api.get_room_state(room, [(layout.MEMBER, None)])
            accounts = layout.non_owner_members(state, owner)
            if not accounts:
                continue
            denied = set(await service.db(layout.denied_members, room, accounts))
            # Withdraw stale directory invites, not manual invites or existing
            # joins merely because discovery was turned off.
            for account in accounts:
                event = state[(layout.MEMBER, account)]
                content = {"reason": "Community view permission removed"}
                if account not in denied:
                    if not layout.requested_invite(
                        event
                    ) or await layout.request_current(service, event):
                        continue
                    content[layout.WITHDRAW_REQUEST] = event.event_id
                try:
                    leave = await service.api.update_room_membership(
                        owner, account, room, "leave", content
                    )
                    if leave is not None:
                        await service.db(
                            layout.record_eviction, room, account, leave.event_id
                        )
                except Exception:  # noqa: BLE001 - do not disclose affected member IDs
                    failed = True
    if failed:
        raise RuntimeError("Membership reconciliation required")
    service.retry_evictions = False
