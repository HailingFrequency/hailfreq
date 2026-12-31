import {
  ClientEvent,
  MatrixEventEvent,
  Preset,
  ReceiptType,
  RoomEvent,
  RoomStateEvent,
  Visibility,
  type EventTimeline,
  type IContent,
  type IEvent,
  type MatrixClient,
  type MatrixError,
  type MatrixEvent,
  type Room,
} from "matrix-js-sdk";
import { localAccount } from "./invitePeople";
import { validRoomId } from "./stationSetup";

const direct = "org.hailfreq.direct";
const algorithm = "m.megolm.v1.aes-sha2";
// Immutable m.room.create survives Synapse's stripped invite state, unlike
// arbitrary state events. The sender and recipient bind both ends of the DM.
type DirectCreation = {
  type: typeof direct;
  "m.federate": false;
  [direct]: { version: 1; recipient: string };
};

function validPeer(client: MatrixClient, peer: unknown): peer is string {
  return !!client.getUserId() && typeof peer === "string" && localAccount(client, peer) === peer;
}

// Attach only to the write itself. A timeout, 5xx, lost reply or a later
// validation/cleanup error is not evidence that the write was rejected.
function releaseOnRejection(release: () => void, joinId?: string) {
  return (error: unknown): never => {
    const response = error as MatrixError | undefined;
    const status = response?.httpStatus;
    if (!status || ![400, 401, 403, 404, 413, 429].includes(status)) throw error;
    // joinRoom also queries keys AFTER joining. Don't release on a different
    // endpoint or an unidentifiable non-Matrix HTTP failure from that step.
    if (joinId) {
      const url = response.url;
      const fromJoin = url
        ? decodeURIComponent(new URL(url).pathname).endsWith(`/join/${joinId}`)
        : !!response.errcode;
      if (!fromJoin) throw error;
    }
    release();
    throw error;
  };
}

// A lost createRoom response can still mean a room and invitation were
// committed. Keep the reservation across views until sync identifies the room.
const pending = new WeakMap<MatrixClient, Map<string, Promise<string>>>();
export async function startDirect(client: MatrixClient, peer: string): Promise<string> {
  if (!validPeer(client, peer)) throw Error("Choose another account on this server.");
  if (!client.isInitialSyncComplete() || !client.getCrypto())
    throw Error("Wait for encrypted messages to sync.");
  if (directPreference(client, peer).blocked) throw Error("Unblock this account to send messages.");
  const match = conversations(client).find((thread) => thread.peer === peer);
  if (match) {
    if (match.state === "unsafe") throw Error("Cannot verify this conversation's privacy.");
    return match.id;
  }
  let starts = pending.get(client);
  if (!starts) pending.set(client, (starts = new Map()));
  const existing = starts.get(peer);
  if (existing) return existing;
  const result = createDirect(client, peer, () => starts.delete(peer)).catch(() => {
    throw Error("Could not confirm the invitation. Check your messages after sync before trying again.");
  });
  starts.set(peer, result);
  return result;
}

async function createDirect(client: MatrixClient, peer: string, release: () => void) {
  const creation: DirectCreation = {
    type: direct,
    "m.federate": false,
    [direct]: { version: 1, recipient: peer },
  };
  const request = client.createRoom({
    preset: Preset.PrivateChat,
    visibility: Visibility.Private,
    invite: [peer],
    is_direct: true,
    creation_content: creation,
    power_level_content_override: { invite: 100 },
    initial_state: [
      { type: "m.room.join_rules", state_key: "", content: { join_rule: "invite" } },
      { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "joined" } },
      { type: "m.room.guest_access", state_key: "", content: { guest_access: "forbidden" } },
      { type: "m.room.encryption", state_key: "", content: { algorithm } },
    ],
  });
  const { room_id } = await request.catch(releaseOnRejection(release));
  if (!validRoomId(room_id) || directPreference(client, peer).blocked) throw Error();
  const room = client.getRoom(room_id);
  if (room) {
    const synced = thread(client, room);
    if (synced?.peer !== peer || (synced.state !== "waiting" && synced.state !== "ready")) throw Error();
  }
  return room_id;
}

