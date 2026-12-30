import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { app, powerMonitor } from "electron";
import { registerStationKeys } from "../../src/main/stationShortcuts";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Function>(), spawn: vi.fn(), gate: vi.fn(), focus: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: new EventEmitter(), powerMonitor: new EventEmitter(),
    ipcMain: { handle: (name: string, fn: Function) => mocks.handlers.set(name, fn) },
  };
});
vi.mock("../../src/main/store", () => ({ settings: { get: mocks.gate } }));
vi.mock("../../src/main/windowFocus", () => ({ getFocusedApp: mocks.focus }));

const id = "01234567-89ab-4def-a012-3456789abcde";
const request = { id, bindings: { talk: "Portal", mute: "Portal", deafen: "Portal" } };
const ready = { talk: "Ctrl+Ä", mute: "F9", deafen: "F10" };
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, "platform", { value: "linux" });
  vi.stubEnv("XDG_SESSION_TYPE", "wayland");
  mocks.focus.mockReturnValue({ isWayland: true, processName: null, title: null });
  mocks.gate.mockReturnValue({ enabled: false });
  mocks.spawn.mockReset();
});
afterEach(() => {
  app.emit("before-quit");
  app.removeAllListeners();
  powerMonitor.removeAllListeners();
  mocks.handlers.clear();
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function fixture() {
  const owner = Object.assign(new EventEmitter(), { send: vi.fn(), mainFrame: {}, isDestroyed: () => false });
  const window = Object.assign(new EventEmitter(), { webContents: owner });
  const event = { sender: owner, senderFrame: owner.mainFrame };
  registerStationKeys(() => window as any);
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(),
  });
  mocks.spawn.mockReturnValueOnce(child);
  const line = (value: unknown) => child.stdout.write(JSON.stringify(value) + "\n");
  const edge = (route: string, down: boolean) => line({ route, down });
  const invoke = (channel: string, args: unknown, from: unknown = event) => mocks.handlers.get(channel)!(from, args);
  return { owner, window, event, child, line, edge, invoke, arm: () => invoke("lounge:arm", request) };
}

