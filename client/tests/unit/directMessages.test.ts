import {
  ClientEvent,
  createClient,
  HTTPError,
  MatrixError,
  MatrixEvent,
  MatrixEventEvent,
  ReceiptType,
  Room,
  RoomEvent,
  RoomStateEvent,
  SyncState,
} from "matrix-js-sdk";
import { expect, it, vi } from "vitest";
import * as dm from "../../src/renderer/matrix/directMessages";

const me = "@pilot:lab.test",
  peer = "@lead:lab.test",
  id = `!${"a".repeat(43)}`;
const algorithm = "m.megolm.v1.aes-sha2";
function fixture() {
  const client = createClient({ baseUrl: "https://lab.test", userId: me });
  vi.spyOn(client, "getSyncState").mockReturnValue(SyncState.Syncing);
  const enabled = vi.fn(async () => true);
  vi.spyOn(client, "getCrypto").mockReturnValue({
    isEncryptionEnabledInRoom: enabled,
  } as unknown as ReturnType<typeof client.getCrypto>);
  const create = vi.spyOn(client, "createRoom").mockResolvedValue({ room_id: id });
  return { client, create, enabled };
}

it("creates one local, private room with an immutable intended recipient and initial encryption", async () => {
  const { client, create } = fixture();
  const ids = await Promise.all([dm.startDirect(client, peer), dm.startDirect(client, peer)]);
  expect(ids).toEqual([id, id]);
  expect(await dm.startDirect(client, peer)).toBe(id); // before sync
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith({
    preset: "private_chat",
    visibility: "private",
    invite: [peer],
    is_direct: true,
    creation_content: {
      type: "org.hailfreq.direct",
      "m.federate": false,
      "org.hailfreq.direct": { version: 1, recipient: peer },
    },
    power_level_content_override: { invite: 100 },
    initial_state: expect.arrayContaining([
      { type: "m.room.join_rules", state_key: "", content: { join_rule: "invite" } },
      { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "joined" } },
      { type: "m.room.guest_access", state_key: "", content: { guest_access: "forbidden" } },
      { type: "m.room.encryption", state_key: "", content: { algorithm } },
    ]),
  });
});

it("rejects self, ambiguous and foreign IDs, missing crypto and incomplete initial sync", async () => {
  const { client, create } = fixture();
  for (const account of [
    me,
    "lead",
    "@lead:lab.test ",
    "@lead:elsewhere",
    "@lead:lab.test:4",
    "@LEAD:lab.test",
    "@a\u202e:lab.test",
  ]) {
    await expect(dm.startDirect(client, account)).rejects.toThrow();
  }
  vi.mocked(client.getSyncState).mockReturnValueOnce(null);
  await expect(dm.startDirect(client, peer)).rejects.toThrow();
  vi.mocked(client.getCrypto).mockReturnValue(undefined);
  await expect(dm.startDirect(client, peer)).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});

it("never replays an ambiguous create or exposes the server's error", async () => {
  const { client, create } = fixture();
  create.mockRejectedValueOnce(Error("raw response"));
  await expect(dm.startDirect(client, peer)).rejects.toThrow(/sync/i);
  await expect(dm.startDirect(client, peer)).rejects.toThrow(/sync/i);
  expect(create).toHaveBeenCalledTimes(1);
});

const throttled = () => new MatrixError({ errcode: "M_LIMIT_EXCEEDED", error: "raw response" }, 429);

it("releases a throttled create only for a deliberate retry, still coalescing callers", async () => {
  const { client, create } = fixture();
  create.mockRejectedValueOnce(throttled());
  const attempts = [dm.startDirect(client, peer), dm.startDirect(client, peer)];
  for (const attempt of attempts) await expect(attempt).rejects.not.toThrow(/raw response/);
  expect(create).toHaveBeenCalledTimes(1);
  await expect(dm.startDirect(client, peer)).resolves.toBe(id);
  expect(create).toHaveBeenCalledTimes(2);
});

it.each([408, 500, 504])("keeps a create reservation on an ambiguous HTTP %i", async (status) => {
  const { client, create } = fixture();
  create.mockRejectedValueOnce(new MatrixError({}, status));
  await expect(dm.startDirect(client, peer)).rejects.toThrow();
  await expect(dm.startDirect(client, peer)).rejects.toThrow();
  expect(create).toHaveBeenCalledTimes(1);
});

