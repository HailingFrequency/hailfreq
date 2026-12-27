import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StationKeys } from "../../src/main/stationKeys";
import { startWindows } from "../../src/main/stationWindows";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:os", () => ({ platform: () => "win32" }));

function fixture() {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  spawn.mockReturnValue(child);
  const emit = vi.fn(), lost = vi.fn();
  const start = (bindings: Parameters<typeof startWindows>[0]) => startWindows(bindings, emit, lost);
  const sample = (...masks: number[]) => child.stdout.emit("data", Buffer.from(masks));
  return { child, emit, lost, start, sample };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("SystemRoot", "C:\\Windows");
  spawn.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("setup waits for a live sample; successive masks produce only changed hold edges", async () => {
  const { start, child, sample, emit, lost } = fixture();
  const requested = { crew: "F13", orders: "Mouse5" };
  const { ready, stop } = start(requested);
  requested.crew = "F14";
  const setup = vi.fn();
  void ready.then(setup);
  child.emit("spawn");
  await Promise.resolve();
  expect(setup).not.toHaveBeenCalled();
  sample(0);
  expect(await ready).toEqual({ crew: "F13", orders: "Mouse5" });
  sample(1, 1, 3, 2);
  sample(2, 0, 0);
  expect(emit.mock.calls).toEqual([["crew", true], ["orders", true], ["crew", false], ["orders", false]]);
  stop();
  expect(child.kill).toHaveBeenCalledOnce();
  expect(lost).not.toHaveBeenCalled();
});

test.each([
  { first: 1, second: 2, from: "crew", to: "orders" },
  { first: 2, second: 1, from: "orders", to: "crew" },
])("a sampled $from → $to switch requires all keys up before a fresh press", async ({ first, second, from, to }) => {
  const { sample, emit } = fixture();
  const owner = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false });
  const events = () => owner.send.mock.calls.map(([, event]) => [event.route, event.direction]);
  const keys = new StationKeys();
  const labels = { crew: "F13", orders: "F14" };
  const ready = keys.arm(owner as unknown as WebContents, "test", (edge, lost) => {
    emit.mockImplementation(edge);
    return startWindows(labels, emit, lost);
  }, () => true);
  sample(0);
  expect(await ready).toEqual(labels);
  sample(first, second);
  expect(events()).toEqual([[from, "down"], [from, "up"]]);
  expect(emit.mock.calls).toEqual([[from, true], [from, false]]);
  sample(second, second, 3, second, 0);
  expect(emit.mock.calls).toEqual([[from, true], [from, false]]);
  sample(second, second, 0);
  expect(events()).toEqual([[from, "down"], [from, "up"], [to, "down"], [to, "up"]]);
  expect(emit.mock.calls).toEqual([[from, true], [from, false], [to, true], [to, false]]);
  keys.cancel();
});

test("only the requested VKs reach the system helper, never a generic input hook", async () => {
  for (let i = 1; i <= 24; i++) {
    const { start, sample } = fixture();
    const label = `F${i}`;
    const { ready, stop } = start({ orders: label });
    const [file, args, options] = spawn.mock.lastCall!;
    expect(file).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(options.stdio).toEqual(["ignore", "pipe", "ignore"]);
    expect(args.at(-1)).toContain(`::Run(${process.pid}, 0, ${0x6f + i})`);
    expect(args.at(-1)).not.toMatch(/SetWindowsHook|RegisterHotKey/);
    sample(0);
    expect(await ready).toEqual({ orders: label });
    stop();
  }
  const { start, sample } = fixture();
  const { ready, stop } = start({ crew: "Mouse4", orders: "Mouse5" });
  expect(spawn.mock.lastCall![1].at(-1)).toContain(`::Run(${process.pid}, 5, 6)`);
  sample(0);
  await ready;
  stop();
});