export type DirectThread = {
  id: string;
  peer: string;
  state: "request" | "ready" | "waiting" | "unsafe";
  // Confirmed readable texts only; a lower bound while either flag is set.
  unread: number;
  olderUnread: boolean;
  pendingDecryption: boolean;
  muted: boolean;
  blocked: boolean;
  updated: number;
};

// Route even an unsafe tagged room away from normal chat and crew invitations.
export function isDirectRoom(_client: MatrixClient, room: Room): boolean {
  return room.currentState.getStateEvents("m.room.create", "")?.event?.content?.type === direct;
}

function validPower(power: IContent, creator: string, version: string) {
  const { users, events = {}, users_default = 0, state_default = 50 } = power;
  // v12 creators have implicit, unbounded power and MUST NOT be listed.
  // Preserve Synapse's event map; the invited party gets no state or invite rights.
  return (
    power.invite === 100 &&
    users_default === 0 &&
    state_default === 50 &&
    !!users &&
    typeof users === "object" &&
    !Array.isArray(users) &&
    (version === "12"
      ? Object.keys(users).length === 0
      : Object.keys(users).length === 1 && users[creator] === 100) &&
    !!events &&
    typeof events === "object" &&
    !Array.isArray(events) &&
    Object.values(events).every((level) => typeof level === "number" && level > 0)
  );
}

// Synapse sends create, join rules, encryption and both membership events in
// stripped invites, but not power or history. Never treat that as send access.
function safeState(
  events: Partial<IEvent>[],
  id: string,
  me: string,
  peer: string,
  state: DirectThread["state"],
): boolean {
  const create = events.find((e) => e.type === "m.room.create");
  const creator = create?.sender,
    data = create?.content;
  if (!data || (creator !== me && creator !== peer) || !validRoomId(id)) return false;
  const recipient = creator === me ? peer : me;
  const version = data.room_version;
  if (
    data.type !== direct ||
    data[direct]?.version !== 1 ||
    data[direct].recipient !== recipient ||
    data["m.federate"] !== false ||
    data.predecessor !== undefined ||
    data.additional_creators !== undefined ||
    (data.creator !== undefined && data.creator !== creator) ||
    (version !== "12" && version !== "11") ||
    (state === "request" && recipient !== me) ||
    (state === "waiting" && creator !== me)
  )
    return false;

  const required = new Map<string, (content: IContent) => boolean>([
    ["m.room.create", () => true],
    ["m.room.encryption", (c) => c.algorithm === algorithm],
    ["m.room.join_rules", (c) => c.join_rule === "invite"],
    ["m.room.history_visibility", (c) => c.history_visibility === "joined"],
    ["m.room.guest_access", (c) => c.guest_access === "forbidden"],
    ["m.room.power_levels", (c) => validPower(c, creator, version)],
  ]);
  const members = new Set([creator, recipient]);
  for (const e of events) {
    const { type, content, state_key: key, sender } = e;
    if (
      e.room_id !== id ||
      !type ||
      !content ||
      e.unsigned?.redacted_because ||
      (state !== "request" && !e.event_id)
    )
      return false;
    if (type === "m.room.member") {
      if (!key || !members.delete(key)) return false;
      if (key === recipient && state !== "ready") {
        if (sender !== creator || content.membership !== "invite" || content.is_direct !== true)
          return false;
      } else if (sender !== key || content.membership !== "join") return false;
    } else {
      // Reject unexpected state, including nets, crew links, Spaces and tombstones.
      if (
        key !== "" ||
        sender !== creator ||
        !required.get(type)?.(content) ||
        e.unsigned?.replaces_state ||
        e.unsigned?.prev_content
      )
        return false;
      required.delete(type);
    }
  }
  if (state === "request") {
    required.delete("m.room.history_visibility");
    required.delete("m.room.guest_access");
    required.delete("m.room.power_levels");
  }
  return !members.size && !required.size;
}