type Setup = ReturnType<typeof fixture>;
function addRoom(
  { client }: Setup,
  state: "ready" | "waiting" | "request" = "ready",
  { roomId = id, account = peer, version = "12", ts = 10 } = {},
) {
  const stripped = state === "request";
  const creator = stripped ? account : me,
    recipient = stripped ? me : account;
  const room = new Room(roomId, client, me);
  let n = 0;
  function put(type: string, content: object, sender = creator, state_key = "") {
    const event = new MatrixEvent({
      type,
      state_key,
      content,
      room_id: roomId,
      sender,
      ...(!stripped || state_key === me ? { event_id: `$e${++n}`, origin_server_ts: ts } : {}),
    });
    room.currentState.setStateEvents([event]);
    return event;
  }
  const creation = {
    type: "org.hailfreq.direct",
    room_version: version,
    "m.federate": false,
    "org.hailfreq.direct": { version: 1, recipient },
  };
  put("m.room.create", creation);
  put("m.room.join_rules", { join_rule: "invite" });
  put("m.room.encryption", { algorithm });
  put("m.room.member", { membership: "join" }, creator, creator);
  put(
    "m.room.member",
    state === "ready" ? { membership: "join" } : { membership: "invite", is_direct: true },
    state === "ready" ? recipient : creator,
    recipient,
  );
  if (!stripped) {
    put("m.room.guest_access", { guest_access: "forbidden" });
    put("m.room.history_visibility", { history_visibility: "joined" });
    put("m.room.power_levels", { invite: 100, users: version === "12" ? {} : { [creator]: 100 } });
  }
  room.recalculate();
  client.store.storeRoom(room);
  return { put, room, creation };
}

it("lists requests, pending invitations and ready rooms by recency, and reopens without inviting", async () => {
  const setup = fixture(),
    { client, create } = setup;
  const { room } = addRoom(setup, "ready", { version: "11", roomId: "!abc:lab.test" });
  const { room: incoming } = addRoom(setup, "request", { ts: 23, account: "@rook:lab.test" });
  addRoom(setup, "waiting", { ts: 15, roomId: `!${"b".repeat(43)}`, account: "@echo:lab.test" });
  expect(dm.isDirectRoom(client, incoming)).toBe(true);
  expect(dm.conversations(client).map((t) => [t.peer, t.state])).toEqual([
    ["@rook:lab.test", "request"],
    ["@echo:lab.test", "waiting"],
    [peer, "ready"],
  ]);
  for (const t of dm.conversations(client)) expect(await dm.startDirect(client, t.peer)).toEqual(t.id);
  expect(create).not.toHaveBeenCalled();
  expect(dm.isDirectRoom(client, room)).toBe(true);
});

it("never infers DMs from member count, name, is_direct alone or mutable state", () => {
  const setup = fixture();
  for (const state of ["request", "ready"] as const) {
    const { room, put } = addRoom(setup, state);
    put("m.room.create", { room_version: "12", "m.federate": false });
    put("org.hailfreq.direct", { version: 1, recipient: peer });
    expect(dm.isDirectRoom(setup.client, room)).toBe(false);
    expect(dm.conversations(setup.client)).toEqual([]);
  }
});
it.each<[string, object, string?, string?]>([
  ["m.room.member", { membership: "invite" }, me, "@third:lab.test"],
  ["m.room.member", { membership: "join" }, "@third:lab.test", "@third:lab.test"],
  ["m.room.member", { membership: "leave" }, "@third:lab.test", "@third:lab.test"],
  ["m.room.member", { membership: "leave" }, peer, peer],
  ["m.room.member", { membership: "invite" }, me, peer],
  ["m.room.encryption", { algorithm: "none" }],
  ["m.room.encryption", { algorithm }, peer],
  ["m.room.history_visibility", { history_visibility: "shared" }],
  ["m.room.join_rules", { join_rule: "public" }],
  ["m.room.guest_access", { guest_access: "can_join" }],
  ["m.room.power_levels", { invite: 0, users: {} }],
  ["m.room.power_levels", { invite: 100, users: { [peer]: 100 } }],
  ["m.room.power_levels", { invite: 100, users: { [me]: 100 } }],
  ["m.room.power_levels", { invite: 100, users: {}, events: { "m.room.power_levels": 0 } }],
  ["org.hailfreq.net.priority", { value: 1 }],
  ["m.space.parent", { via: ["lab.test"] }, me, "!net:lab.test"],
  ["m.room.tombstone", {}],
])(
  "refuses an unsafe room without creating a replacement: %s %j",
  async (type, content, sender = me, key = "") => {
    const setup = fixture(),
      { put } = addRoom(setup);
    put(type, content, sender, key);
    expect(dm.conversations(setup.client)[0].state).toBe("unsafe");
    await expect(dm.startDirect(setup.client, peer)).rejects.toThrow();
    expect(setup.create).not.toHaveBeenCalled();
  },
);

