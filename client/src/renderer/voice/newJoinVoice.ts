import { RoomEvent, SyncState, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { CHANNEL_TYPE_EVENT, INDEPENDENT_VOICE } from "../matrix/channels";
import { NET_PRIORITY_EVENT, SHIP_TYPE_EVENT } from "../matrix/nets";
import { KEY_AUTHORITY_PL } from "./sframeKeys";
import { localAccount } from "../matrix/invitePeople";
import type { LayoutState } from "../matrix/layoutTypes";
import { inviteIdentity, prepareVoice } from "../matrix/loungeSetup";
import { registration } from "../matrix/registration";

type Options = {
  layout: () => LayoutState | undefined;
  /** Live guard: Lounge idle, no Station, sign-out or manual repair in progress. */
  disconnected: () => boolean;
  manual: (message: string) => void;
};

const fallback = "Automatic voice setup wasn’t confirmed. Check room permissions and membership. If needed, leave voice and use Channel guide → Invite to net → Finish voice setup.";

function binding(state: LayoutState | undefined, actor: string, id: string) {
  if (!state?.owner || state.actor !== actor || !state.channelAccess) return;
  const { archived } = state.channelAccess;
  for (const category of state.categories) {
    if (archived.includes(category.id) || archived.includes(id)) continue;
    const child = category.channels.find(c => c.id === id && c.kind === "voice");
    if (id === category.id || child) return {
      id, parent: category.id, category: category.name, name: child?.name ?? category.name,
      revision: state.revision,
    };
  }
}
type Call = NonNullable<ReturnType<typeof binding>>;

const excluded = ["m.room.tombstone", SHIP_TYPE_EVENT, "org.hailfreq.operation",
  "org.hailfreq.organization", "org.hailfreq.roster", "org.hailfreq.lead.room"];

function managed(room: Room, actor: string, space: boolean) {
  const state = (type: string) => room.currentState.getStateEvents(type, "")?.getContent();
  const create = state("m.room.create"), priority = state(NET_PRIORITY_EVENT), channel = state(CHANNEL_TYPE_EVENT);
  const owner = room.getMember(actor);
  if (!create || Object.hasOwn(create, "org.hailfreq.direct") || excluded.some(state) ||
      (state("org.hailfreq.net.broadcast")?.value ?? false) !== false || room.getMyMembership() !== "join" ||
      owner?.membership !== "join" || !(owner.powerLevel >= KEY_AUTHORITY_PL) ||
      state("m.room.join_rules")?.join_rule !== "invite" ||
      state("m.room.encryption")?.algorithm !== "m.megolm.v1.aes-sha2") return false;
  return space ? create.type === "m.space" && !channel && !!priority && Number.isInteger(priority.value) &&
    priority.value >= 0 && priority.value <= 100 :
    !create.type && !priority && channel?.value === INDEPENDENT_VOICE;
}

// Megolm sends to a room, not just the joiner. Require a complete, stable,
// joined-only audience and inspect every recipient under the same revision.
function target(client: MatrixClient, actor: string, call: Call) {
  const parent = client.getRoom(call.parent), room = client.getRoom(call.id);
  if (!parent || !room || parent.name !== call.category || room.name !== call.name ||
      !managed(parent, actor, true) || !room.currentState.maySendEvent("m.room.encrypted", actor) ||
      room.currentState.getStateEvents("m.room.history_visibility", "")?.getContent().history_visibility !== "joined") return;
  if (call.id !== call.parent) {
    const via = parent.currentState.getStateEvents("m.space.child", call.id)?.getContent().via;
    if (!managed(room, actor, false) || !Array.isArray(via) || !via.includes(client.getDomain())) return;
  }
  return { parent, room };
}

function audience(client: MatrixClient, actor: string, call: Call, eventId: string) {
  const route = target(client, actor, call);
  if (!route) return;
  const { room, parent } = route;
  // A manager may already have acted. Do not replace a later setup or
  // interpret an unreadable or pending encrypted event as a missing key.
  const timeline = room.getLiveTimeline().getEvents();
  const index = timeline.findIndex(event => event.getId() === eventId);
  if (index < 0 || timeline.slice(index + 1).some(event =>
    (room.getMember(event.getSender() ?? "")?.powerLevel ?? 0) >= KEY_AUTHORITY_PL &&
    (event.getType() === "org.hailfreq.net.sframe-key" || event.getType() === "m.room.encrypted" ||
      event.isDecryptionFailure()))) return;
  const members = room.getJoinedMembers().map(m => m.userId);
  if (!members.includes(actor) || room.getJoinedMemberCount() !== members.length ||
      members.some(id => parent.getMember(id)?.membership !== "join" || room.getMember(id)?.membership !== "join" ||
        (id !== actor && localAccount(client, id) !== id))) return;
  return members.filter(id => id !== actor).sort();
}

// A remount must not replay a join or race an upload already handed to Matrix.
const sessions = new WeakMap<MatrixClient, { seen: Map<string, number>; tail: Promise<void> }>();
const maxAge = 30_000;

export function watchNewJoinVoice(client: MatrixClient, options: Options) {
  const actor = client.getSafeUserId();
  const server = { url: client.getHomeserverUrl(), token: () => client.getAccessToken() };
  const controller = new AbortController();
  const { signal } = controller;

  const since = Date.now();
  const session = sessions.get(client) ?? { seen: new Map<string, number>(), tail: Promise.resolve() };
  sessions.set(client, session);
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  function syncing() {
    const data = client.getSyncStateData();
    return client.getSyncState() === SyncState.Syncing && data?.catchingUp === false && !data.fromCache;
  }

  async function setup(call: Call, joiner: string, eventId: string, current: () => boolean) {
    const { id, parent, revision } = call;
    const recipients = audience(client, actor, call, eventId);
    if (!recipients?.includes(joiner) || !current()) return false;
    const roles = await registration(server, { action: "roleState" }, signal);
    // Earlier role-sidebar servers omit the enrolled bit. Require the owner
    // in the authoritative enrolled roster on every version, not just a title.
    if (!roles.owner || roles.actor !== actor || roles.ownership?.owner !== actor ||
        !roles.initialized || roles.enrolled === false || roles.revision < revision ||
        !roles.members.some(m => m.account === actor && m.owner)) return false;
    for (const subject of recipients) {
      if (!roles.members.some(m => m.account === subject && !m.owner)) return false;
      for (const roomId of new Set([parent, id])) {
        if (!current()) return false;
        const { rights } = await registration(server, { action: "layoutInspect", roomId, subject }, signal);
        if (!rights.view || !rights.connect || !rights.listen) return false;
      }
    }
    if (!current()) return false;
    const allowed = () => current() &&
      JSON.stringify(audience(client, actor, call, eventId)) === JSON.stringify(recipients);
    await prepareVoice(client, id, 0, allowed, async () => {
      // The sidebar may lag a grant. Require matching live revisions around
      // all ACL reads and device readiness, without adopting a new binding.
      const live = await registration(server, { action: "layoutState" }, signal);
      return live.revision === roles.revision &&
        JSON.stringify(binding(live, actor, id)) === JSON.stringify({ ...call, revision: roles.revision });
    });
    return true;
  }
  function timeline(event: MatrixEvent, room: Room | undefined, start: boolean | undefined,
    removed: boolean, data: { liveEvent?: boolean }) {
    if (!room || start || removed || !data?.liveEvent || event.getType() !== "m.room.member" ||
        event.getContent().membership !== "join" || event.getPrevContent().membership !== "invite") return;
    const subject = event.getStateKey(), eventId = event.getId(), ts = event.getTs();
    const now = Date.now(), age = event.getLocalAge();
    if (!subject || event.getSender() !== subject || localAccount(client, subject) !== subject ||
        !eventId?.startsWith("$") || event.getRoomId() !== room.roomId || event.status ||
        !Number.isSafeInteger(age) || age < 0 || age > Math.min(now - since, maxAge) ||
        !Number.isSafeInteger(ts) || ts < since || ts > now || now - ts > maxAge || !syncing()) return;
    for (const [id, time] of session.seen) if (now - time > maxAge) session.seen.delete(id);
    if (session.seen.has(eventId)) return;
    session.seen.set(eventId, ts);
    const call = binding(options.layout(), actor, room.roomId);
    if (!call) return;
    clearTimeout(timers.get(call.id));
    timers.delete(call.id);
    if (!options.disconnected() || !target(client, actor, call)) return options.manual(fallback);
    const identity = inviteIdentity(client), crypto = client.getCrypto();
    const active = () => !signal.aborted && timers.get(call.id) === timer;
    const current = () => active() && syncing() && Date.now() - ts <= maxAge &&
      client.getRoom(call.id)?.getMember(subject)?.events.member?.getId() === eventId &&
      options.disconnected() && !!crypto && client.getCrypto() === crypto &&
      client.isLoggedIn() && client.getUserId() === actor &&
      inviteIdentity(client) === identity &&
      JSON.stringify(binding(options.layout(), actor, call.id)) === JSON.stringify(call);
    // Keep the ticket through queueing and ACL checks. A newer join supersedes
    // the entire batch until the encrypted send is actually handed to Matrix.
    const timer = setTimeout(() => {
      session.tail = session.tail.then(async () => {
        if (!active()) return;
        const ok = await setup(call, subject, eventId, current).catch(() => false);
        if (!active()) return;
        timers.delete(call.id);
        if (!ok) options.manual(fallback);
      });
    }, 600);
    timers.set(call.id, timer);
  }
  client.on(RoomEvent.Timeline, timeline);
  return () => {
    controller.abort();
    for (const timer of timers.values()) clearTimeout(timer);
    client.off(RoomEvent.Timeline, timeline);
  };
}