test("explicit opt-in only; one portal session, independent edges, fail closed on suspend", async () => {
  const f = fixture();
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.handlers.has("lounge:arm")).toBe(true);
  const result = f.arm();
  expect(mocks.spawn).toHaveBeenCalledOnce();
  expect(mocks.spawn.mock.calls[0][1].slice(3)).toEqual(["talk", "mute", "deafen"]);
  f.line({ ready });
  expect(await result).toEqual(ready);
  f.edge("talk", true);
  f.edge("talk", true);
  f.edge("mute", true);
  f.edge("mute", true);
  f.edge("mute", false);
  f.edge("deafen", true);
  f.edge("deafen", false);
  f.invoke("lounge:disarm", { id: "stale" });
  f.invoke("lounge:disarm", { id }, { ...f.event, senderFrame: {} });
  expect(f.child.kill).not.toHaveBeenCalled();
  powerMonitor.emit("suspend");
  f.edge("talk", true);
  expect(f.owner.send.mock.calls.filter(([name]) => name === "lounge:key")).toEqual([
    ["talk", "down"], ["mute", "down"], ["mute", "up"], ["deafen", "down"],
    ["deafen", "up"], ["talk", "up"], ["talk", "lost"],
  ].map(([action, direction]) => ["lounge:key", { id, action, direction }]));
  expect(f.child.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
test("voice suspension does not require global opt-in or start any helper", () => {
  const f = fixture();
  powerMonitor.emit("suspend");
  powerMonitor.emit("lock-screen");
  expect(f.owner.send.mock.calls).toEqual([["voice:suspend"], ["voice:suspend"]]);
  expect(mocks.spawn).not.toHaveBeenCalled();
});
test("invalid ids, frames, actions and gated Wayland talk never prompt", async () => {
  const f = fixture();
  const arm = (args: unknown, event?: unknown) => f.invoke("lounge:arm", args, event);
  for (const bindings of [{}, null, { crew: "Portal" }, { talk: "F8" }, { talk: "portal" }, ["Portal"]]) {
    expect(await arm({ id, bindings })).toBeNull();
  }
  expect(await arm({ ...request, id: "not-a-uuid" })).toBeNull();
  expect(await arm(request, { ...f.event, senderFrame: {} })).toBeNull();
  expect(await arm(request, { ...f.event, sender: {} })).toBeNull();
  mocks.gate.mockReturnValue({ enabled: true });
  expect(await f.arm()).toBeNull();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

test.each([
  { talk: "F8" }, { ...ready, mute: "" }, { ...ready, mute: " F10 " },
  { ...ready, crew: "F8" }, { ...ready, talk: "F8\nF9" }, { ...ready, talk: "a".repeat(121) },
])("rejects partial, malformed or ambiguous portal grants: %j", async labels => {
  const f = fixture();
  const result = f.arm();
  f.line({ ready: labels });
  expect(await result).toBeNull();
  expect(f.child.kill).toHaveBeenCalledOnce();
});

test("Station takes priority over a pending Lounge and blocks Lounge until stopped", async () => {
  const f = fixture();
  const result = f.arm();
  const station = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(),
  });
  mocks.spawn.mockReturnValueOnce(station);
  const stationReady = f.invoke("station:arm", { id, bindings: { crew: "portal" } });
  expect(f.child.kill).toHaveBeenCalledOnce();
  expect(await result).toBeNull();
  expect(await f.arm()).toBeNull();
  station.stdout.write(JSON.stringify({ ready: { crew: "F8" } }) + "\n");
  expect(await stationReady).toEqual({ crew: "F8" });
  expect(await f.arm()).toBeNull();
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  f.invoke("station:disarm", id);
  expect(station.kill).toHaveBeenCalledOnce();
  mocks.spawn.mockImplementationOnce(() => { throw Error("spawn denied"); });
  expect(await f.arm()).toBeNull();
  expect(mocks.spawn).toHaveBeenCalledTimes(3);
});
test.each(["exit", "read error", "unknown route", "timeout", "disarm", "render-process-gone", "did-start-navigation", "close", "lock-screen"])(
  "release before invalidating on %s; no late events", async reason => {
    const f = fixture();
    const result = f.arm();
    f.line({ ready });
    expect(await result).toEqual(ready);
    f.edge("talk", true);
    if (reason === "exit") f.child.emit("exit");
    else if (reason === "read error") f.child.stdout.emit("error", Error("read failure"));
    else if (reason === "unknown route") f.edge("crew", true);
    else if (reason === "timeout") vi.advanceTimersByTime(60_000);
    else if (reason === "close") f.window.emit("close");
    else if (reason === "lock-screen") powerMonitor.emit("lock-screen");
    else if (reason === "disarm") f.invoke("lounge:disarm", { id });
    else f.owner.emit(reason);
    f.edge("talk", true);
    f.child.emit("exit");
    expect(f.owner.send.mock.calls.filter(([c]) => c === "lounge:key").map(([, e]) => e.direction))
      .toEqual(["down", "up", "lost"]);
    expect(f.child.kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a focus restriction enabled mid-hold releases PTT; no auto-resume or toggle suppression", async () => {
  const f = fixture();
  const result = f.arm();
  f.line({ ready });
  expect(await result).toEqual(ready);
  f.edge("talk", true);
  mocks.gate.mockReturnValue({ enabled: true });
  vi.advanceTimersByTime(300);
  f.edge("mute", true);
  mocks.gate.mockReturnValue({ enabled: false });
  f.edge("talk", true);
  expect(f.owner.send.mock.calls.map(([, e]) => [e.action, e.direction])).toEqual([
    ["talk", "down"], ["talk", "up"], ["mute", "down"],
  ]);
});
test("X11 also uses the portal; a configured focus gate requires a matching foreground app", async () => {
  const f = fixture();
  vi.stubEnv("XDG_SESSION_TYPE", "x11");
  vi.stubEnv("WAYLAND_DISPLAY", "");
  mocks.focus.mockReturnValue({ isWayland: false, processName: null, title: null });
  mocks.gate.mockReturnValue({ enabled: true, allowlistEntries: ["Game"] });
  const result = f.arm();
  f.line({ ready });
  expect(await result).toEqual(ready);
  f.edge("talk", true);
  f.edge("talk", false);
  expect(f.owner.send).not.toHaveBeenCalled();
  mocks.focus.mockReturnValue({ isWayland: false, processName: "Game", title: null });
  f.edge("talk", true);
  mocks.focus.mockReturnValue({ isWayland: false, processName: "Other", title: null });
  vi.advanceTimersByTime(300);
  expect(f.owner.send.mock.calls.map(([, e]) => e.direction)).toEqual(["down", "up"]);
});

test.each(["watch", "press"])("toggle after key-up: %s cancels without waiting for an allowed key", async reason => {
  const f = fixture();
  vi.stubEnv("XDG_SESSION_TYPE", "x11");
  vi.stubEnv("WAYLAND_DISPLAY", "");
  mocks.focus.mockReturnValue({ isWayland: false, processName: "Game", title: null });
  mocks.gate.mockReturnValue({ enabled: true, allowlistEntries: ["Game"] });
  const result = f.invoke("lounge:arm", { ...request, toggle: true });
  f.line({ ready });
  expect(await result).toEqual(ready);
  f.edge("talk", true);
  f.edge("talk", false);
  mocks.focus.mockReturnValue({ isWayland: false, processName: "Other", title: null });
  if (reason === "press") f.edge("talk", true);
  else vi.advanceTimersByTime(300);
  expect(f.owner.send.mock.calls.map(([,e]) => e.direction)).toEqual(["down", "up", "cancel"]);
  mocks.focus.mockReturnValue({ isWayland: false, processName: "Game", title: null });
  vi.advanceTimersByTime(500);
  expect(f.owner.send).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
  f.edge("talk", false);
  f.edge("talk", true);
  f.edge("talk", false);
  f.invoke("lounge:disarm", { id });
  expect(vi.getTimerCount()).toBe(0);
});

test("WAYLAND_DISPLAY alone cannot bypass the foreground restriction", async () => {
  const f = fixture();
  vi.stubEnv("XDG_SESSION_TYPE", "");
  vi.stubEnv("WAYLAND_DISPLAY", "fake-wayland");
  mocks.focus.mockReturnValue({ isWayland: false, processName: "Game", title: null });
  mocks.gate.mockReturnValue({ enabled: true, allowlistEntries: ["Game"] });
  expect(await f.arm()).toBeNull();
  expect(mocks.spawn).not.toHaveBeenCalled();
});
