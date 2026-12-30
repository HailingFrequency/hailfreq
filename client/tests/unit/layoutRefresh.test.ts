import { EventEmitter } from "node:events";
import { Children, isValidElement, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Home } from "../../src/renderer/screens/Home";
import { CommunityNav } from "../../src/renderer/components/Community";
import { CHANNEL_TYPE_EVENT } from "../../src/renderer/matrix/channels";
import { NET_PRIORITY_EVENT } from "../../src/renderer/matrix/nets";
import type { LayoutState } from "../../src/renderer/matrix/layoutTypes";

// Shallow render Home in Node and drive its effects with synthetic Matrix events.
const hooks = vi.hoisted(() => ({
  state: [] as unknown[], index: 0,
  effects: [] as (() => void | (() => void))[],
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const i = hooks.index++;
    if (!(i in hooks.state)) hooks.state[i] = typeof initial === "function" ? initial() : initial;
    return [hooks.state[i], (value: unknown) => {
      hooks.state[i] = typeof value === "function" ? value(hooks.state[i]) : value;
    }];
  },
  useEffect(effect: () => void | (() => void)) { hooks.effects.push(effect); },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useMemo: (compute: () => unknown) => compute(),
  useRef(current: unknown) {
    const i = hooks.index++;
    return hooks.state[i] ??= { current };
  },
  useLayoutEffect(effect: () => void | (() => void), deps: unknown[]) {
    const i = hooks.index++;
    const previous = hooks.state[i] as unknown[] | undefined;
    if (previous && deps.every((v, index) => Object.is(v, previous[index]))) return;
    hooks.state[i] = deps;
    const stop = effect();
    if (stop) cleanup.push(stop);
  },
}));
vi.mock("../../src/renderer/matrix/permissions", () => ({ detectAdminCapabilities: async () => null }));

