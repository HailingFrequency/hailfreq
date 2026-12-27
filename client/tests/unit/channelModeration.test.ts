import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChannelModeration } from "../../src/renderer/components/ChannelModeration";
import { MatrixEvent, Room, type MatrixClient } from "matrix-js-sdk";
import { expect, test, vi } from "vitest";
import type { Category, LayoutChannel, LayoutState } from "../../src/renderer/matrix/layoutTypes";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import { confirmModeration, reviewModeration } from "../../src/renderer/matrix/channelModeration";

const actor = "@owner:test", target = "@pilot:test";
const text = "!chat:test", voice = "!voice", other = "!other";
function fixture() {
  const rooms = new Map<string, Room>();
  const writes = { invite: vi.fn(), kick: vi.fn(), ban: vi.fn(), unban: vi.fn(), redactEvent: vi.fn() };
  const client = {
    ...writes, getUserId: () => actor, getDomain: () => "test",
    getRoom: (id: string) => rooms.get(id),
  } as unknown as MatrixClient;
  let counter = 0;
  function set(id: string, type: string, content: object, state_key = "") {
    rooms.get(id)!.currentState.setStateEvents([new MatrixEvent({
      sender: actor, room_id: id, event_id: `$${++counter}`, type, state_key, content,
    })]);
  }
  const member = (id: string, membership: string, who = target) => set(id, "m.room.member", { membership }, who);
  const power = (id: string, mine = 60, theirs = 10, extra = {}) =>
    set(id, "m.room.power_levels", { users: { [actor]: mine, [target]: theirs }, ...extra });
  const channels = [text, voice, other].map((id): LayoutChannel => {
    const room = new Room(id, client, actor);
    rooms.set(id, room);
    room.updateMyMembership("join");
    set(id, "m.room.create", { room_version: "11" });
    set(id, "org.hailfreq.channel.type", { value: id === text ? "text" : "voice-room" });
    set(id, "m.room.join_rules", { join_rule: "invite" });
    set(id, "m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" });
    member(id, "join", actor);
    if (id !== other) member(id, "join");
    power(id);
    return { id, kind: id === text ? "text" : "voice", name: `Room ${id}`, rules: {}, synced: false };
  });
  const state: LayoutState = { actor, owner: true, revision: 1,
    categories: [{ id: "c", name: "Crew", rules: {}, channels }] };
  const roles: RoleState = { actor, owner: true, initialized: true, canSetup: false, rank: -1,
    revision: 1, roles: [], own: [], access: ["directory"], audit: [],
    members: [actor, target].map(account => ({ account, owner: account === actor, roles: [] })) };
  const save = vi.fn(async (_categories: Category[]) => {});
  return { client, state, roles, save, writes, power, member, rooms, set, channels };
}

const kick = { action: "kick", roomId: text, target } as const;
test("review has no side effects; confirm rechecks native power and exact membership", async () => {
  const ctx = fixture();
  const review = reviewModeration(ctx, kick)!;
  expect(review).toMatchObject({ actor, target, roomId: text, action: "kick" });
  expect(ctx.writes.kick).not.toHaveBeenCalled();
  ctx.power(text, 60, 10, { kick: 61 });
  await expect(confirmModeration(ctx, review)).rejects.toThrow();
  ctx.power(text);
  const again = reviewModeration(ctx, kick)!;
  ctx.member(text, "leave");
  ctx.member(text, "join");
  await expect(confirmModeration(ctx, again)).rejects.toThrow();
  await confirmModeration(ctx, reviewModeration(ctx, kick)!);
  expect(ctx.writes.kick.mock.calls).toEqual([[text, target]]);
});

test("both owner snapshots, actor, matching revisions and unique managed room are required", () => {
  const ctx = fixture();
  const review = () => reviewModeration(ctx, kick);
  ctx.roles.revision++;
  expect(review()).toBeUndefined();
  ctx.state.revision++;
  ctx.roles.owner = false;
  expect(review()).toBeUndefined();
  ctx.roles.owner = true;
  ctx.state.owner = false;
  expect(review()).toBeUndefined();
  ctx.state.owner = true;
  ctx.roles.actor = target;
  expect(review()).toBeUndefined();
  ctx.roles.actor = actor;
  expect(reviewModeration(ctx, { ...kick, target: actor })).toBeUndefined();
  ctx.roles.members[1].owner = true;
  expect(review()).toBeUndefined();
  ctx.roles.members[1].owner = false;
  ctx.channels.push(ctx.channels[0]);
  expect(review()).toBeUndefined();
  ctx.channels.pop();
  ctx.rooms.get(text)!.updateMyMembership("leave");
  expect(review()).toBeUndefined();
});

