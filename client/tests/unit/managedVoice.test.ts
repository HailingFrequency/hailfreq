import { expect, it, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import type { LayoutState } from "../../src/renderer/matrix/layoutTypes";
import * as voice from "../../src/renderer/matrix/managedVoice";

const actor = "@owner:lab";
function fixture() {
  const channel = { id: "!voice", name: "Public 2", kind: "voice" as const, rules: {}, synced: true };
  const state: LayoutState = { actor, owner: true, revision: 2, categories: [{
    id: "!net", name: "Public", rules: {}, channels: [channel, { ...channel, id: "!chat", kind: "text" }],
  }] };
  const member = { userId: actor, powerLevel: 100, membership: "join" };
  const flags = { syncing: false, unreadable: false, invited: false, private: true, crypto: true, active: true, linked: true, alone: true, ready: false };
  const room = (parent: boolean) => ({
    name: parent ? "Public" : "Public 2",
    getMyMembership: () => member.membership,
    getMember: () => member,
    getJoinedMemberCount: () => flags.alone ? 1 : 2,
    getJoinedMembers: () => [member], getInvitedMemberCount: () => flags.invited ? 1 : 0,
    getMembersWithMembership: () => [],
    currentState: { getStateEvents(type: string, id: string) {
      const content = new Map<string, object>([
        ["m.room.create", { "m.federate": false }],
        ["m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }],
        ["m.room.join_rules", { join_rule: flags.private ? "invite" : "public" }],
        ["m.room.history_visibility", { history_visibility: "joined" }],
        ["org.hailfreq.net.priority", { value: 1 }],
        ["org.hailfreq.channel.type", { value: "voice-room" }],
        ["m.space.child", { via: flags.linked && id === channel.id ? ["lab"] : [] }],
      ]).get(type);
      return content ? { getContent: () => content } : null;
    } },
    getLiveTimeline: () => ({ getEvents: () => flags.unreadable ? [{
      getType: () => "m.room.encrypted", getSender: () => actor,
      isDecryptionFailure: () => true, isBeingDecrypted: () => false,
    }] : flags.syncing ? [{ isBeingDecrypted: () => true }] : !flags.ready ? [] : [{
      getType: () => "org.hailfreq.net.sframe-key", getSender: () => actor,
      getContent: () => ({ key: btoa("x".repeat(32)) }), isBeingDecrypted: () => false,
      isDecryptionFailure: () => false,
    }] }),
  });
  const send = vi.fn(async () => { flags.ready = true; });
  const client = { getUserId: () => actor, getRoom: (id: string) => room(id === "!net"),
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => flags.crypto }), sendEvent: send,
  } as unknown as MatrixClient;
  const live = structuredClone(state);
  const check = (fresh = false) => voice.setupManagedVoice(client, state, [channel.id], {
    refresh: async () => live, allowed: () => flags.active, fresh,
  });
  return { state, check, flags, member, send, live, client };
}

it("repairs an owner-only independent call once; excludes text, parents and archives", async () => {
  const { state, check, send } = fixture();
  expect(voice.managedCalls(state).map(c => c.id)).toEqual(["!voice"]);
  expect(await check()).toEqual({ prepared: 1, ready: 0, pending: 0 });
  expect(send).toHaveBeenCalledWith("!voice", "org.hailfreq.net.sframe-key", expect.any(Object));
  expect(await check()).toEqual({ prepared: 0, ready: 1, pending: 0 });
  expect(send).toHaveBeenCalledOnce();
  state.channelAccess = { archived: ["!voice"], published: [] };
  expect(voice.managedCalls(state)).toEqual([]);
});

it.each(["owner", "revision", "power", "archived", "linked", "private", "crypto", "active", "alone", "left"] as const)(
  "never issues during fresh setup after changed %s", async field => {
    const { check, send, member, flags, live } = fixture();
    if (field === "owner") live.owner = false;
    else if (field === "revision") live.revision++;
    else if (field === "archived") live.channelAccess = { archived: ["!voice"], published: [] };
    else if (field === "power") member.powerLevel = 0;
    else if (field === "left") member.membership = "leave";
    else flags[field] = false;
    vi.useFakeTimers();
    try {
      const task = check(true);
      await vi.advanceTimersByTimeAsync(9000);
      expect((await task).pending).toBe(1);
    } finally { vi.useRealTimers(); }
    expect(send).not.toHaveBeenCalled();
  },
);