function nav(tree: ReactNode): ComponentProps<typeof CommunityNav> | undefined {
  for (const node of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode }>(node)) continue;
    if (node.type === CommunityNav) return node.props as ComponentProps<typeof CommunityNav>;
    const child = nav(node.props.children);
    if (child) return child;
  }
}
const actor = "@member:test";
const parent = "!guild:test", child = "!general:test", hidden = "!hidden:test";
function snapshot(ids: string[], revision = 5): LayoutState {
  return {
    actor, revision, owner: false,
    categories: [{ id: parent, name: "Guild", rules: {}, channels: ids.map(id => ({
      id, name: id, kind: "text", rules: {}, synced: true,
    })) }],
  };
}
const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("window", { hailfreq: { invoke: async () => ({ audioSetupComplete: true }) } });
  hooks.state = [];
});
afterEach(() => {
  cleanup.splice(0).forEach(stop => stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(layouts = true, sidebar = false, offlineAtStart = false) {
  let membership = "invite";
  const rooms = [parent, child, hidden].map(roomId => ({
    roomId, name: roomId, getMember: () => null, getJoinedMemberCount: () => 1,
    getMyMembership: () => roomId === child ? membership : "join",
    currentState: { maySendStateEvent: () => false, getStateEvents: (key: string) =>
      key === (roomId === parent ? NET_PRIORITY_EVENT : CHANNEL_TYPE_EVENT)
        ? { getContent: () => ({ value: roomId === parent ? 1 : "text" }) } : null },
  }));
  const client = Object.assign(new EventEmitter(), {
    getUserId: () => actor,
    getSafeUserId: () => actor, getHomeserverUrl: () => "https://guild.test", getAccessToken: () => "exercise",
    getRooms: () => rooms, getRoom: (id: string) => rooms.find(r => r.roomId === id),
    getRoomHierarchy: async () => ({ rooms: rooms.map(r => ({ room_id: r.roomId })) }),
  });
  const props = { client, serverEntry: { id: "guild", label: "Guild" }, crewBoardingToasts: [] } as unknown as ComponentProps<typeof Home>;
  const info = { roleSidebar: sidebar, mode: "approval", days: 1, requireNote: false, layouts: layouts || undefined };
  function sidebarSnapshot(revision: number, visible: boolean, withheld: string[] = []) {
    const list = visible ? [{id: "!open", name: "Crew", channels: []}] : [];
    return { ...snapshot([], revision), enrolled: true, channelAccess: {published: [], archived: []},
      available: {actor, revision, categories: list}, order: [parent, ...list.map(c => c.id)], withheld };
  }
  const layout = vi.fn(async (): Promise<Response | LayoutState | {actor:string;revision:number;unchanged:true}> =>
    sidebar ? sidebarSnapshot(5, true) : snapshot(membership === "join" ? [child] : []));
  const actions: string[] = [];
  const requests: {action: string; known?: number}[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action, revision, roomId } = JSON.parse(String(init.body));
    actions.push(action);
    if (offlineAtStart && actions.length === 1) throw Error("No network");
    requests.push(JSON.parse(String(init.body)));
    if (action === "layoutRequest") return Response.json({ actor, revision, roomId });
    const result = action === "info" ? info : await layout();
    return result instanceof Response ? result : Response.json(result);
  });
  function tree() {
    hooks.index = 0;
    hooks.effects = [];
    return Home(props);
  }
  const render = () => nav(tree())!;
  async function restartEffects() {
    cleanup.splice(0).forEach(stop => stop());
    render();
    for (const effect of hooks.effects) {
      const stop = effect();
      if (stop) cleanup.push(stop);
    }
    await vi.advanceTimersByTimeAsync(0);
  }
  await restartEffects();
  return {
    client, actions, requests, layout, render, tree, sidebarSnapshot, restartEffects,
    change(next: string) {
      const previous = membership;
      membership = next;
      client.emit("Room.myMembership", rooms[1], next, previous);
    },
    visible: () => render().nodes[0].children.map(c => c.id),
  };
}

it("shows an accepted room at the same layout revision without waiting for the poll or exposing hidden siblings", async () => {
  const { change, visible, actions } = await mount();
  expect(visible()).toEqual([]);
  change("join");
  await vi.advanceTimersByTimeAsync(500);
  expect(visible()).toEqual([child]);
  expect(actions).toEqual(["info", "layoutState", "layoutState"]);
});

it("drops a superseded poll even when it completes after the join response, and keeps only one poll", async () => {
  const { layout, visible, change } = await mount();
  let finish!: (value: LayoutState) => void;
  layout.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(45000);
  expect(layout).toHaveBeenCalledTimes(2);
  change("join");
  await vi.advanceTimersByTimeAsync(500);
  expect(visible()).toEqual([child]);
  finish(snapshot([]));
  await vi.advanceTimersByTimeAsync(0);
  expect(visible()).toEqual([child]);
  await vi.advanceTimersByTimeAsync(45000);
  expect(layout).toHaveBeenCalledTimes(4);
});

it("coalesces hierarchy changes and ignores other members, pending invites and unrelated state", async () => {
  const { client, layout, change } = await mount();
  const state = (type: string) => client.emit("RoomState.events", { getType: () => type });
  client.emit("RoomMember.membership", {}, { userId: "@other:test" });
  state("m.room.member");
  state("m.room.topic");
  change("invite");
  await vi.advanceTimersByTimeAsync(500);
  expect(layout).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 20; i++) {
    state("m.space.child");
    state("m.space.parent");
    state(CHANNEL_TYPE_EVENT);
    state(NET_PRIORITY_EVENT);
  }
  await vi.advanceTimersByTimeAsync(500);
  expect(layout).toHaveBeenCalledTimes(2);
  change("join");
  state(CHANNEL_TYPE_EVENT);
  change("leave");
  await vi.advanceTimersByTimeAsync(500);
  expect(layout).toHaveBeenCalledTimes(3);
});

