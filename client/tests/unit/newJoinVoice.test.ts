import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MatrixEvent, RoomEvent, SyncState, type MatrixClient } from "matrix-js-sdk";
import { prepareVoice } from "../../src/renderer/matrix/loungeSetup";

import { watchNewJoinVoice } from "../../src/renderer/voice/newJoinVoice";
import type { LayoutState } from "../../src/renderer/matrix/layoutTypes";

const actor = "@owner:lab", peer = "@peer:lab", net = "!net", call = "!call";
const megolm = { algorithm: "m.megolm.v1.aes-sha2" };

it("checks cancellation after the last crypto await, before publishing", async () => {
  let active = true;
  const sendEvent = vi.fn(async () => {});
  const client = {
    getRoom: () => ({ getMyMembership: () => "join", currentState: {
      getStateEvents: () => ({ getContent: () => megolm }),
    } }),
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => { active = false; return true; } }),
    sendEvent,
  } as unknown as MatrixClient;
  await expect(prepareVoice(client, call, 0, () => active)).rejects.toThrow();
  expect(sendEvent.mock.calls.length).toBe(0);
});

const registration = vi.hoisted(() => vi.fn());
vi.mock("../../src/renderer/matrix/registration", () => ({ registration }));
beforeEach(() => { vi.useFakeTimers(); registration.mockReset(); });
afterEach(() => vi.useRealTimers());
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
const settle = () => vi.advanceTimersByTimeAsync(1200);

function fixture() {
  const layout: LayoutState = { actor, owner: true, revision: 4, channelAccess: { published: [], archived: [] },
    categories: [{ id: net, name: net, rules: {}, channels: [
      { id: call, name: call, kind: "voice", synced: false, rules: {} },
    ] }],
  };
  const live = structuredClone(layout);
  const roles = { actor, owner: true, initialized: true, enrolled: true, ownership: { owner: actor }, revision: 4,
    members: [actor, peer].map(account => ({ account, owner: account === actor })),
  };
  const rights = { view: true, connect: true, listen: true, speak: true };
  const acl = new Map([[net, { ...rights }], [call, { ...rights }]]);
  registration.mockImplementation(async (_, body) => {
    if (body.action === "roleState") return roles;
    if (body.action === "layoutState") return live;
    if (body.action === "layoutInspect") return { rights: acl.get(body.roomId) };
    throw Error();
  });
  function room(roomId: string) {
    const state = new Map<string, object>([
      ["m.room.create", roomId === net ? { type: "m.space" } : {}],
      ["m.room.join_rules", { join_rule: "invite" }], ["m.room.encryption", megolm],
      ["m.room.history_visibility", { history_visibility: "joined" }], ["m.space.child", { via: ["lab"] }],
      roomId === net ? ["org.hailfreq.net.priority", { value: 1 }] : ["org.hailfreq.channel.type", { value: "voice-room" }],
    ]);
    const members = new Map([actor, peer].map(userId => [userId, {
      userId, membership: "join", powerLevel: userId === actor ? 100 : 0, events: {} as { member?: MatrixEvent },
    }]));
    const timeline: MatrixEvent[] = [];
    return { roomId, name: roomId, state, members, timeline,
      getLiveTimeline: () => ({ getEvents: () => timeline }), getMyMembership: () => "join",
      getMember: (id: string) => members.get(id), getJoinedMemberCount: () => members.size,
      getJoinedMembers: () => [...members.values()],
      currentState: { maySendEvent: () => true, getStateEvents(type: string, key: string) {
        if (type === "m.room.member") return members.get(key)?.events.member;
        if (state.has(type)) return { getContent: () => state.get(type) };
      } },
    };
  }
  const parent = room(net), child = room(call);
  const sent: string[] = [];
  const flags = { idle: true, sync: SyncState.Syncing, catchingUp: false, device: "lab" };
  const crypto = { isEncryptionEnabledInRoom: async () => true };
  const client = Object.assign(new EventEmitter(), {
    getSafeUserId: () => actor, getUserId: () => actor, getDomain: () => "lab", getDeviceId: () => flags.device,
    getHomeserverUrl: () => "https://lab", isLoggedIn: () => true, getCrypto: () => crypto,
    getSyncState: () => flags.sync, getSyncStateData: () => ({ catchingUp: flags.catchingUp, oldSyncToken: "old" }),
    getRoom: (id: string) => id === net ? parent : id === call ? child : null,
    sendEvent: async (id: string, type: string) => { sent.push(`${id}/${type}`); },
  });
  const manual = vi.fn();
  const stop = watchNewJoinVoice(client as unknown as MatrixClient, {
    layout: () => layout, disconnected: () => flags.idle, manual,
  });
  function join(target = child, overrides = {}, liveEvent = true) {
    const event = new MatrixEvent({ type: "m.room.member", state_key: peer, sender: peer, event_id: "$join" + target.roomId,
      room_id: target.roomId, content: { membership: "join" }, origin_server_ts: Date.now(),
      unsigned: { prev_content: { membership: "invite" }, age: 0 }, ...overrides,
    });
    const member = target.members.get(event.getStateKey()!);
    if (member) member.events.member = event;
    target.timeline.push(event);
    client.emit(RoomEvent.Timeline, event, target, false, false, { liveEvent });
    return event;
  }
  return { join, stop, client, parent, child, live, layout, roles, acl, sent, flags, manual, crypto };
}