function safeRoom(room: Room, me: string, peer: string, state: DirectThread["state"]) {
  const events = [...room.currentState.events.values()].flatMap((rows) => [...rows.values()]);
  const invited = state === "ready" ? 0 : 1;
  return (
    room.getJoinedMemberCount() === 2 - invited &&
    room.getInvitedMemberCount() === invited &&
    room.getMembers().length === 2 &&
    room.getMember(me)?.membership === room.getMyMembership() &&
    room.getMember(peer)?.membership === (state === "waiting" ? "invite" : "join") &&
    events.every((event) => !event.isRedacted() && !event.isSending()) &&
    safeState(
      events.map((event) => event.event),
      room.roomId,
      me,
      peer,
      state,
    )
  );
}

function thread(client: MatrixClient, room: Room) {
  const me = client.getUserId(),
    membership = room.getMyMembership();
  if (!me || !isDirectRoom(client, room) || (membership !== "join" && membership !== "invite")) return;
  const create = room.currentState.getStateEvents("m.room.create", "")!;
  const creator = create.getSender(),
    recipient = create.getWireContent()[direct]?.recipient;
  const peer = creator === me ? recipient : creator;
  if (!validPeer(client, peer)) return;
  let state: DirectThread["state"] =
    membership === "invite"
      ? "request"
      : room.getMember(peer)?.membership === "invite"
        ? "waiting"
        : "ready";
  if (!safeRoom(room, me, peer, state)) state = "unsafe";
  return { id: room.roomId, peer, state, ...directPreference(client, peer) };
}

// The SDK synthesizes receipts for local echoes and even treats a final
// message from us as reading everything. Only use a server receipt (public
// or private) whose target actually occurs in this live timeline.
function readWindow(room: Room, me: string) {
  const events = room.getLiveTimeline().getEvents();
  const boundary = room.getEventReadUpTo(me, true);
  const first = boundary ? events.findIndex((e) => e.getId() === boundary) + 1 : 0;
  const creation = room.currentState.getStateEvents("m.room.create", "")?.getId();
  const olderUnread =
    first === 0 &&
    room.oldState.paginationToken !== null &&
    !events.some((e) => creation && e.getId() === creation);
  return { events, first, olderUnread };
}

function awaitingText(event: MatrixEvent, id: string, peer: string) {
  return (
    event.getSender() === peer &&
    event.getRoomId() === id &&
    !event.isState() &&
    !event.isSending() &&
    !event.isRedacted() &&
    event.isEncrypted() &&
    event.getWireContent().algorithm === algorithm &&
    (!event.getClearContent() || event.isDecryptionFailure())
  );
}

export function conversations(client: MatrixClient): DirectThread[] {
  const result: DirectThread[] = [];
  for (const room of client.getRooms()) {
    const item = thread(client, room);
    if (!item) continue;
    const me = client.getSafeUserId();
    let updated = room.currentState.getStateEvents("m.room.member", me)?.getTs() || 0;
    let unread = 0,
      olderUnread = false,
      pendingDecryption = false;
    if (item.state === "ready" && !item.blocked) {
      const range = readWindow(room, me);
      olderUnread = range.olderUnread;
      for (const [i, event] of range.events.entries()) {
        if (i >= range.first && awaitingText(event, item.id, item.peer)) pendingDecryption = true;
        const message = readable(event, item.id, me, item.peer);
        if (!message) continue;
        updated = Math.max(updated, message.ts);
        if (message.sender === item.peer && i >= range.first) unread++;
      }
    }
    result.push({ ...item, updated, unread, olderUnread, pendingDecryption });
  }
  return result.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
}