it("removes a departed room immediately even if its replacement snapshot fails", async () => {
  const { layout, change, visible } = await mount();
  change("join");
  await vi.advanceTimersByTimeAsync(500);
  expect(visible()).toEqual([child]);
  layout.mockRejectedValueOnce(Error("offline"));
  change("leave");
  expect(visible()).toEqual([]);
  await vi.advanceTimersByTimeAsync(500);
  expect(layout).toHaveBeenCalledTimes(3);
  expect(visible()).toEqual([]);
});

it("does not restore a departed parent from a hierarchy response during the debounce window", async () => {
  const { client, render } = await mount();
  let finish!: () => void;
  client.getRoomHierarchy = () => new Promise(resolve => {
    finish = () => resolve({ rooms: [{ room_id: hidden }] });
  });
  client.emit("RoomState.events", { getType: () => "m.space.child" });
  await vi.advanceTimersByTimeAsync(500);
  const guild = client.getRoom(parent)!;
  guild.getMyMembership = () => "leave";
  client.emit("Room.myMembership", guild, "leave", "join");
  expect(render().nodes).toEqual([]);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(render().nodes).toEqual([]);
});

it("keeps Matrix-only rooms on an older bridge without sending layout requests", async () => {
  const { actions, change, visible } = await mount(false);
  change("join");
  await vi.advanceTimersByTimeAsync(46000);
  expect(actions).toEqual(["info"]);
  expect(visible()).toEqual([child, hidden]);
});

it("keeps the previous filter through failed, wrong-actor and lower-revision replies, then recovers on poll", async () => {
  const { layout, visible, change } = await mount();
  layout.mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ ...snapshot([hidden]), actor: "@other:test" })
    .mockResolvedValueOnce(snapshot([hidden], 4));
  change("join");
  for (const wait of [500, 45000, 45000]) {
    await vi.advanceTimersByTimeAsync(wait);
    expect(visible()).toEqual([]);
  }
  await vi.advanceTimersByTimeAsync(45000);
  expect(visible()).toEqual([child]);
});

it("detaches listeners, drops a late response and stops polling on cleanup", async () => {
  const { layout, client, change, render } = await mount();
  let finish!: (value: LayoutState) => void;
  layout.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  change("join");
  await vi.advanceTimersByTimeAsync(500);
  cleanup.splice(0).forEach(stop => stop());
  expect(client.eventNames()).toEqual([]);
  finish(snapshot([child]));
  await vi.advanceTimersByTimeAsync(46000);
  expect(render().layout).toEqual(snapshot([]));
  expect(layout).toHaveBeenCalledTimes(2);
});

it("checks for changes to server roles without reloading unchanged rooms or asking for membership", async () => {
  const { actions, layout, requests, render, sidebarSnapshot } = await mount(true, true);
  expect(actions).toEqual(["info", "layoutSidebar"]);
  expect(render().listings?.available.categories[0].name).toBe("Crew");
  layout.mockResolvedValueOnce({ actor, revision: 5, unchanged: true });
  await vi.advanceTimersByTimeAsync(8000);
  expect(requests.at(-1)).toEqual({action:"layoutSidebar", known:5});
  expect(render().listings?.available.categories).toHaveLength(1);
  layout.mockResolvedValueOnce(sidebarSnapshot(6, false));
  await vi.advanceTimersByTimeAsync(8000);
  expect(render().listings?.available.categories).toEqual([]);
  layout.mockResolvedValueOnce(sidebarSnapshot(7, true));
  await vi.advanceTimersByTimeAsync(8000);
  expect(render().listings?.available.categories).toHaveLength(1);
  expect(actions).not.toContain("layoutRequest");
});

it("drops unjoined suggestions on a failed check and requires a fresh full snapshot", async () => {
  const { layout, requests, render, change } = await mount(true, true);
  expect(render().listings).toBeDefined();
  layout.mockRejectedValueOnce(Error("Offline"));
  await vi.advanceTimersByTimeAsync(8000);
  expect(render().listings).toBeUndefined();
  change("join");
  await vi.advanceTimersByTimeAsync(300);
  expect(requests.at(-1)).toEqual({action:"layoutSidebar"});
  expect(render().listings).toBeDefined();
});