test("ban and unban check power, hierarchy and membership; no implicit reinvite", async () => {
  const ctx = fixture();
  const ban = () => reviewModeration(ctx, { ...kick, action: "ban" });
  const unban = () => reviewModeration(ctx, { ...kick, action: "unban" });
  expect(unban()).toBeUndefined();
  ctx.power(text, 60, 60);
  expect(ban()).toBeUndefined();
  ctx.power(text, 60, 10, { ban: 61 });
  expect(ban()).toBeUndefined();
  ctx.power(text);
  expect(ban()).toBeDefined();
  await confirmModeration(ctx, ban()!);
  ctx.member(text, "ban");
  expect(ban()).toBeUndefined();
  expect(reviewModeration(ctx, kick)).toBeUndefined();
  ctx.power(text, 60, 10, { kick: 61 });
  expect(unban()).toBeUndefined();
  ctx.power(text);
  await confirmModeration(ctx, unban()!);
  expect(ctx.writes.ban.mock.calls).toEqual([[text, target]]);
  expect(ctx.writes.unban.mock.calls).toEqual([[text, target]]);
  expect(ctx.writes.invite).not.toHaveBeenCalled();
});

test("invite only an eligible local member; suggest a move by inviting only the destination", async () => {
  const ctx = fixture();
  const invite = () => reviewModeration(ctx, { action: "invite", roomId: other, target });
  const move = () => reviewModeration(ctx, { action: "move", roomId: voice, target, destination: other });
  expect(invite()).toBeDefined();
  const stale = move()!;
  ctx.power(other, 60, 10, { invite: 61 });
  expect(invite()).toBeUndefined();
  await expect(confirmModeration(ctx, stale)).rejects.toThrow();
  ctx.power(other);
  for (const status of ["invite", "ban", "join"]) {
    ctx.member(other, status);
    expect(move()).toBeUndefined();
    expect(invite()).toBeUndefined();
  }
  ctx.member(other, "leave");
  ctx.channels[2].rules[target] = { view: false };
  expect(invite()).toBeUndefined();
  ctx.channels[2].rules[target] = { connect: false };
  expect(move()).toBeUndefined();
  ctx.channels[2].rules = {};
  await confirmModeration(ctx, move()!);
  expect(ctx.writes.invite.mock.calls).toEqual([[other, target]]);
  expect(ctx.writes.kick).not.toHaveBeenCalled();
  expect(ctx.save).not.toHaveBeenCalled();
  ctx.member(voice, "leave");
  expect(move()).toBeUndefined();
  ctx.roles.members.pop();
  expect(invite()).toBeUndefined();
});

const mute = { action: "mute", roomId: voice, target } as const;
function syncSaved(ctx: ReturnType<typeof fixture>) {
  ctx.state.categories = ctx.save.mock.calls.at(-1)![0];
  ctx.state.revision++;
  ctx.roles.revision++;
  return ctx.state.categories[0].channels[1];
}

test("synced mute requires explicit copy; undo restores allow and inheritance independently", async () => {
  const ctx = fixture();
  ctx.channels[1].synced = true;
  ctx.state.categories[0].rules = { Member: { manage: false }, [target]: { speak: true, invite: false } };
  const original = structuredClone(ctx.state.categories);
  const review = reviewModeration(ctx, mute)!;
  expect(review).toMatchObject({ copyCategory: true, previous: true });
  await expect(confirmModeration(ctx, review)).rejects.toThrow();
  expect(ctx.save).not.toHaveBeenCalled();
  await confirmModeration(ctx, review, true);
  expect(ctx.state.categories).toEqual(original);
  const muted = syncSaved(ctx);
  expect(muted.synced).toBe(false);
  expect(muted.rules).toEqual({ Member: { manage: false }, [target]: { speak: false, invite: false } });
  expect(muted.rules.Member).not.toBe(ctx.state.categories[0].rules.Member);
  expect(reviewModeration(ctx, mute)).toBeUndefined();
  await confirmModeration(ctx, reviewModeration(ctx, { ...mute, action: "deafen" })!);
  expect(syncSaved(ctx).rules[target]).toEqual({ speak: false, listen: false, invite: false });
  await confirmModeration(ctx, reviewModeration(ctx, { ...mute, action: "unmute" })!);
  expect(syncSaved(ctx).rules[target]).toEqual({ speak: true, listen: false, invite: false });
  await confirmModeration(ctx, reviewModeration(ctx, { ...mute, action: "undeafen" })!);
  expect(syncSaved(ctx).rules).toEqual(original[0].rules);
  expect(ctx.state.categories[0].channels[0]).toBe(ctx.channels[0]);
});

