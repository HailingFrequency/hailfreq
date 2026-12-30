import { afterEach, expect, it, vi } from "vitest";
import { joinedVoice } from "./manualVoiceFixture";
import type { LoungeLayout } from "../../src/renderer/matrix/layoutTypes";
import { LoungeInvite } from "../../src/renderer/components/LoungeInvite";
import { setup, recipient } from "./loungeInviteFixture";

// Drive the actual dialog and layout cleanup, with an explicit render boundary.
const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, cleanup: [] as (() => void)[] }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: (value: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = value;
    return [hooks.slots[i], (next: any) => {
      hooks.slots[i] = typeof next === "function" ? next(hooks.slots[i]) : next;
    }];
  },
  useRef: (current: unknown) => hooks.slots[hooks.index++] ??= { current },
  useEffect: () => {},
  useMemo: (compute: () => unknown) => compute(),
  useLayoutEffect: (effect: () => (() => void) | undefined) => {
    const cleanup = effect();
    if (cleanup) hooks.cleanup.push(cleanup);
  },
}));
const registration = vi.hoisted(() => vi.fn());
vi.mock("../../src/renderer/matrix/registration", () => ({ registration }));
afterEach(() => { hooks.slots = []; hooks.cleanup = []; registration.mockReset(); vi.useRealTimers(); });

const parent = "!net", child = "!second";
function fixture() {
  const f = setup();
  const { client, net } = f;
  const flags = { idle: true, connected: false, legacy: true, layout: undefined as LoungeLayout | undefined };
  for (const id of [parent, ...f.rooms]) f.setMember(id, "join", "$join" + id);
  const { crypto, rooms, sent } = joinedVoice(f);
  function render() {
    hooks.index = 0;
    const props = { client, net, close: vi.fn(), connected: flags.connected, layout: flags.layout,
      idleForVoiceSetup: () => flags.idle, legacyVoiceVerified: () => flags.legacy };
    const dialog = LoungeInvite(props);
    const elements: any[] = [];
    function walk(node: any) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      elements.push(node.props);
      walk(node.props.children);
    }
    walk(dialog);
    return { change: elements.find(e => e.change)?.change, close: dialog.props.close,
      addChild: () => elements.filter(e => e.type === "checkbox").at(-1).onChange({ target: { checked: true } }),
      finish: () => elements.find(e => e.children === "Finish voice setup").onClick(),
    };
  }
  render().change(recipient);
  return { ...f, render, flags, crypto, rooms, sent };
}

it("does not send the manual key after unmount during the last crypto await", async () => {
  const f = fixture();
  f.crypto.isEncryptionEnabledInRoom.mockImplementationOnce(async () => {
    hooks.cleanup.forEach(cleanup => cleanup());
    return true;
  });
  await f.render().finish();
  expect(f.crypto.isEncryptionEnabledInRoom).toHaveBeenCalledOnce();
  expect(f.sent).toEqual([]);
});

it("retains explicit, verified native Matrix setup for private shared history without pending invites", async () => {
  const f = fixture();
  f.render().addChild();
  await f.render().finish();
  expect(f.sent).toEqual([parent, child].map(id => `${id}/org.hailfreq.net.sframe-key`));
  expect(f.invite).not.toHaveBeenCalled();
  expect(registration).not.toHaveBeenCalled();
});

it.each(["unmount", "recipient", "selection"])("rejects a stale manual handler after %s", async change => {
  const f = fixture();
  const before = f.render();
  if (change === "unmount") hooks.cleanup.forEach(cleanup => cleanup());
  else {
    if (change === "recipient") before.change("other");
    else before.addChild();
    f.render();
  }
  await before.finish();
  expect(f.sent).toEqual([]);
});