it("withholds denied joined categories rather than falling back to unfiltered Matrix hierarchy", async () => {
  const { layout, render } = await mount(true, true);
  layout.mockResolvedValueOnce({ ...snapshot([],6), categories: [], enrolled:true, channelAccess: {published:[],archived:[]},
    available: {actor,revision:6,categories:[]}, order:[], withheld:[parent] } as LayoutState);
  await vi.advanceTimersByTimeAsync(8000);
  expect(render().nodes).toEqual([]);
});

it.each([true, false])("keeps an evicted category out across watcher restarts before Matrix delivers the leave (roleSidebar: %s)", async sidebar => {
  const { client, layout, render, restartEffects, sidebarSnapshot } = await mount(true, sidebar);
  const legacy = "!legacy:test";
  const guild = client.getRoom(parent)!;
  expect(render().nodes.map(n => n.id)).toEqual([parent]);
  client.getRooms().push({ ...guild, roomId: legacy, name: "Legacy" });
  client.getRoomHierarchy = async () => ({ rooms: [] });
  // Successful server eviction means the ID is no longer in withheld either.
  const evicted = sidebar
    ? { ...sidebarSnapshot(6, false), categories: [], order: [] }
    : { ...snapshot([], 6), categories: [] };
  layout.mockResolvedValue(evicted);
  render().refreshChannels();
  await restartEffects();
  expect(guild.getMyMembership()).toBe("join");
  expect(render().nodes.map(n => n.id)).toEqual([legacy]);
  const poll = sidebar ? 8000 : 45000;
  await vi.advanceTimersByTimeAsync(poll);
  await restartEffects();
  expect(render().nodes.map(n => n.id)).toEqual([legacy]);
  layout.mockResolvedValue(sidebar ? sidebarSnapshot(7, false) : snapshot([], 7));
  await vi.advanceTimersByTimeAsync(poll);
  expect(render().nodes.map(n => n.id)).toEqual([parent, legacy]);
});

it("does not surface a synthetic fallback call while a listed parent is joining", async () => {
  const { client, change, render, layout } = await mount(true, true);
  const available = {actor,revision:6,categories:[{ id:parent, name:"Guild", channels:[] }]};
  layout.mockResolvedValueOnce({ ...snapshot([],6), categories: [], enrolled:true, channelAccess:{published:[],archived:[]},
    available, order:[parent], withheld:[] } as LayoutState);
  client.getRoomHierarchy = async () => ({ rooms: [] });
  change("join");
  await vi.advanceTimersByTimeAsync(500);
  expect(render().nodes).toEqual([]);
  expect(render().listings?.available).toEqual(available);
});

function button(tree: ReactNode, label: string): (() => void) | undefined {
  for (const node of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode; "aria-label"?: string; onClick?: () => void }>(node)) continue;
    if (node.type === "button" && node.props["aria-label"] === label) return node.props.onClick;
    const click = button(node.props.children, label);
    if (click) return click;
  }
}