test("never undo a prior denial, failed save, stale revision, or another account's restriction", async () => {
  const ctx = fixture();
  const unmute = () => reviewModeration(ctx, { ...mute, action: "unmute" });
  ctx.channels[1].rules = { [target]: { speak: false } };
  expect(unmute()).toBeUndefined();
  ctx.channels[1].rules = {};
  expect(reviewModeration(ctx, { ...mute, roomId: text })).toBeUndefined();
  ctx.save.mockRejectedValueOnce(Error("failed"));
  await expect(confirmModeration(ctx, reviewModeration(ctx, mute)!)).rejects.toThrow();
  syncSaved(ctx); // Another editor denied the same right.
  expect(unmute()).toBeUndefined();
  ctx.state.categories[0].channels[1].rules = {};
  await confirmModeration(ctx, reviewModeration(ctx, mute)!);
  syncSaved(ctx);
  expect(unmute()).toBeDefined();
  ctx.state.revision++;
  ctx.roles.revision++;
  expect(unmute()).toBeUndefined();
});

function addMessage(ctx: ReturnType<typeof fixture>, id = text, room_id = id, type = "m.room.message") {
  const event = new MatrixEvent({ room_id, type, event_id: "$msg", sender: target,
    origin_server_ts: 1234, content: { msgtype: "m.text", body: "synthetic body" } });
  ctx.rooms.get(id)!.getLiveTimeline().getEvents().push(event);
  return event;
}

test("review redaction by event ID, never retain content, recheck native power at confirm", async () => {
  const ctx = fixture();
  const request = { action: "redact", target, roomId: text, eventId: "$msg" } as const;
  expect(reviewModeration(ctx, request)).toBeUndefined();
  const event = addMessage(ctx);
  const review = reviewModeration(ctx, request);
  expect(review).toMatchObject({ target, eventId: "$msg", timestamp: 1234 });
  expect(JSON.stringify(review)).not.toContain("synthetic body");
  expect(ctx.writes.redactEvent).not.toHaveBeenCalled();
  ctx.power(text, 60, 0, { redact: 61 });
  await expect(confirmModeration(ctx, review!)).rejects.toThrow();
  expect(reviewModeration(ctx, request)).toBeUndefined();
  ctx.power(text, 60, 0, { events: { "m.room.redaction": 61 } });
  expect(reviewModeration(ctx, request)).toBeUndefined();
  ctx.power(text);
  await confirmModeration(ctx, reviewModeration(ctx, request)!);
  expect(ctx.writes.redactEvent.mock.calls).toEqual([[text, "$msg"]]);
  vi.spyOn(event, "isRedacted").mockReturnValue(true);
  expect(reviewModeration(ctx, request)).toBeUndefined();
});

test("no redactions for wrong room, sender, voice, nonmessages or stale scope", () => {
  const ctx = fixture();
  const request = { action: "redact", target, roomId: text, eventId: "$msg" } as const;
  addMessage(ctx, voice);
  expect(reviewModeration(ctx, { ...request, roomId: voice })).toBeUndefined();
  const events = ctx.rooms.get(text)!.getLiveTimeline().getEvents();
  addMessage(ctx, text, other);
  expect(reviewModeration(ctx, request)).toBeUndefined();
  events.pop();
  addMessage(ctx, text, text, "m.reaction");
  expect(reviewModeration(ctx, request)).toBeUndefined();
  events.pop();
  addMessage(ctx);
  expect(reviewModeration(ctx, { ...request, target: actor })).toBeUndefined();
  ctx.channels.shift();
  expect(reviewModeration(ctx, request)).toBeUndefined();
});