type Fixture = ReturnType<typeof fixture>;
const changes: [string, (f: Fixture) => void][] = [
  ["dismissed", f => f.render().close()],
  ["idle changed before render", f => { f.flags.idle = false; }],
  ["connected", f => { f.flags.connected = true; f.render(); }],
  ["device changed", f => { f.actor.device = "other"; }],
  ["crypto changed", f => { f.client.getCrypto = () => undefined; }],
  ["sync catching up", f => Object.assign(f.client, { getSyncStateData: () => ({ catchingUp: true }) })],
  ["voice manager lost power", f => { f.rooms.get(parent)!.members.get(f.actor.id)!.powerLevel = 0; }],
  ["no longer allowed to send", f => { f.rooms.get(parent)!.currentState.maySendEvent = () => false; }],
  ["changed join event", f => { f.rooms.get(parent)!.members.get(recipient)!.events.member.getId = () => "$new"; }],
  ["selected member left another room", f => { f.rooms.get("!text")!.members.get(recipient)!.membership = "leave"; }],
  ["unexpected audience", f => { const room = f.rooms.get(parent)!;
    room.members.set("@third:hf.test", { ...room.members.get(recipient)!, userId: "@third:hf.test" }); }],
  ["incomplete membership", f => { f.rooms.get(parent)!.getJoinedMemberCount = () => 3; }],
  ["invited device in shared-history call", f => { f.rooms.get(parent)!.getInvitedMemberCount = () => 1; }],
  ["lost encryption", f => { f.rooms.get(parent)!.state.delete("m.room.encryption"); }],
  ["tombstone", f => { f.rooms.get(parent)!.state.set("m.room.tombstone", {}); }],
  ["lost local link", f => { f.rooms.get(parent)!.state.set("m.space.child", { via: ["other.test"] }); }],
  ["legacy verification withdrawn", f => { f.flags.legacy = false; }],
];
it.each(changes)("checks %s before handing the key to Matrix", async (_, change) => {
  const f = fixture();
  f.crypto.isEncryptionEnabledInRoom.mockImplementationOnce(async () => { change(f); return true; });
  await f.render().finish();
  expect(f.crypto.isEncryptionEnabledInRoom).toHaveBeenCalledOnce();
  expect(f.sent).toEqual([]);
});

it("never interprets a missing layout or an opaque registration failure as native Matrix", async () => {
  const f = fixture();
  f.flags.legacy = false;
  registration.mockRejectedValue(Error("network"));
  await f.render().finish();
  expect(f.sent).toEqual([]);
});

const third = "@third:hf.test";
function managed() {
  const f = fixture();
  const actor = f.actor.id;
  const layout: LoungeLayout = { actor, owner: true, enrolled: true, revision: 5,
    channelAccess: { published: [], archived: [] }, categories: [
      { id: parent, name: f.net.name, rules: {}, channels: [
        { id: child, name: child, kind: "voice", synced: false, rules: {} },
      ] },
    ] };
  f.flags.layout = layout;
  f.flags.legacy = false;
  for (const id of [parent, child]) {
    const room = f.rooms.get(id)!;
    room.state.set("m.room.history_visibility", { history_visibility: "joined" });
    room.members.set(third, { ...room.members.get(recipient)!, userId: third,
      events: { member: { getId: () => "$third" + id } } });
  }
  const live = structuredClone(layout);
  const roles = { actor, owner: true, initialized: true, enrolled: true, revision: 5, ownership: { owner: actor },
    members: [actor, recipient, third].map(account => ({ account, owner: actor === account })) };
  const inspect = vi.fn((_room: string, _subject: string) => ({ view: true, connect: true, listen: true, speak: false }));
  registration.mockImplementation(async (_, body) => {
    if (body.action === "roleState") return roles;
    if (body.action === "layoutInspect") return { rights: inspect(body.roomId, body.subject) };
    if (body.action === "layoutState") return live;
    throw Error("Unexpected registration write");
  });
  f.render().addChild();
  return { ...f, layout, live, roles, inspect };
}

it("checks fresh server ACLs for every joined listener on the parent and independent call", async () => {
  const f = managed();
  await f.render().finish();
  expect(f.sent).toEqual([parent, child].map(id => `${id}/org.hailfreq.net.sframe-key`));
  for (const room of [parent, child]) for (const subject of [recipient, third])
    expect(f.inspect).toHaveBeenCalledWith(room, subject);
  expect(f.invite).not.toHaveBeenCalled();
});

it("accepts a lagging sidebar only when fresh roles and layout agree on the same bindings", async () => {
  const f = managed();
  f.roles.revision++;
  f.live.revision++;
  await f.render().finish();
  expect(f.sent).toEqual([parent, child].map(id => `${id}/org.hailfreq.net.sframe-key`));
});