// joinRoom may return before membership sync. Don't allow a second response
// (in particular, a stale decline) against that same invitation.
const answered = new WeakSet<MatrixEvent>();
export async function answerDirect(client: MatrixClient, id: string, accept: boolean): Promise<void> {
  const room = client.getRoom(id),
    me = client.getUserId();
  const invite = me && room?.currentState.getStateEvents("m.room.member", me);
  const item = room && thread(client, room);
  if (
    !me ||
    !item ||
    !invite ||
    answered.has(invite) ||
    item.id !== id ||
    !validRoomId(id) ||
    room?.getMyMembership() !== "invite" ||
    invite.getWireContent().membership !== "invite" ||
    (accept && (item.state !== "request" || item.blocked || !client.getCrypto())) ||
    !client.isInitialSyncComplete()
  )
    throw Error("This request is unavailable.");
  answered.add(invite);
  const rejected = releaseOnRejection(() => answered.delete(invite), accept ? id : undefined);
  try {
    if (!accept) {
      await client.leave(id).catch(rejected);
      return;
    }
    const joined = await client.joinRoom(id).catch(rejected);
    if (joined.roomId !== id) throw Error();
    const full = await client.roomState(id);
    if (
      !safeState(full, id, me, item.peer, "ready") ||
      full.find((e) => e.type === "m.room.create")?.sender !== item.peer
    ) {
      await client.leave(id);
      throw Error();
    }
  } catch {
    throw Error("Could not confirm the request. Check your inbox after sync.");
  }
}

function ready(client: MatrixClient, id: string) {
  const room = client.getRoom(id),
    me = client.getUserId();
  if (!me || !room || room.roomId !== id) return;
  const item = thread(client, room);
  if (!item || item.state !== "ready" || item.blocked) return;
  return { room, me, peer: item.peer };
}

export async function sendDirect(client: MatrixClient, id: string, text: string): Promise<void> {
  if (typeof text !== "string" || !text.trim() || text.length > 4000)
    throw Error("Enter a message of up to 4,000 characters.");
  try {
    const target = ready(client, id),
      crypto = client.getCrypto();
    if (
      !target ||
      !crypto ||
      !client.isInitialSyncComplete() ||
      !(await crypto.isEncryptionEnabledInRoom(id))
    )
      throw Error();
    const { room, me, peer } = target;
    const audience = await room.getEncryptionTargetMembers();
    const state = await client.roomState(id);
    const current = ready(client, id);
    if (
      audience.length !== 2 ||
      ![me, peer].every((user) => audience.some((m) => m.userId === user)) ||
      !safeState(state, id, me, peer, "ready") ||
      !current ||
      current.room !== room ||
      current.me !== me ||
      current.peer !== peer ||
      !client.isInitialSyncComplete() ||
      client.getCrypto() !== crypto ||
      !room.hasEncryptionStateEvent()
    )
      throw Error();
    // The SDK decides whether to encrypt synchronously from this room and
    // hasEncryptionStateEvent(). No await between the final guard and dispatch.
    const result = await client.sendTextMessage(id, text.trim());
    if (!result.event_id) throw Error();
  } catch {
    throw Error("Encrypted delivery not confirmed. Check the conversation before retrying.");
  }
}

type DirectMessage = { id: string; sender: string; body: string; ts: number };
function readable(
  event: MatrixEvent,
  roomId: string,
  me: string,
  peer: string,
): DirectMessage | undefined {
  const sender = event.getSender(),
    id = event.getId(),
    ts = event.getTs();
  if (
    !id ||
    (sender !== me && sender !== peer) ||
    event.getRoomId() !== roomId ||
    event.isState() ||
    event.isRedacted() ||
    event.isSending() ||
    !Number.isSafeInteger(ts) ||
    !event.isEncrypted() ||
    event.getWireContent().algorithm !== algorithm ||
    event.isDecryptionFailure() ||
    event.getType() !== "m.room.message"
  )
    return;
  // getContent() could expose a plaintext replacement of an encrypted message.
  const clear = event.getClearContent();
  if (clear?.msgtype !== "m.text" || typeof clear.body !== "string" || !clear.body.trim()) return;
  return { id, sender, body: clear.body, ts };
}