it("rejects alternate creators, federated rooms, unknown versions and inconsistent membership counts", () => {
  const setup = fixture(),
    { put, creation, room } = addRoom(setup);
  for (const diff of [
    { additional_creators: [peer] },
    { "m.federate": true },
    { room_version: "13" },
    { "org.hailfreq.direct": { recipient: peer, version: 2 } },
  ]) {
    put("m.room.create", { ...creation, ...diff });
    expect(dm.conversations(setup.client)[0].state).toBe("unsafe");
  }
  put("m.room.create", creation);
  room.currentState.setJoinedMemberCount(3);
  expect(dm.conversations(setup.client)[0].state).toBe("unsafe");
});

it("requires explicit v11 creator power", () => {
  const setup = fixture(),
    { put } = addRoom(setup, "ready", { version: "11", roomId: "!abc:lab.test" });
  put("m.room.power_levels", { invite: 100, users: { [me]: 0 } });
  expect(dm.conversations(setup.client)[0].state).toBe("unsafe");
});

function snapshot(room: Room) {
  return [...room.currentState.events.values()].flatMap((type) =>
    [...type.values()].map((e) => e.event),
  ) as Awaited<ReturnType<Setup["client"]["roomState"]>>;
}

it("accepts a stripped direct invitation only after review; a decline never joins", async () => {
  const setup = fixture(),
    { client } = setup;
  const { room, put } = addRoom(setup, "request");
  const join = vi.spyOn(client, "joinRoom").mockResolvedValue(room);
  const leave = vi.spyOn(client, "leave").mockResolvedValue({});
  const full = snapshot(addRoom(fixture()).room).map((e) => ({
    ...e,
    sender: e.sender === me ? peer : me,
    content:
      e.type === "m.room.create"
        ? { ...e.content, "org.hailfreq.direct": { version: 1, recipient: me } }
        : e.content,
    state_key: e.state_key === me ? peer : e.state_key === peer ? me : e.state_key,
  }));
  vi.spyOn(client, "roomState").mockResolvedValue(full);
  await dm.answerDirect(client, id, false);
  expect(leave).toHaveBeenCalledWith(id);
  expect(join).not.toHaveBeenCalled();
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow();
  put("m.room.member", { membership: "invite", is_direct: true }, peer, me);
  await dm.answerDirect(client, id, true);
  expect(join).toHaveBeenCalledWith(id);
  expect(client.roomState).toHaveBeenCalledWith(id);
  put("m.room.member", { membership: "invite", is_direct: true }, "@other:lab.test", me);
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow();
  put("m.room.member", { membership: "invite" }, peer, me);
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow();
  put("m.room.member", { membership: "invite", is_direct: true }, peer, me);
  put("m.room.encryption", {});
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow();
  expect(join).toHaveBeenCalledTimes(1);
});

it("refuses non-invites and fails closed on an unsafe audience discovered after joining", async () => {
  const setup = fixture(),
    { client } = setup;
  const join = vi.spyOn(client, "joinRoom");
  const leave = vi.spyOn(client, "leave").mockResolvedValue({});
  addRoom(setup);
  await expect(dm.answerDirect(client, id, false)).rejects.toThrow();
  expect(leave).not.toHaveBeenCalled();
  const { room } = addRoom(setup, "request");
  join.mockResolvedValue(room);
  vi.spyOn(client, "roomState").mockResolvedValue([]);
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow();
  expect(join).toHaveBeenCalledTimes(1);
});