for (const room of [parent, child]) {
  it.each(["view", "listen", "connect"])(`checks another listener’s %s on ${room} before rotating any key`, async right => {
    const f = managed();
    f.inspect.mockImplementation((id, subject) => ({
      view: true, connect: true, listen: true, speak: false, [right]: id !== room || subject !== third,
    }));
    await f.render().finish();
    expect(f.inspect).toHaveBeenCalledWith(room, third);
    expect(f.sent).toEqual([]);
  });
}

type Managed = ReturnType<typeof managed>;
const unsafe: [string, (f: Managed) => void][] = [
  ["missing owner enrollment", f => { f.roles.members.shift(); }],
  ["missing other listener enrollment", f => { f.roles.members.pop(); }],
  ["owner not enrolled", f => { f.roles.enrolled = false; }],
  ["ownership transfer", f => { f.roles.ownership.owner = third; }],
  ["stale role revision", f => { f.roles.revision--; }],
  ["policy changed", f => { f.live.revision++; }],
  ["layout actor changed", f => { f.live.actor = recipient; }],
  ["missing child binding", f => { f.live.categories[0].channels = []; }],
  ["archived child", f => { f.live.channelAccess!.archived.push(child); }],
  ["missing parent membership", f => { f.rooms.get(parent)!.members.delete(third); }],
  ["shared history", f => { f.rooms.get(parent)!.state.set("m.room.history_visibility", { history_visibility: "shared" }); }],
  ["server unavailable", () => { registration.mockRejectedValueOnce(Error("network")); }],
  ["caller sees an incomplete roster", f => { f.rooms.get(child)!.membersLoaded = () => false; }],
];
it.each(unsafe)("does not downgrade a managed room: %s", async (_, change) => {
  const f = managed();
  f.flags.legacy = true;
  change(f);
  await f.render().finish();
  expect(f.sent).toEqual([]);
});

it.each([0, 1])("rejects a server-only change during crypto readiness for manual call %i", async index => {
  const f = managed();
  let entered!: () => void, release!: () => void;
  const pending = new Promise<void>(r => { entered = r; });
  const ready = new Promise<void>(r => { release = r; });
  if (index) f.crypto.isEncryptionEnabledInRoom.mockResolvedValueOnce(true);
  f.crypto.isEncryptionEnabledInRoom.mockImplementationOnce(async () => {
    entered(); await ready; return true;
  });
  const job = f.render().finish();
  await pending;
  f.live.revision++;
  release(); await job;
  expect(f.sent).toEqual(index ? [`${parent}/org.hailfreq.net.sframe-key`] : []);
});

it("rechecks policy between sends and stops if authority changes after the main call", async () => {
  const f = managed();
  Object.assign(f.client, { sendEvent: async (id: string, type: string) => {
    f.sent.push(`${id}/${type}`); f.live.revision++;
  } });
  await f.render().finish();
  expect(f.sent).toEqual([`${parent}/org.hailfreq.net.sframe-key`]);
});

it("won’t downgrade a previously managed dialog when its layout disappears", async () => {
  const f = managed();
  f.flags.layout = undefined;
  f.flags.legacy = true;
  await f.render().finish();
  expect(f.sent).toEqual([]);
});

it("expires the authorization when the last crypto check stalls", async () => {
  vi.useFakeTimers();
  const f = managed();
  f.crypto.isEncryptionEnabledInRoom.mockImplementationOnce(async () => {
    vi.advanceTimersByTime(30_001);
    return true;
  });
  await f.render().finish();
  expect(f.crypto.isEncryptionEnabledInRoom).toHaveBeenCalledOnce();
  expect(f.sent).toEqual([]);
});

it("blocks a changed layout while encryption is being checked", async () => {
  const f = managed();
  f.crypto.isEncryptionEnabledInRoom.mockImplementationOnce(async () => { f.layout.revision++; f.render(); return true; });
  await f.render().finish();
  expect(f.crypto.isEncryptionEnabledInRoom).toHaveBeenCalledOnce();
  expect(f.sent).toEqual([]);
});