export function directHistory(client: MatrixClient, id: string): DirectMessage[] {
  const target = ready(client, id);
  if (!target) return [];
  const { room, me, peer } = target;
  const result: DirectMessage[] = [];
  for (const event of room.getLiveTimeline().getEvents()) {
    const message = readable(event, id, me, peer);
    if (message) result.push(message);
  }
  return result.sort((a, b) => a.ts - b.ts);
}

// Pass the rendered history to guard against events arriving, decrypting or
// being backfilled between render and focus. Never fetch and acknowledge in
// one operation: the older page must first be available to the reader.
export async function markDirectRead(
  client: MatrixClient,
  id: string,
  displayed?: readonly Pick<DirectMessage, "id">[],
): Promise<boolean> {
  const target = ready(client, id);
  if (!target || !client.isInitialSyncComplete()) return false;
  const { room, me, peer } = target;
  const { events, first, olderUnread } = readWindow(room, me);
  if (olderUnread) return false;
  const shown = displayed && new Set(displayed.map((m) => m.id));
  // Matrix receipts advance in timeline order, not by sender timestamp.
  let last: MatrixEvent | undefined;
  for (let i = first; i < events.length; i++) {
    if (awaitingText(events[i], id, peer)) return false;
    const message = readable(events[i], id, me, peer);
    if (!message) continue;
    if (shown && !shown.has(message.id)) return false;
    last = events[i];
  }
  if (!last) return false;
  try {
    await client.sendReadReceipt(last, ReceiptType.ReadPrivate, true);
    return true;
  } catch {
    throw Error("Could not mark messages read.");
  }
}

// Account data is private to this Matrix account, not room state. Never use
// the global ignored-user list: these controls must not affect shared channels.
const preferences = "org.hailfreq.direct.preferences.v1";
type Preference = { muted: boolean; blocked: boolean };
type Settings = Record<string, Preference>;
declare module "matrix-js-sdk/lib/@types/event" {
  interface AccountDataEvents {
    [preferences]: Settings;
  }
}

export function directPreference(client: MatrixClient, peer: string): Preference {
  const entry = client.getAccountData(preferences)?.getContent<Settings>()[peer];
  return { muted: entry?.muted === true, blocked: entry?.blocked === true };
}

const writes = new WeakMap<MatrixClient, Promise<void>>();
export async function setDirectPreference(
  client: MatrixClient,
  peer: string,
  key: keyof Preference,
  value: boolean,
): Promise<void> {
  // One account data event is replaced as a whole. Serialize read/modify/write
  // through sync echo, even across unmounts or requests from separate views.
  const write = (writes.get(client) ?? Promise.resolve()).then(async () => {
    if (
      !validPeer(client, peer) ||
      !client.isInitialSyncComplete() ||
      (key !== "blocked" && key !== "muted") ||
      typeof value !== "boolean"
    )
      throw Error();
    const next = { ...client.getAccountData(preferences)?.getContent<Settings>() };
    const entry = { ...directPreference(client, peer), [key]: value };
    if (entry.blocked || entry.muted) next[peer] = entry;
    else delete next[peer];
    await client.setAccountData(preferences, next);
    if (directPreference(client, peer)[key] !== value) throw Error();
  });
  writes.set(
    client,
    write.catch(() => {}),
  );
  try {
    await write;
  } catch {
    throw Error("Could not confirm the message preference.");
  }
}