it.each(["existing chat", "new selection", "queued selection", "channel guide", "fresh start"])(
  "respects navigation when Join both finishes: %s", async scenario => {
    const { client, change, layout, render, sidebarSnapshot } = await mount(true, true);
    const group = { ...snapshot([child]).categories[0], id: "!open", name: "Crew" };
    const existing = snapshot([hidden]).categories[0];
    const base = sidebarSnapshot(6, false);
    const order = [parent, hidden, group.id, child];
    const offer = { ...base, categories: [existing], order, available: { ...base.available,
      categories: [{ id: group.id, name: group.name, channels: [{ id: child, name: "General", kind: "text" }] }],
    } };
    layout.mockResolvedValue(offer);
    await vi.advanceTimersByTimeAsync(8000);
    let finish!: () => void;
    const joinRoom = vi.fn(async (roomId: string) => {
      if (roomId === group.id) client.getRooms().push({ ...client.getRoom(parent)!, roomId });
      else await new Promise<void>(resolve => { finish = resolve; });
      return { roomId };
    });
    Object.assign(client, { joinRoom });
    if (scenario === "existing chat") render().select(parent, hidden);
    button(CommunityNav(render()), "Join both Crew / General")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(joinRoom.mock.calls).toEqual([[group.id], [child]]);
    if (scenario === "new selection") render().select(parent, hidden);
    if (scenario === "channel guide") render().guide();
    CommunityNav(render());
    if (scenario === "queued selection") render().select(parent, hidden);
    const joined = { ...base, order, categories: [existing, group] };
    layout.mockResolvedValue(joined);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    change("join");
    await vi.advanceTimersByTimeAsync(500);
    expect(render().nodes.find(n => n.id === group.id)?.children.map(c => c.id)).toEqual([child]);
    expect(render().selected).toBe(scenario === "fresh start" ? child : scenario === "channel guide" ? null : hidden);
  },
);

it("recovers role discovery after a transient offline startup without needing a restart", async () => {
  const { actions, render } = await mount(true, true, true);
  expect(actions).toEqual(["info"]);
  await vi.advanceTimersByTimeAsync(15000);
  expect(actions).toEqual(["info", "info", "layoutSidebar"]);
  expect(render().listings?.available.categories[0].name).toBe("Crew");
});

it("repairs a partial role listing at the same revision without a Matrix event or a join", async () => {
  const { actions, layout, requests, render, sidebarSnapshot } = await mount(true, true);
  const grant = sidebarSnapshot(5, true);
  const expanded = { ...grant, order: [...grant.order, child], available: { ...grant.available,
    categories: [{ ...grant.available.categories[0], channels: [{ id: child, kind: "text", name: "General" }] }],
  } };
  layout.mockImplementation(async () => requests.at(-1)?.known === 5
    ? { actor, revision: 5, unchanged: true as const } : expanded);
  await vi.advanceTimersByTimeAsync(8000);
  expect(requests.at(-1)).toEqual({ action: "layoutSidebar", known: 5 });
  await vi.advanceTimersByTimeAsync(8000);
  expect(render().listings?.available).toEqual(expanded.available);
  expect(render().nodes[0].children).toEqual([]);
  expect(actions).not.toContain("layoutRequest");
});

it("offers a full manual refresh after a failed check, without making the user join anything", async () => {
  const { actions, render, layout, restartEffects, requests, sidebarSnapshot } = await mount(true, true);
  layout.mockRejectedValueOnce(Error("Offline"));
  await vi.advanceTimersByTimeAsync(8000);
  expect(render().channelRefresh).toBe("error");
  const retry = button(CommunityNav(render()), "Refresh channels");
  expect(retry).toBeDefined();
  layout.mockResolvedValueOnce(sidebarSnapshot(5, false));
  retry!();
  await restartEffects();
  expect(requests.at(-1)).toEqual({ action: "layoutSidebar" });
  expect(render().channelRefresh).toBe("ready");
  expect(render().listings?.available.categories).toEqual([]);
  expect(actions).not.toContain("layoutRequest");
});

it("shows a delayed first-room check instead of the empty directory guide during a 429", async () => {
  const { client, layout, render, tree, sidebarSnapshot } = await mount(true, true);
  const guild = client.getRoom(parent)!;
  guild.getMyMembership = () => "leave";
  layout.mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(sidebarSnapshot(6, true));
  client.emit("Room.myMembership", guild, "leave", "join");
  await vi.advanceTimersByTimeAsync(300);
  expect(render().nodes).toEqual([]);
  expect(render().channelRefresh).toBe("delayed");
  expect(render().listings).toBeUndefined();
  expect(button(tree(), "Find a channel")).toBeDefined();
  await vi.advanceTimersByTimeAsync(65000);
  expect(render().channelRefresh).toBe("ready");
  expect(render().listings?.available.categories[0].name).toBe("Crew");
});