test("unassigned, invalid and conflicting bindings cannot launch the helper", async () => {
  const { start } = fixture();
  for (const bindings of [{}, { crew: "F1", orders: "F1" }, { crew: "F1", extra: "F2" },
    ...["", "f1", "F01", "F0", "F25", "Mouse3", "Mouse6", "a", "F1\n", "F1; exit"].map(orders => ({ orders }))]) {
    const { ready } = start(bindings);
    expect(spawn).not.toHaveBeenCalled();
    await expect(ready).rejects.toThrow("unavailable");
  }
});

test.each(["error", "exit", "close", "stdout error", "end", "stop", "cancel", "timeout"])(
  "rejects incomplete setup on %s, ignoring late samples and keeping diagnostics private", async failure => {
    const { start, child, sample, emit, lost } = fixture();
    const { ready, stop } = start({ crew: "Mouse4" });
    if (failure === "timeout") vi.advanceTimersByTime(10_000);
    else if (failure === "stop") stop();
    else if (failure === "cancel") { stop(); child.emit("exit"); }
    else if (failure === "end") child.stdout.emit("end");
    else if (failure === "stdout error") child.stdout.emit("error", new Error("private"));
    else child.emit(failure, new Error("private"));
    sample(0, 1);
    await expect(ready).rejects.toThrow(/^Windows shortcuts unavailable$/);
    stop();
    expect(emit).not.toHaveBeenCalled();
    expect(lost).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a synchronous spawn failure also rejects ready without diagnostic detail", async () => {
  const { start } = fixture();
  spawn.mockImplementationOnce(() => { throw new Error("private"); });
  const { ready, stop } = start({ crew: "F1" });
  await expect(ready).rejects.toThrow(/^Windows shortcuts unavailable$/);
  stop();
});

test.each(["exit", "error", "stdout close", "invalid", "stall"])(
  "after setup, %s reports loss once and permanently stops listening", async failure => {
    const { start, child, sample, emit, lost } = fixture();
    const { ready, stop } = start({ orders: "Mouse4" });
    sample(0);
    await ready;
    sample(2);
    vi.advanceTimersByTime(1_000);
    sample(2);
    vi.advanceTimersByTime(1_000);
    expect(lost).not.toHaveBeenCalled();
    if (failure === "stall") vi.advanceTimersByTime(2_000);
    else if (failure === "invalid") sample(1); // unassigned crew
    else if (failure === "stdout close") child.stdout.emit("close");
    else child.emit(failure);
    expect(lost).toHaveBeenCalledOnce();
    child.emit("close");
    child.stdout.emit("error", new Error("private"));
    sample(0, 2);
    stop();
    expect(lost).toHaveBeenCalledOnce();
    expect(emit.mock.calls).toEqual([["orders", true]]);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("rejects malformed initial samples instead of treating arbitrary stdout as readiness", async () => {
  const { start, sample } = fixture();
  const { ready } = start({ crew: "F1", orders: "F2" });
  sample(0xff);
  await expect(ready).rejects.toThrow("unavailable");
});

test("a key already held at setup must go up before it can transmit", async () => {
  const { start, sample, emit } = fixture();
  const { ready, stop } = start({ crew: "F1", orders: "F24" });
  sample(1);
  await ready;
  sample(1, 3, 1, 0, 1, 0);
  expect(emit.mock.calls).toEqual([["orders", true], ["orders", false], ["crew", true], ["crew", false]]);
  stop();
});

test("stop inside an edge callback discards simultaneous and buffered events", async () => {
  const { start, sample, child, emit, lost } = fixture();
  const { ready, stop } = start({ crew: "F1", orders: "F24" });
  sample(0);
  await ready;
  emit.mockImplementationOnce(stop);
  sample(3, 0);
  child.emit("exit");
  expect(emit.mock.calls).toEqual([["crew", true]]);
  expect(lost).not.toHaveBeenCalled();
});

test("coalesced startup samples establish a baseline, never a pre-ready press", async () => {
  const { start, sample, emit } = fixture();
  const { ready, stop } = start({ orders: "F2" });
  sample(0, 2);
  await ready;
  sample(2, 0);
  expect(emit).not.toHaveBeenCalled();
  sample(2, 0);
  expect(emit.mock.calls).toEqual([["orders", true], ["orders", false]]);
  stop();
});