test("review binds the client; delayed submissions cannot race, replay, or strand a failed lock", async () => {
  const ctx = fixture();
  const review = reviewModeration(ctx, kick)!;
  await expect(confirmModeration(fixture(), review)).rejects.toThrow();
  let finish!: () => void;
  ctx.writes.kick.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const pending = confirmModeration(ctx, review);
  await expect(confirmModeration(ctx, reviewModeration(ctx, mute)!)).rejects.toThrow();
  expect(ctx.save).not.toHaveBeenCalled();
  finish();
  await pending;
  await expect(confirmModeration(ctx, review)).rejects.toThrow();
  expect(ctx.writes.kick).toHaveBeenCalledTimes(1);
  ctx.save.mockRejectedValueOnce(Error("failed"));
  await expect(confirmModeration(ctx, reviewModeration(ctx, mute)!)).rejects.toThrow();
  await confirmModeration(ctx, reviewModeration(ctx, mute)!);
  expect(ctx.save).toHaveBeenCalledTimes(2);
});

test("panel lists only scoped joined channels, not unrelated rooms or message content", () => {
  const ctx = fixture();
  addMessage(ctx);
  const dirty = vi.fn();
  const render = () => renderToStaticMarkup(createElement(ChannelModeration, { ...ctx, dirty }));
  ctx.rooms.get(voice)!.updateMyMembership("leave");
  ctx.set(other, "org.hailfreq.channel.type", { value: "voice" }); // legacy net alias
  const html = render();
  expect(html).toContain(text);
  expect(html).not.toContain(voice);
  expect(html).not.toContain(other);
  expect(html).not.toContain("synthetic body");
  expect(dirty).not.toHaveBeenCalled();
  ctx.state.owner = false;
  expect(render()).not.toContain(text);
});

test("channel invite respects role allows over @everyone and roles, then direct denials", async () => {
  const ctx = fixture();
  ctx.roles.members[1].roles = ["Member", "Guest"];
  ctx.channels[2].synced = true;
  const rules = ctx.state.categories[0].rules = {
    "@everyone": { view: false }, Guest: { view: false }, Member: { view: true },
    [target]: {},
  };
  const invite = () => reviewModeration(ctx, { action: "invite", roomId: other, target });
  expect(invite()).toBeDefined();
  rules[target] = { view: false };
  expect(invite()).toBeUndefined();
  rules[target] = {};
  await confirmModeration(ctx, invite()!);
  expect(ctx.writes.invite.mock.calls).toEqual([[other, target]]);
  expect(invite()).toBeUndefined(); // HTTP success before sync
  expect(reviewModeration(ctx, { ...mute, action: "move", destination: other })).toBeUndefined();
  ctx.member(other, "leave");
  expect(invite()).toBeDefined();
});

test("after kick, wait for a new membership event before another membership write", async () => {
  const ctx = fixture();
  const reviewedTwice = reviewModeration(ctx, kick)!;
  await confirmModeration(ctx, reviewModeration(ctx, kick)!);
  await expect(confirmModeration(ctx, reviewedTwice)).rejects.toThrow();
  expect(reviewModeration(ctx, { ...kick, action: "ban" })).toBeUndefined();
  ctx.member(text, "join");
  expect(reviewModeration(ctx, kick)).toBeDefined();
});

test("keep spaces and pending policy writes out of moderation, honor v12 creator power", async () => {
  const ctx = fixture();
  ctx.set(text, "m.room.create", { room_version: "12", type: "m.space" });
  expect(reviewModeration(ctx, kick)).toBeUndefined();
  ctx.set(voice, "m.room.create", { room_version: "12" });
  ctx.power(voice, 0, 75);
  expect(ctx.rooms.get(voice)!.getMember(actor)?.powerLevel).toBe(Infinity);
  expect(reviewModeration(ctx, mute)).toBeDefined();
  await confirmModeration(ctx, reviewModeration(ctx, mute)!);
  expect(reviewModeration(ctx, mute)).toBeUndefined();
  syncSaved(ctx);
  expect(reviewModeration(ctx, { ...mute, action: "unmute" })).toBeDefined();
});