it.each([true, false])("allows retry after a rejected response (accept=%s)", async (accept) => {
  const setup = fixture(),
    { client } = setup;
  addRoom(setup, "request");
  const rejected = new MatrixError(
    { errcode: "M_LIMIT_EXCEEDED", error: "raw response" },
    429,
    `https://lab.test/_matrix/client/v3/join/${encodeURIComponent(id)}`,
  );
  const join = vi.spyOn(client, "joinRoom").mockRejectedValueOnce(rejected);
  const leave = vi.spyOn(client, "leave").mockResolvedValue({});
  if (!accept) leave.mockRejectedValueOnce(new MatrixError({ errcode: "M_FORBIDDEN" }, 403));
  await expect(dm.answerDirect(client, id, accept)).rejects.not.toThrow(/raw response/);
  await expect(dm.answerDirect(client, id, false)).resolves.toBeUndefined();
  expect(join).toHaveBeenCalledTimes(accept ? 1 : 0);
  expect(leave).toHaveBeenCalledTimes(accept ? 1 : 2);
});

it.each([
  new MatrixError(
    { errcode: "M_LIMIT_EXCEEDED" },
    429,
    "https://lab.test/_matrix/client/v3/keys/query",
  ),
  new HTTPError("unknown endpoint", 429),
])("does not treat a possible post-join key query failure as rejection (%#)", async (error) => {
  const setup = fixture(),
    { client } = setup;
  addRoom(setup, "request");
  vi.spyOn(client, "joinRoom").mockRejectedValue(error);
  const leave = vi.spyOn(client, "leave").mockResolvedValue({});
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow(/sync/i);
  await expect(dm.answerDirect(client, id, false)).rejects.toThrow(/unavailable/);
  expect(leave).not.toHaveBeenCalled();
});

it.each(["lost response", "state check", "cleanup"])(
  "keeps the invitation reserved after a join with a failed %s",
  async (failure) => {
    const setup = fixture(),
      { client } = setup;
    const { room } = addRoom(setup, "request");
    const join = vi.spyOn(client, "joinRoom").mockResolvedValue(room);
    const check = vi.spyOn(client, "roomState").mockResolvedValue([]);
    const leave = vi.spyOn(client, "leave").mockRejectedValue(throttled());
    if (failure === "lost response") join.mockRejectedValueOnce(Error("lost"));
    if (failure === "state check") check.mockRejectedValueOnce(throttled());
    await expect(dm.answerDirect(client, id, true)).rejects.toThrow(/sync/i);
    await expect(dm.answerDirect(client, id, false)).rejects.toThrow(/unavailable/);
    expect(leave).toHaveBeenCalledTimes(failure === "cleanup" ? 1 : 0);
  },
);

function sendFixture(state: "ready" | "request" | "waiting" = "ready") {
  const setup = fixture(),
    { client } = setup;
  const local = addRoom(setup, state);
  const fresh = vi.spyOn(client, "roomState").mockResolvedValue(snapshot(local.room));
  const send = vi.spyOn(client, "sendTextMessage").mockResolvedValue({ event_id: "$sent" });
  return { ...setup, ...local, fresh, send };
}