// Share a bounded scan between the badge and inbox. A timeline reset gets a
// new budget. On failure, no progress or budget exhaustion, leave olderUnread
// set and let the existing Load earlier messages control continue manually.
type Scan = { remaining: number; loading?: Promise<void> };
const scans = new WeakMap<EventTimeline, Scan>();
function backfillPage(client: MatrixClient, room: Room) {
  const token = room.oldState.paginationToken;
  if (token === null || !client.isInitialSyncComplete() || client.getRoom(room.roomId) !== room)
    return;
  const timeline = room.getLiveTimeline();
  const scan: Scan = scans.get(timeline) ?? { remaining: 4 };
  if (scan.loading) return scan.loading;
  if (!scan.remaining || !readWindow(room, client.getSafeUserId()).olderUnread) return;
  scans.set(timeline, scan);
  scan.remaining--;
  scan.loading = client.scrollback(room, 30).then(
    () => {
      if (room.oldState.paginationToken === token) scan.remaining = 0;
      scan.loading = undefined;
    },
    () => {
      scan.remaining = 0;
      scan.loading = undefined;
    },
  );
  return scan.loading;
}

export function subscribeDirect(client: MatrixClient, refresh: () => void): () => void {
  let active = true,
    queued = false,
    synced = client.isInitialSyncComplete();
  const changed = new Set<Room>();
  const loading = new Set<Room>();
  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      if (!active) return;
      queued = false;
      // Initial sync only decrypts critical events. Also request older loaded
      // text from the SDK; its Decrypted event will refresh the log separately.
      for (const room of changed) {
        const item = thread(client, room);
        if (item?.state !== "ready" || item.blocked) continue;
        if (!loading.has(room)) {
          const page = backfillPage(client, room);
          if (page) {
            loading.add(room);
            void page.then(() => {
              loading.delete(room);
              // Empty pages don't emit timeline events. Recheck access,
              // decryption and the receipt boundary before each next page.
              if (active) update(room);
            });
          }
        }
        for (const event of room.getLiveTimeline().getEvents()) {
          if (
            event.shouldAttemptDecryption() &&
            !event.isState() &&
            (event.getSender() === item.peer || event.getSender() === client.getUserId())
          )
            void client.decryptEventIfNeeded(event).catch(() => {});
        }
      }
      changed.clear();
      refresh();
    });
  }
  function update(room?: Room) {
    if (room && isDirectRoom(client, room)) {
      changed.add(room);
      schedule();
    }
  }
  function sync() {
    const complete = client.isInitialSyncComplete();
    if (complete && !synced) client.getRooms().forEach(update);
    synced = complete;
  }
  function eventChanged(event: MatrixEvent) {
    const id = event.getRoomId();
    if (id) update(client.getRoom(id) ?? undefined);
  }
  // /sync ephemeral receipts can omit room_id. RoomEvent supplies the room.
  function receipt(_event: MatrixEvent, room: Room) {
    update(room);
  }
  function account(event: MatrixEvent) {
    if (event.getType() === preferences) client.getRooms().forEach(update);
  }
  const roomEvents = [ClientEvent.Room, RoomEvent.MyMembership, RoomEvent.TimelineReset] as const;
  // ClientEvent.Event fires after the SDK applies joined/invited count summaries.
  const eventTypes = [
    ClientEvent.Event,
    RoomEvent.Timeline,
    RoomEvent.Redaction,
    RoomEvent.LocalEchoUpdated,
    RoomStateEvent.Events,
    MatrixEventEvent.Decrypted,
  ] as const;
  for (const name of roomEvents) client.on(name, update);
  for (const name of eventTypes) client.on(name, eventChanged);
  client.on(RoomEvent.Receipt, receipt);
  client.on(ClientEvent.Sync, sync);
  client.on(ClientEvent.AccountData, account);
  client.on(ClientEvent.DeleteRoom, schedule);
  client.getRooms().forEach(update);
  return () => {
    active = false;
    for (const name of roomEvents) client.off(name, update);
    for (const name of eventTypes) client.off(name, eventChanged);
    client.off(RoomEvent.Receipt, receipt);
    client.off(ClientEvent.Sync, sync);
    client.off(ClientEvent.AccountData, account);
    client.off(ClientEvent.DeleteRoom, schedule);
  };
}