it("reports an ambiguous upload as pending, not a failed import; never replays it", async () => {
  const { check, send } = fixture();
  send.mockRejectedValueOnce(Error("not confirmed"));
  expect((await check(true)).pending).toBe(1);
  expect(send).toHaveBeenCalledOnce();
});

it("allows initial crypto sync to settle before reporting a fresh room as pending", async () => {
  vi.useFakeTimers();
  try {
    const { flags, check, send } = fixture();
    flags.crypto = false;
    const task = check(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(send).not.toHaveBeenCalled();
    flags.crypto = true;
    await vi.advanceTimersByTimeAsync(750);
    expect((await task).prepared).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it("finishes initial encryption when the child link arrives after the room and crypto", async () => {
  vi.useFakeTimers();
  try {
    const { flags, check, send } = fixture();
    flags.linked = false;
    const task = check(true);
    await vi.advanceTimersByTimeAsync(350);
    expect(send).not.toHaveBeenCalled();
    flags.linked = true;
    await vi.advanceTimersByTimeAsync(9000);
    expect(await task).toEqual({prepared:1,ready:0,pending:0});
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it("waits for outstanding timeline decryption, then prepares only if still missing", async () => {
  vi.useFakeTimers();
  try {
    const { flags, check, send } = fixture();
    flags.syncing = true;
    const task = check(true);
    await vi.advanceTimersByTimeAsync(350);
    expect(send).not.toHaveBeenCalled();
    flags.syncing = false;
    await vi.advanceTimersByTimeAsync(9000);
    expect((await task).prepared).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it("does not claim a new voice room is usable until its encrypted send is readable", async () => {
  vi.useFakeTimers();
  try {
    const {check, send} = fixture();
    send.mockResolvedValueOnce(undefined);
    const task = check(true);
    await vi.advanceTimersByTimeAsync(9000);
    expect(await task).toEqual({prepared:0,ready:0,pending:1});
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it("allows an inline sync retry only before a send, and never replays an uncertain key write", async () => {
  vi.useFakeTimers();
  try {
    const {client, state, flags, send, live} = fixture();
    const unsent = vi.fn();
    const attempt = () => voice.setupManagedVoice(client, state, ["!voice"], {
      fresh:true, allowed:()=>true, refresh:async()=>live, unsent,
    });
    flags.linked = false;
    const waiting = attempt();
    await vi.advanceTimersByTimeAsync(9000);
    expect((await waiting).pending).toBe(1);
    expect(unsent).toHaveBeenCalledWith("!voice");
    expect(send).not.toHaveBeenCalled();
    flags.linked = true;
    unsent.mockClear();
    send.mockRejectedValueOnce(Error("outcome unknown"));
    expect((await attempt()).pending).toBe(1);
    expect(unsent).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it("waits for the encrypted echo without sending twice", async () => {
  vi.useFakeTimers();
  try {
    const {check, flags, send} = fixture();
    send.mockResolvedValueOnce(undefined);
    const task = check(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledOnce();
    flags.ready=true;
    await vi.advanceTimersByTimeAsync(500);
    expect((await task).prepared).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("does not send if an invitation arrives while checking the saved room", async () => {
  const {client, state, flags, send, live}=fixture();
  const result=await voice.setupManagedVoice(client,state,["!voice"],{
    allowed:()=>true,fresh:true,refresh:async()=>{flags.invited=true;return live;},
  });
  expect(result.pending).toBe(1);
  expect(send).not.toHaveBeenCalled();
});
it("does not treat unreadable history as permission to publish a new key automatically", async () => {
  vi.useFakeTimers();
  try {
    const {check, flags, send} = fixture();
    flags.unreadable = true;
    const task=check(true);
    await vi.advanceTimersByTimeAsync(9000);
    expect((await task).pending).toBe(1);
    expect(send).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
