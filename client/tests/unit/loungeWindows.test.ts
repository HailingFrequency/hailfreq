import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as windows from "../../src/main/stationWindows";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:os", () => ({ platform: () => "win32" }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("SystemRoot", "C:\\Windows");
  spawn.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("only chosen VKs; modifiers before key, release on modifier up, no restart until primary up", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  spawn.mockReturnValue(child);
  const emit = vi.fn(), lost = vi.fn();
  const labels = { talk: "Ctrl+Shift+V", mute: "F8", deafen: "Mouse4" };
  expect(windows).toHaveProperty("startLoungeWindows");
  const { ready, stop } = windows.startLoungeWindows(labels, emit, lost);
  const command = spawn.mock.lastCall![1].at(-1);
  expect(command).toContain(`::Run(${process.pid}, 86, 119, 5, 120)`);
  expect(command).not.toMatch(/SetWindowsHook|RegisterHotKey|Ctrl\+Shift/);
  const sample = (...masks: number[]) => child.stdout.emit("data", Buffer.from(masks));
  sample(25); // held at setup
  expect(await ready).toEqual(labels);
  sample(25, 0, 1, 25, 0); // modifiers after primary are not a fresh press
  expect(emit).not.toHaveBeenCalled();
  sample(24, 25, 25, 9, 25, 0, 2, 2, 4, 0);
  expect(emit.mock.calls).toEqual([
    ["talk", true], ["talk", false], ["mute", true], ["mute", false],
    ["deafen", true], ["deafen", false],
  ]);
  sample(128); // outside the shortcut sample format
  expect(lost).toHaveBeenCalledOnce();
  stop();
  expect(child.kill).toHaveBeenCalledOnce();
});
test("Ctrl+C is never bare C mute, nor do extra modifiers activate talk or deafen", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  spawn.mockReturnValue(child);
  const emit = vi.fn(), lost = vi.fn();
  const { ready, stop } = windows.startLoungeWindows({ talk: "Ctrl+V", mute: "C", deafen: "F8" }, emit, lost);
  const sample = (...masks: number[]) => child.stdout.emit("data", Buffer.from(masks));
  sample(0);
  await ready;
  for (const mod of [8, 16, 32, 64]) {
    sample(mod | 2, 2, 0, mod | 4, 4, 0);
    if (mod !== 8) sample(mod | 9, 9, 0);
  }
  expect(lost).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  sample(2, 0, 9, 25, 9, 0);
  expect(emit.mock.calls).toEqual([["mute", true], ["mute", false], ["talk", true], ["talk", false]]);
  stop();
});
test("unsupported or duplicate keys cannot start any poller", async () => {
  for (const binding of ["F25", "Numpad10", "Mouse3", "Ctrl+Ctrl+V", "Shift+Ctrl+V", "Super+V", "Ctrl+", "F8; exit", "Portal", "Ctrl+Alt+Shift+V"]) {
    const { ready } = windows.startLoungeWindows({ talk: binding, mute: "Ctrl+Alt+Shift+V" }, vi.fn(), vi.fn());
    await expect(ready).rejects.toThrow("unavailable");
  }
  expect(spawn).not.toHaveBeenCalled();
});
test("all supported primary keys resolve as ordered Ctrl+Alt+Shift chords", async () => {
  const keys = [
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "Space", "Mouse4", "Mouse5",
    ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`),
    ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  ];
  for (const key of keys) {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
    spawn.mockReturnValueOnce(child);
    const emit = vi.fn();
    const labels = { deafen: `Ctrl+Alt+Shift+${key}` };
    const { ready, stop } = windows.startLoungeWindows(labels, emit, vi.fn());
    child.stdout.emit("data", Buffer.of(0));
    expect(await ready).toEqual(labels);
    child.stdout.emit("data", Buffer.of(56, 60, 60, 0));
    expect(emit.mock.calls).toEqual([["deafen", true], ["deafen", false]]);
    stop();
  }
});

test("shared primary never changes action on modifier release and a stalled helper is lost", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  spawn.mockReturnValue(child);
  const emit = vi.fn(), lost = vi.fn();
  const labels = { talk: "V", mute: "Ctrl+V" };
  const { ready } = windows.startLoungeWindows(labels, emit, lost);
  child.stdout.emit("data", Buffer.of(0));
  expect(await ready).toEqual(labels);
  child.stdout.emit("data", Buffer.of(8, 11, 3, 0, 3));
  expect(emit.mock.calls).toEqual([["mute", true], ["mute", false], ["talk", true]]);
  vi.advanceTimersByTime(2_000);
  expect(lost).toHaveBeenCalledOnce();
  expect(child.kill).toHaveBeenCalledOnce();
});