it.each([net, call])("prepares only the newly joined managed call %s, not its siblings", async id => {
  const f = fixture();
  f.join(id === net ? f.parent : f.child);
  expect(f.sent).toEqual([]);
  await settle();
  expect(f.sent).toEqual([`${id}/org.hailfreq.net.sframe-key`]);
  expect(registration.mock.calls.map(([, b]) => b.action)).toContain("roleState");
  expect(registration.mock.calls.map(([, b]) => b.action)).toContain("layoutState");
  expect(registration.mock.calls.filter(([, b]) => b.action === "layoutInspect" && b.subject === peer)
    .map(([, b]) => b.roomId)).toEqual(id === net ? [net] : [net, call]);
  expect(f.manual).not.toHaveBeenCalled();
  f.stop();
});
it("handles a live join during sidebar cooldown using matching fresh role and layout snapshots", async () => {
  const f = fixture();
  f.roles.revision = f.live.revision = f.layout.revision + 1;
  f.join();
  await settle();
  expect(f.sent).toHaveLength(1);
  f.stop();
});
it("recognizes an older role-sidebar owner by the matching ownership record AND enrolled roster", async () => {
  const f = fixture();
  Reflect.deleteProperty(f.roles, "enrolled");
  f.join();
  await settle();
  expect(f.sent).toHaveLength(1);
  f.stop();
});
it("does not act on launch, sync history, profile changes, invitations, adoption or unrelated events", async () => {
  const f = fixture();
  await settle();
  f.flags.sync = SyncState.Prepared;
  f.join(f.child, { event_id: "$first" });
  f.flags.sync = SyncState.Syncing;
  f.flags.catchingUp = true;
  f.join(f.child, { event_id: "$catchup" });
  f.flags.catchingUp = false;
  f.join(f.child, { event_id: "$old", origin_server_ts: Date.now() - 60000 });
  f.join(f.child, { event_id: "$backfill" }, false);
  f.join(f.child, { event_id: "$profile", unsigned: { prev_content: { membership: "join" } } });
  f.join(f.child, { event_id: "$unknown", unsigned: {} });
  f.join(f.child, { event_id: "$other", sender: actor });
  f.join(f.child, { event_id: "$invite", content: { membership: "invite" } });
  f.join(f.child, { event_id: "$self", state_key: actor, sender: actor });
  f.join(f.child, { event_id: "$external", sender: "@peer:elsewhere", state_key: "@peer:elsewhere" });
  f.join(f.child, { event_id: undefined });
  f.layout.categories = [];
  f.join();
  f.layout.categories = f.live.categories;
  await settle();
  expect(registration).not.toHaveBeenCalled();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("debounces and consumes each live event once, even on duplicate delivery after a send", async () => {
  const f = fixture();
  f.join(); f.join();
  await vi.advanceTimersByTimeAsync(250);
  expect(registration).not.toHaveBeenCalled();
  await settle();
  f.join();
  await settle();
  expect(f.sent).toHaveLength(1);
  f.stop();
});
type Fixture = ReturnType<typeof fixture>;
const unsafe: [string, (f: Fixture) => void][] = [
  ["owner identity absent", f => { f.roles.ownership.owner = ""; }],
  ["owner missing from roster", f => { f.roles.members.shift(); }],
  ["owner explicitly not enrolled", f => { f.roles.enrolled = false; }],
  ["wrong role actor", f => { f.roles.actor = peer; }],
  ["non-owner", f => { f.live.owner = false; }],
  ["revision changed", f => { f.live.revision++; }],
  ["paired stale reads", f => { f.roles.revision = --f.live.revision; }],
  ["current layout ahead of role snapshot", f => { f.layout.revision++; }],
  ["fresh reads but renamed target", f => { f.roles.revision = ++f.live.revision; f.live.categories[0].name = "Different"; }],
  ["inactive", f => { f.roles.members.pop(); }],
  ["archived", f => { f.live.channelAccess!.archived.push(call); }],
  ["unknown archives", f => { f.live.channelAccess = undefined; }],
  ["parent View", f => { f.acl.get(net)!.view = false; }],
  ["child Connect", f => { f.acl.get(call)!.connect = false; }],
  ["child Listen", f => { f.acl.get(call)!.listen = false; }],
  ["recipient left parent", f => { f.parent.members.get(peer)!.membership = "leave"; }],
  ["recipient left child", f => { f.child.members.get(peer)!.membership = "leave"; }],
  ["sender power", f => { f.child.members.get(actor)!.powerLevel = 49; }],
  ["sender cannot send", f => { f.child.currentState.maySendEvent = () => false; }],
  ["owner left", f => { f.parent.members.delete(actor); }],
  ["unlinked", f => { f.parent.state.delete("m.space.child"); }],
  ["unrelated parent", f => { f.parent.state.delete("org.hailfreq.net.priority"); }],
  ["ship", f => { f.parent.state.set("org.hailfreq.ship.type", {}); }],
  ["station", f => { f.child.state.set("org.hailfreq.roster", {}); }],
  ["legacy alias", f => { f.child.state.set("org.hailfreq.channel.type", { value: "voice" }); }],
  ["public", f => { f.child.state.set("m.room.join_rules", { join_rule: "public" }); }],
  ["shared history", f => { f.child.state.set("m.room.history_visibility", { history_visibility: "shared" }); }],
  ["unencrypted", f => { f.child.state.delete("m.room.encryption"); }],
  ["unavailable crypto", f => { f.crypto.isEncryptionEnabledInRoom = async () => false; }],
  ["device changed", f => { f.flags.device = "new"; }],
  ["recipient event replaced", f => { f.child.members.get(peer)!.events.member = undefined; }],
  ["incomplete audience", f => { f.child.getJoinedMemberCount = () => 7; }],
  ["another recipient is not approved", f => {
    f.child.members.set("@other:lab", { ...f.child.members.get(peer)!, userId: "@other:lab" });
  }],
];
it.each(unsafe)("does not publish with %s", async (_, change) => {
  const f = fixture();
  f.join(); change(f);
  await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("covers multiple approved joiners with one fresh setup and verifies the entire receiving audience", async () => {
  const f = fixture(), other = "@other:lab";
  f.join();
  for (const room of [f.parent, f.child]) room.members.set(other, { ...room.members.get(peer)!, events: {}, userId: other });
  f.roles.members.push({ account: other, owner: false });
  f.join(f.child, { event_id: "$join2", sender: other, state_key: other });
  await settle();
  expect(f.sent).toHaveLength(1);
  expect(registration.mock.calls.filter(([, b]) => b.action === "layoutInspect").map(([, b]) => b.subject).sort())
    .toEqual([other, other, peer, peer]);
  f.stop();
});
it("does not defer a busy join until Station or Lounge disconnects; gives a private manual path once", async () => {
  const f = fixture();
  f.flags.idle = false;
  f.join(); f.flags.idle = true; f.join();
  await settle();
  expect(f.sent).toEqual([]);
  expect(f.manual).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Finish voice setup"));
  f.stop();
});

it("stops automatic setup on a server-only policy change during device readiness", async () => {
  const f = fixture();
  const ready = deferred<boolean>();
  const probe = vi.fn(() => ready.promise);
  f.crypto.isEncryptionEnabledInRoom = probe;
  f.join(); await settle();
  expect(probe).toHaveBeenCalledOnce();
  f.acl.get(call)!.listen = false;
  f.live.revision++;
  ready.resolve(true); await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("does not turn a later Matrix permission change into setup", async () => {
  const f = fixture();
  f.parent.members.get(actor)!.powerLevel = 0;
  f.join();
  f.parent.members.get(actor)!.powerLevel = 100;
  await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("does not replace setup published by another manager after the join or a pending encrypted echo", async () => {
  const f = fixture();
  f.join();
  f.child.timeline.push(new MatrixEvent({ sender: actor, type: "m.room.encrypted", room_id: call }));
  await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("never replays an ambiguous send or includes an upstream error in fallback copy", async () => {
  const f = fixture();
  let writes = 0;
  f.client.sendEvent = async () => { writes++; throw Error("private error detail"); };
  f.join(); await settle(); f.join(); await settle();
  expect(writes).toBe(1);
  expect(f.manual).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Finish voice setup"));
  expect(f.manual.mock.calls[0][0]).not.toContain("private error detail");
  f.stop();
});

it.each(["teardown", "Station", "audience", "unlink", "authority"])("rechecks after crypto: %s", async change => {
  const f = fixture();
  const ready = deferred<boolean>();
  f.crypto.isEncryptionEnabledInRoom = () => ready.promise;
  f.join(); await settle();
  if (change === "teardown") f.stop();
  if (change === "Station") f.flags.idle = false;
  if (change === "audience") f.child.members.delete(peer);
  if (change === "unlink") f.parent.state.delete("m.space.child");
  if (change === "authority") f.child.members.get(actor)!.powerLevel = 0;
  ready.resolve(true); await settle();
  expect(f.sent).toEqual([]);
  if (change === "teardown") expect(f.manual).not.toHaveBeenCalled();
  f.stop();
});

it("serializes calls and tears down queued and unscheduled work", async () => {
  const f = fixture();
  const done = deferred<void>();
  f.client.sendEvent = async id => { f.sent.push(id); await done.promise; };
  f.join(); f.join(f.parent); await settle();
  expect(f.sent).toEqual([call]);
  f.stop(); done.resolve(); f.join(); await settle();
  expect(f.sent).toEqual([call]);
  expect(f.manual).not.toHaveBeenCalled();
  expect(f.client.listenerCount(RoomEvent.Timeline)).toBe(0);
});
it("coalesces another join even if the first request is queued behind a different call", async () => {
  const f = fixture(), done = deferred<void>();
  f.client.sendEvent = async id => { f.sent.push(id); await done.promise; };
  f.join(f.parent); await settle();
  f.join(); await settle();
  const other = "@other:lab";
  for (const room of [f.parent, f.child]) room.members.set(other, { ...room.members.get(peer)!, events: {}, userId: other });
  f.roles.members.push({ account: other, owner: false });
  f.join(f.child, { event_id: "$next", sender: other, state_key: other });
  await settle(); done.resolve(); await settle();
  expect(f.sent).toEqual([net, call]);
  f.stop();
});

it("rejects a gap or state rollback, even if a delayed registration response wins", async () => {
  const f = fixture();
  const pending = deferred<unknown>();
  registration.mockImplementationOnce(() => pending.promise);
  f.join(); await settle();
  f.layout.categories[0].name = "Changed";
  pending.resolve(f.roles); await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("aborts policy reads and drops late results and duplicate deliveries across remounts", async () => {
  const f = fixture();
  const pending = deferred<unknown>();
  registration.mockImplementationOnce(() => pending.promise);
  f.join(); await settle(); f.stop();
  expect(registration.mock.calls[0][2].aborted).toBe(true);
  const unwatch = watchNewJoinVoice(f.client as unknown as MatrixClient, {
    layout: () => f.layout, disconnected: () => true, manual: f.manual,
  });
  f.join(); pending.resolve(f.roles); await settle();
  expect(f.sent).toEqual([]);
  expect(f.manual).not.toHaveBeenCalled();
  unwatch();
});
it("rejects old SDK age even when the origin clock looks recent and ignores events lacking live metadata", async () => {
  const f = fixture();
  const old = f.join(f.child, { unsigned: { age: 60000, prev_content: { membership: "invite" } } });
  f.client.emit(RoomEvent.Timeline, old, f.child, false, false);
  await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});

it("will not send after crypto is torn down during its last await", async () => {
  const f = fixture();
  f.crypto.isEncryptionEnabledInRoom = async () => { f.client.getCrypto = () => undefined!; return true; };
  f.join(); await settle();
  expect(f.sent).toEqual([]);
  f.stop();
});
