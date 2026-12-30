import { expect, it, vi } from "vitest";
import { VoiceEngine } from "@/renderer/voice/VoiceEngine";
import { LoungeRoutes, type LoungeState } from "@/renderer/voice/loungeRoutes";

// Keep the real VoiceEngine press, cancellation and disconnect paths. Substitute
// only the network join and browser audio resources; never request a device.
function setup() {
  const nets = new Map();
  const track = { stop: vi.fn() };
  const connection = {
    startMicPublishing: vi.fn(async () => {}),
    stopMicPublishing: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  };
  const engine: VoiceEngine = Object.assign(Object.create(VoiceEngine.prototype), {
    nets, joining: 0, listeners: {}, localMonitorNodes: new Map(),
    selfMonitorNets: new Set(), netChirps: new Map(), duckHangoverTimers: new Map(),
    playNetChirp: async () => {}, getMicSource: async () => {},
    micStream: { getTracks: () => [], getAudioTracks: () => [{ clone: () => track }] },
    async joinNet({ matrixRoomId }: { matrixRoomId: string }) {
      const gain = { disconnect() {} };
      nets.set(matrixRoomId, { connection, duckGain: gain, volumeGain: gain, trackNodes: new Map(), activeSpeakers: new Set<string>() });
    },
  });
  const join = vi.spyOn(engine, "monitorNet");
  const drop = vi.spyOn(engine, "unmonitorNet");
  const start = vi.spyOn(engine, "startPtt");
  const stop = vi.spyOn(engine, "stopPtt");
  const states: LoungeState[] = [];
  const denied = new Set<string>();
  const routes = new LoungeRoutes(engine, s => states.push(s), id => !denied.has(id));
  const state = () => states.at(-1)!;
  return { routes, states, state, denied, engine, join, drop, start, stop, connection, track, nets };
}