it("only sends text through the SDK after crypto and server audience checks", async () => {
  const { client, send, enabled, fresh, room } = sendFixture();
  await dm.sendDirect(client, id, "  hello  ");
  expect(enabled).toHaveBeenCalledWith(id);
  expect(fresh).toHaveBeenCalledWith(id);
  expect(send).toHaveBeenCalledWith(id, "hello");
  send.mockClear();
  enabled.mockResolvedValueOnce(false);
  await expect(dm.sendDirect(client, id, "hi")).rejects.toThrow();
  vi.spyOn(room, "hasEncryptionStateEvent").mockReturnValue(false);
  await expect(dm.sendDirect(client, id, "hi")).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it("checks both server and local after waits and never falls back to plaintext or retries", async () => {
  const { client, send, fresh, room, put } = sendFixture();
  for (const text of ["   ", "x".repeat(4001)])
    await expect(dm.sendDirect(client, id, text)).rejects.toThrow();
  fresh.mockRejectedValueOnce(Error("raw response"));
  await expect(dm.sendDirect(client, id, "hey")).rejects.not.toThrow(/raw response/);
  const other = addRoom(fixture());
  other.put("m.room.member", { membership: "invite" }, me, "@third:lab.test");
  fresh.mockResolvedValueOnce(snapshot(other.room));
  await expect(dm.sendDirect(client, id, "hey")).rejects.toThrow();
  fresh.mockImplementationOnce(async () => {
    const before = snapshot(room);
    put("m.room.member", { membership: "leave" }, peer, peer);
    return before;
  });
  await expect(dm.sendDirect(client, id, "hey")).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  put("m.room.member", { membership: "join" }, peer, peer);
  send.mockRejectedValueOnce(Error("raw response"));
  await expect(dm.sendDirect(client, id, "hi")).rejects.not.toThrow(/raw response/);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["request", "waiting"] as const)("no send access during %s", async (state) => {
  const { client, send } = sendFixture(state);
  await expect(dm.sendDirect(client, id, "hi")).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

function message(
  n: number,
  sender = peer,
  options: { plain?: boolean; body?: unknown; ts?: number } = {},
) {
  const e = new MatrixEvent({
    event_id: `$m${n}`,
    origin_server_ts: options.ts ?? n,
    type: "m.room.message",
    room_id: id,
    sender,
    content: { msgtype: "m.text", body: options.body ?? `text ${n}` },
  });
  if (!options.plain) e.makeEncrypted("m.room.encrypted", { algorithm }, "", "");
  return e;
}

it("shows only decrypted, non-redacted confirmed text from the exact pair, in chronological order", async () => {
  const { client, room, put } = sendFixture();
  const redacted = message(14);
  vi.spyOn(redacted, "isRedacted").mockReturnValue(true);
  const pending = message(15);
  vi.spyOn(pending, "isSending").mockReturnValue(true);
  const unreadable = new MatrixEvent({
    type: "m.room.encrypted",
    event_id: "$m16",
    sender: peer,
    room_id: id,
    origin_server_ts: 16,
    content: { algorithm, body: "not decrypted", msgtype: "m.text" },
  });
  const edit = message(31);
  vi.spyOn(edit, "getContent").mockReturnValue({ msgtype: "m.text", body: "untrusted replacement" });
  await room.addLiveEvents(
    [
      edit,
      message(11, me),
      message(12, peer, { plain: true }),
      message(13, "@other:lab.test"),
      redacted,
      pending,
      unreadable,
      message(17, peer, { body: 17 }),
    ],
    { addToState: false },
  );
  expect(dm.directHistory(client, id)).toEqual([
    { sender: me, id: "$m11", body: "text 11", ts: 11 },
    { sender: peer, id: "$m31", body: "text 31", ts: 31 },
  ]);
  put("m.room.join_rules", { join_rule: "public" });
  expect(dm.directHistory(client, id)).toEqual([]);
});

it("counts unread encrypted texts, marks only the last displayed one with a private receipt", async () => {
  const { client, room } = sendFixture();
  const last = message(14);
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  await room.addLiveEvents([message(11, me), message(12), last, message(15, peer, { plain: true })], {
    addToState: false,
  });
  expect(dm.conversations(client)[0]).toMatchObject({ unread: 2, updated: 14 });
  await dm.markDirectRead(client, id);
  expect(receipt).toHaveBeenCalledWith(last, "m.read.private", true);
  room.addReceipt(
    new MatrixEvent({
      type: "m.receipt",
      room_id: id,
      content: { $m14: { "m.read.private": { [me]: { ts: 25 } } } },
    }),
  );
  expect(dm.conversations(client)[0].unread).toBe(0);
});

function syncedReceipt(room: Room, n: number, type = ReceiptType.ReadPrivate) {
  room.addReceipt(
    new MatrixEvent({
      type: "m.receipt",
      content: { [`$m${n}`]: { [type]: { [me]: { ts: 200 } } } },
    }),
  );
}

it("does not let a synthetic receipt or own reply erase unread encrypted history", async () => {
  const { client, room } = sendFixture();
  const own = message(12, me);
  await room.addLiveEvents([message(10), message(11), own], { addToState: false });
  syncedReceipt(room, 10, ReceiptType.Read);
  room.addLocalEchoReceipt(me, own, ReceiptType.ReadPrivate, true);
  expect(room.hasUserReadEvent(me, "$m11")).toBe(true);
  expect(dm.conversations(client)[0].unread).toBe(1);
  syncedReceipt(room, 12);
  expect(dm.conversations(client)[0].unread).toBe(0);
});

it("never advances past an unloaded boundary, even with zero SDK notifications", async () => {
  const { client, room } = sendFixture();
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  room.oldState.paginationToken = "older";
  await room.addLiveEvents(Array.from({ length: 10 }, (_, i) => message(i + 11)), {
    addToState: false,
  });
  syncedReceipt(room, 3);
  expect(room.getUnreadNotificationCount()).toBe(0);
  const displayed = dm.directHistory(client, id);
  await dm.markDirectRead(client, id);
  expect(receipt).not.toHaveBeenCalled();
  expect(dm.conversations(client)[0]).toMatchObject({ unread: 10, olderUnread: true });
  room.addEventsToTimeline(
    Array.from({ length: 10 }, (_, i) => message(10 - i)),
    true,
    false,
    room.getLiveTimeline(),
  );
  expect(dm.conversations(client)[0]).toMatchObject({ unread: 17, olderUnread: false });
  await dm.markDirectRead(client, id, displayed);
  expect(receipt).not.toHaveBeenCalled(); // Backfill completed, but the old view didn't show it.
  await dm.markDirectRead(client, id, dm.directHistory(client, id));
  expect(receipt).toHaveBeenCalledTimes(1);
  expect(receipt).toHaveBeenCalledWith(room.findEventById("$m20"), "m.read.private", true);
});

it("protects a not-yet-decrypted peer event before the latest displayed text", async () => {
  const { client, room } = sendFixture();
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  const encrypted = new MatrixEvent(message(11).event);
  await room.addLiveEvents([encrypted, message(12)], { addToState: false });
  expect(dm.directHistory(client, id)).toHaveLength(1);
  await dm.markDirectRead(client, id);
  expect(receipt).not.toHaveBeenCalled();
  expect(dm.conversations(client)[0]).toMatchObject({ unread: 1, pendingDecryption: true });
  syncedReceipt(room, 11);
  expect(dm.conversations(client)[0].pendingDecryption).toBe(false);
  await dm.markDirectRead(client, id);
  expect(receipt).toHaveBeenCalledTimes(1);
});

it("backfills a cold ten-event tail to the synced receipt, including when only our replies loaded", async () => {
  const { client, room } = sendFixture();
  room.oldState.paginationToken = "60";
  await room.addLiveEvents(Array.from({ length: 10 }, (_, i) => message(61 + i, me)), {
    addToState: false,
  });
  syncedReceipt(room, 16);
  const scroll = vi.spyOn(client, "scrollback").mockImplementation(async (target, limit = 30) => {
    const start = Number(target.oldState.paginationToken);
    target.addEventsToTimeline(
      Array.from({ length: limit }, (_, i) => message(start - i)),
      true,
      false,
      target.getLiveTimeline(),
    );
    target.oldState.paginationToken = String(start - limit);
    return target;
  });
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  expect(dm.conversations(client)[0].unread).toBe(0);
  const off = dm.subscribeDirect(client, vi.fn());
  const off2 = dm.subscribeDirect(client, vi.fn());
  await Promise.resolve();
  expect(scroll).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(dm.conversations(client)[0].olderUnread).toBe(false));
  expect(scroll).toHaveBeenCalledTimes(2);
  expect(dm.conversations(client)[0].unread).toBe(44);
  expect(receipt).not.toHaveBeenCalled();
  off();
  off2();
});

it("keeps a large first unread backlog pending beyond the auto-page budget until manual load", async () => {
  const { client, room } = sendFixture();
  room.oldState.paginationToken = "start";
  await room.addLiveEvents([message(150)], { addToState: false });
  let n = 150;
  const scroll = vi.spyOn(client, "scrollback").mockImplementation(async () => {
    room.addEventsToTimeline([message(--n)], true, false, room.getLiveTimeline());
    room.oldState.paginationToken = String(n);
    return room;
  });
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  const off = dm.subscribeDirect(client, vi.fn());
  await Promise.resolve();
  expect(scroll).toHaveBeenCalledWith(room, 30);
  await vi.waitFor(() => expect(scroll).toHaveBeenCalledTimes(4));
  client.emit(ClientEvent.Room, room);
  await Promise.resolve();
  expect(scroll).toHaveBeenCalledTimes(4);
  expect(dm.conversations(client)[0]).toMatchObject({ olderUnread: true, unread: 5 });
  expect(await dm.markDirectRead(client, id)).toBe(false);
  expect(receipt).not.toHaveBeenCalled();
  scroll.mockImplementationOnce(async () => {
    room.oldState.paginationToken = null;
    return room;
  });
  await client.scrollback(room, 30);
  expect(dm.conversations(client)[0].olderUnread).toBe(false);
  expect(await dm.markDirectRead(client, id, dm.directHistory(client, id))).toBe(true);
  off();
});

it.each(["error", "stalled"])("does not spin or acknowledge after %s pagination", async (reason) => {
  const { client, room } = sendFixture();
  room.oldState.paginationToken = "older";
  await room.addLiveEvents([message(11)], { addToState: false });
  const scroll = vi.spyOn(client, "scrollback").mockResolvedValue(room);
  if (reason === "error") scroll.mockRejectedValueOnce(throttled());
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  const refresh = vi.fn();
  const off = dm.subscribeDirect(client, refresh);
  await Promise.resolve();
  expect(scroll).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(refresh.mock.calls.length).toBeGreaterThan(1));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(await dm.markDirectRead(client, id)).toBe(false);
  expect(receipt).not.toHaveBeenCalled();
  off();
});

it("waits for sync and refreshes after an empty final SDK scrollback page", async () => {
  const { client, room } = sendFixture();
  room.oldState.paginationToken = "older";
  vi.mocked(client.getSyncState).mockReturnValue(null);
  const request = vi.spyOn(client, "createMessagesRequest").mockResolvedValue({ chunk: [] });
  const refresh = vi.fn(() => dm.conversations(client)[0].olderUnread);
  const off = dm.subscribeDirect(client, refresh);
  await Promise.resolve();
  expect(refresh).toHaveLastReturnedWith(true);
  expect(request).not.toHaveBeenCalled();
  vi.mocked(client.getSyncState).mockReturnValue(SyncState.Prepared);
  client.emit(ClientEvent.Sync, SyncState.Prepared, null);
  await vi.waitFor(() => expect(refresh).toHaveLastReturnedWith(false));
  expect(request).toHaveBeenCalledTimes(1);
  off();
});

it("stops automatic history loading if blocked while fetching a page", async () => {
  const { client, room } = sendFixture();
  writable(client);
  room.oldState.paginationToken = "older";
  const scroll = vi.spyOn(client, "scrollback").mockImplementation(async () => {
    await dm.setDirectPreference(client, peer, "blocked", true);
    room.oldState.paginationToken = "more";
    return room;
  });
  const refresh = vi.fn();
  const off = dm.subscribeDirect(client, refresh);
  await Promise.resolve();
  expect(scroll).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(refresh.mock.calls.length).toBeGreaterThan(1));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(dm.conversations(client)[0]).toMatchObject({ olderUnread: false, blocked: true });
  off();
});

function writable(client: Setup["client"]) {
  return vi.spyOn(client, "setAccountData").mockImplementation(async (type, content) => {
    client.store.storeAccountDataEvents([new MatrixEvent({ type, content })]);
    return {};
  });
}

it("serializes account-specific mute and block changes, suppresses activity and lets users undo each", async () => {
  const { client, room, send } = sendFixture(),
    other = "@other:lab.test";
  const save = writable(client);
  const receipt = vi.spyOn(client, "sendReadReceipt").mockResolvedValue({});
  await room.addLiveEvents([message(21)], { addToState: false });
  await Promise.all([
    dm.setDirectPreference(client, peer, "muted", true),
    dm.setDirectPreference(client, peer, "blocked", true),
    dm.setDirectPreference(client, other, "muted", true),
  ]);
  expect(dm.conversations(client)[0]).toMatchObject({ muted: true, blocked: true, unread: 0 });
  expect(dm.directHistory(client, id)).toEqual([]);
  await dm.markDirectRead(client, id);
  await expect(dm.sendDirect(client, id, "hello")).rejects.toThrow();
  await expect(dm.startDirect(client, peer)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  expect(receipt).not.toHaveBeenCalled();
  expect(dm.directPreference(fixture().client, peer)).toEqual({ muted: false, blocked: false });
  await dm.setDirectPreference(client, peer, "blocked", false);
  expect(dm.conversations(client)[0]).toMatchObject({ muted: true, blocked: false, unread: 1 });
  expect(dm.directHistory(client, id)).toHaveLength(1);
  await dm.setDirectPreference(client, peer, "muted", false);
  expect(dm.directPreference(client, peer)).toEqual({ muted: false, blocked: false });
  expect(dm.directPreference(client, other)).toEqual({ muted: true, blocked: false });
  expect(save).toHaveBeenCalledTimes(5);
});

it("blocks requests and sanitizes errors without pretending a failed unblock worked", async () => {
  const { client } = sendFixture("request");
  const save = writable(client);
  const join = vi.spyOn(client, "joinRoom");
  await dm.setDirectPreference(client, peer, "blocked", true);
  save.mockRejectedValueOnce(Error("raw response"));
  await expect(dm.setDirectPreference(client, peer, "blocked", false)).rejects.not.toThrow(
    /raw response/,
  );
  await expect(dm.answerDirect(client, id, true)).rejects.toThrow();
  expect(join).not.toHaveBeenCalled();
  expect(dm.directPreference(client, peer).blocked).toBe(true);
});

it("catches up encrypted history, refreshes on decryption, receipts, preferences and membership; removes listeners", async () => {
  const { client, room } = sendFixture();
  const encrypted = new MatrixEvent({
    type: "m.room.encrypted",
    event_id: "$older",
    sender: peer,
    room_id: id,
    origin_server_ts: 16,
    content: { algorithm },
  });
  await room.addLiveEvents([encrypted], { addToState: false });
  const decrypt = vi.spyOn(client, "decryptEventIfNeeded").mockResolvedValue();
  const refresh = vi.fn();
  const off = dm.subscribeDirect(client, refresh);
  await Promise.resolve();
  expect(decrypt).toHaveBeenCalledWith(encrypted);
  for (const emit of [
    () => client.emit(MatrixEventEvent.Decrypted, encrypted),
    () => client.emit(RoomEvent.Receipt, new MatrixEvent({ type: "m.receipt" }), room),
    () => client.emit(ClientEvent.Event, encrypted),
    () => client.emit(RoomStateEvent.Events, encrypted, room.currentState, null),
    () => client.emit(RoomEvent.MyMembership, room, "join"),
    () => client.emit(ClientEvent.Room, room),
    () =>
      client.emit(
        ClientEvent.AccountData,
        new MatrixEvent({ type: "org.hailfreq.direct.preferences.v1" }),
      ),
  ]) {
    refresh.mockClear();
    emit();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalled();
  }
  off();
  refresh.mockClear();
  client.emit(ClientEvent.Room, room);
  client.emit(MatrixEventEvent.Decrypted, encrypted);
  await Promise.resolve();
  expect(refresh).not.toHaveBeenCalled();
});

it("does not return an unrelated existing room from a successful-looking create response", async () => {
  const setup = fixture();
  addRoom(setup, "ready", { account: "@other:lab.test" });
  await expect(dm.startDirect(setup.client, peer)).rejects.toThrow();
});

it("recognizes a delayed successful sync after a lost create response", async () => {
  const setup = fixture();
  setup.create.mockRejectedValueOnce(Error("response lost"));
  await expect(dm.startDirect(setup.client, peer)).rejects.toThrow();
  addRoom(setup, "waiting");
  expect(await dm.startDirect(setup.client, peer)).toBe(id);
  expect(setup.create).toHaveBeenCalledTimes(1);
});

it("stops an in-flight send if the account is blocked during the state check", async () => {
  const { client, room, send, fresh } = sendFixture();
  writable(client);
  fresh.mockImplementationOnce(async () => {
    await dm.setDirectPreference(client, peer, "blocked", true);
    return snapshot(room);
  });
  await expect(dm.sendDirect(client, id, "hello")).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