it("joins muted, keeps independent listeners and promotes without reconnecting", async () => {
  const { routes, state, join, drop, start } = setup();
  await routes.listen("c", 1);
  await routes.talk("a", 2);
  await routes.listen("b", 3);
  await routes.listen("a", 2);
  await routes.listen("b", 3);
  expect(state()).toEqual({ primary: "a", listeners: ["c", "b"], muted: true, busy: false, error: null });
  await routes.talk("b", 3);
  expect(state()).toMatchObject({ primary: "b", listeners: ["c"], muted: true });
  expect(join.mock.calls).toEqual([
    [{ matrixRoomId: "c", priority: 1, current: expect.any(Function) }],
    [{ matrixRoomId: "a", priority: 2, current: expect.any(Function) }],
    [{ matrixRoomId: "b", priority: 3, current: expect.any(Function) }],
  ]);
  expect(drop.mock.calls).toEqual([["a"]]);
  expect(start).not.toHaveBeenCalled();
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

it("serializes changes, stays busy through queued work and never falls back to a listener", async () => {
  const { routes, state, states, join, drop } = setup();
  const gate = deferred();
  const entered = deferred();
  join.mockImplementationOnce(() => { entered.resolve(); return gate.promise; });
  const a = routes.talk("a", 1);
  expect(state().busy).toBe(true);
  await entered.promise;
  const b = routes.listen("b", 2);
  const c = routes.talk("c", 3);
  expect(join).toHaveBeenCalledTimes(1);
  gate.resolve();
  await Promise.all([a, b, c]);
  expect(states.filter(s => !s.busy)).toHaveLength(1);
  expect(state()).toMatchObject({ primary: "c", listeners: ["b"] });
  await routes.leave("c");
  expect(state()).toMatchObject({ primary: null, listeners: ["b"], muted: true });
  await routes.leaveAll();
  expect(drop.mock.calls).toEqual([["a"], ["c"], ["b"]]);
  expect(state()).toMatchObject({ primary: null, listeners: [], busy: false });
});

it("keys only an explicitly unmuted primary and releases only its own PTT", async () => {
  const { routes, engine, start, stop, state } = setup();
  await routes.listen("b", 1);
  await routes.toggleMute();
  await routes.press();
  await routes.talk("a", 2);
  await routes.press();
  await routes.release();
  expect(stop).not.toHaveBeenCalled();
  await routes.toggleMute();
  expect(start).not.toHaveBeenCalled();
  await routes.press();
  await routes.press();
  expect(engine.getActivePttNet()).toBe("a");
  expect(start.mock.calls).toEqual([["a"]]);
  await routes.talk("b", 1);
  await routes.press();
  await routes.release();
  expect(state().muted).toBe(true);
  expect(engine.getActivePttNet()).toBeFalsy();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
});

it.each(["blur", "mute", "switch", "leave", "leaveAll"])("%s stops a publishing clone synchronously", async action => {
  const { routes, engine, connection, track, start } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  const publishing = deferred();
  const entered = deferred();
  connection.startMicPublishing.mockImplementationOnce(() => { entered.resolve(); return publishing.promise; });
  const press = routes.press();
  await entered.promise;
  const change = action === "blur" ? routes.release() : action === "mute" ? routes.toggleMute()
    : action === "switch" ? routes.talk("b", 2) : action === "leave" ? routes.leave("a") : routes.leaveAll();
  expect(track.stop).toHaveBeenCalled();
  publishing.resolve();
  await Promise.all([press, change]);
  expect(engine.getActivePttNet()).toBeFalsy();
  expect(start).toHaveBeenCalledTimes(1);
});

it("evicts revoked routes, cancels immediately and rechecks access across a pending join", async () => {
  const { routes, denied, state, join, drop, track, start } = setup();
  await routes.talk("a", 1);
  await routes.listen("b", 2);
  await routes.listen("c", 3);
  await routes.toggleMute();
  await routes.press();
  const pending = deferred();
  const entered = deferred();
  join.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
  const joining = routes.listen("d", 4);
  await entered.promise;
  denied.add("a").add("b").add("d");
  const reconcile = routes.reconcile();
  expect(track.stop).toHaveBeenCalled();
  pending.resolve();
  await Promise.all([joining, reconcile]);
  expect(state()).toMatchObject({ primary: null, listeners: ["c"], muted: true });
  expect(drop.mock.calls.flat().sort()).toEqual(["a", "b", "d"]);
  await routes.talk("a", 1);
  await routes.listen("b", 2);
  await routes.press();
  expect(state().error).toMatch(/access|invitation/i);
  expect(join).toHaveBeenCalledTimes(4);
  expect(start).toHaveBeenCalledTimes(1);
});

it.each(["resolve", "reject"])("dispose silences callbacks, skips queued joins and cleans up a late %s", async result => {
  const { routes, states, join, drop, stop } = setup();
  await routes.listen("a", 1);
  const pending = deferred();
  const entered = deferred();
  join.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
  const joining = routes.talk("b", 2);
  await entered.promise;
  const queued = routes.listen("c", 3);
  const before = states.length;
  const done = routes.dispose();
  if (result === "reject") pending.reject(new Error("abort"));
  else pending.resolve();
  await Promise.all([done, queued, joining, routes.dispose(), routes.talk("d", 4)]);
  expect(states).toHaveLength(before);
  expect(join).toHaveBeenCalledTimes(2);
  expect(drop.mock.calls.flat().sort()).toEqual(result === "resolve" ? ["a", "b"] : ["a"]);
  expect(stop).not.toHaveBeenCalled();
});

it("recovers from join and disconnect failures without exposing engine errors or skipping cleanup", async () => {
  const { routes, join, drop, state } = setup();
  const secret = new Error("sensitive details");
  join.mockRejectedValueOnce(secret);
  await routes.talk("a", 1);
  expect(state().error).toMatch(/try again|access/i);
  expect(state().error).not.toContain(secret.message);
  await routes.talk("a", 1);
  expect(state().error).toBeNull();
  await routes.listen("b", 2);
  drop.mockRejectedValueOnce(secret);
  await routes.leaveAll();
  expect(drop.mock.calls).toEqual([["a"], ["b"]]);
  expect(state()).toMatchObject({ primary: null, listeners: [], busy: false });
  expect(state().error).toMatch(/disconnect|restart|retry/i);
  await routes.listen("b", 2);
  drop.mockRejectedValueOnce(secret);
  await routes.dispose();
});

it("handles failed presses and releases, never stops an unowned mic, and lets the user retry", async () => {
  const { routes, state, start, stop } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  start.mockRejectedValueOnce(new Error("private"));
  await routes.press();
  await routes.release();
  expect(state().error).toMatch(/microphone/i);
  expect(stop).not.toHaveBeenCalled();
  await routes.press();
  expect(state().error).toBeNull();
  stop.mockRejectedValueOnce(new Error("private"));
  await routes.toggleMute();
  expect(state().error).toMatch(/restart|disconnect/i);
  expect(state().error).not.toContain("private");
  expect(state().muted).toBe(true);
});

it.each(["resolve", "reject"])("a late start %s after release cannot overwrite the next route's error", async result => {
  const { routes, state, start, join } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  const gate = deferred();
  start.mockImplementationOnce(() => gate.promise);
  const press = routes.press();
  await routes.release();
  join.mockRejectedValueOnce(new Error("private"));
  await routes.talk("b", 2);
  const message = state().error;
  expect(message).toMatch(/try again/i);
  expect(message).not.toMatch(/invitation/i);
  if (result === "reject") gate.reject(new Error("private"));
  else gate.resolve();
  await press;
  expect(state()).toMatchObject({ primary: null, muted: true, error: message });
});

it("revocation is final even if membership recovers before the queue drains", async () => {
  const { routes, state, denied, drop, start } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  denied.add("a");
  await routes.press();
  expect(start).not.toHaveBeenCalled();
  const eviction = routes.reconcile();
  denied.clear();
  await eviction;
  await routes.press();
  expect(state()).toMatchObject({ primary: null, muted: true });
  expect(drop.mock.calls).toEqual([["a"]]);
  expect(start).not.toHaveBeenCalled();
});

it.each(["leave", "leaveAll", "revoke"])("%s cancels queued and in-flight joins before they can appear", async action => {
  const { routes, states, state, join, drop, denied } = setup();
  const pending = deferred();
  const entered = deferred();
  join.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
  const joining = routes.talk("a", 1);
  await entered.promise;
  const queued = routes.listen("b", 2);
  denied.add("a").add("b");
  const cancelled = action === "leave" ? Promise.all([routes.leave("a"), routes.leave("b")])
    : action === "revoke" ? routes.reconcile() : routes.leaveAll();
  denied.clear();
  const replace = routes.talk("c", 3);
  pending.resolve();
  await Promise.all([joining, queued, cancelled, replace]);
  expect(states.some(s => s.primary === "a" || s.listeners.includes("b"))).toBe(false);
  expect(join.mock.calls.map(([args]) => args.matrixRoomId)).toEqual(["a", "c"]);
  expect(drop.mock.calls).toEqual([["a"]]);
  expect(state()).toMatchObject({ primary: "c", muted: true, listeners: [], busy: false });
});

it("a queued successful retry replaces a failed join's error and starts muted", async () => {
  const { routes, state, join, start } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  join.mockRejectedValueOnce(new Error("private"));
  const first = routes.talk("b", 2);
  const retry = routes.talk("b", 2);
  await routes.press();
  await routes.toggleMute();
  await Promise.all([first, retry]);
  expect(start).not.toHaveBeenCalled();
  expect(state()).toEqual({ primary: "b", muted: true, busy: false, listeners: [], error: null });
});

it("a failed state observer cannot strand a monitored room or poison teardown", async () => {
  const { engine, drop } = setup();
  const routes = new LoungeRoutes(engine, () => { throw new Error("unmounted"); }, () => true);
  await routes.talk("a", 1);
  await routes.dispose();
  expect(drop.mock.calls).toEqual([["a"]]);
});

it("checks membership again when a mic request finishes, without waiting for a UI update", async () => {
  const { routes, state, denied, connection, engine, track } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  const publishing = deferred();
  const entered = deferred();
  connection.startMicPublishing.mockImplementationOnce(() => { entered.resolve(); return publishing.promise; });
  const press = routes.press();
  await entered.promise;
  denied.add("a");
  publishing.resolve();
  await press;
  expect(track.stop).toHaveBeenCalled();
  expect(engine.getActivePttNet()).toBeFalsy();
  expect(state()).toMatchObject({ primary: null, muted: true });
});

it("shows mute immediately and waits for outstanding unpublish before disconnecting", async () => {
  const { routes, state, connection, stop, start, drop } = setup();
  await routes.talk("a", 1);
  await routes.toggleMute();
  await routes.press();
  const pending = deferred();
  connection.stopMicPublishing.mockImplementationOnce(() => pending.promise);
  const mute = routes.toggleMute();
  expect(state().muted).toBe(true);
  const change = routes.talk("b", 2);
  await routes.press();
  expect(drop).not.toHaveBeenCalled();
  pending.resolve();
  await Promise.all([change, mute]);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(start.mock.calls).toEqual([["a"]]);
  expect(state()).toMatchObject({ primary: "b", muted: true, busy: false });
});
