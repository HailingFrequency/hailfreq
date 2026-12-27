import { test, expect, vi, afterEach } from "vitest";
import { StationKeys, validBindings } from "../../src/main/stationKeys";
import { EventEmitter } from "node:events";

function fixture() {
  const owner = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  });
  const stop = vi.fn();
  const labels = { crew: "F13", orders: "F14" };
  const backend = { stop, ready: Promise.resolve(labels) };
  const start = vi.fn((_edge: any, _lost: any) => backend);
  const keys = new StationKeys();
  const arm = () => keys.arm(owner as any, "test", start, () => true);
  const edge = (route: string, down: boolean) =>
    start.mock.calls[0][0](route, down);
  const events = () =>
    owner.send.mock.calls.map(([, e]) => [e.id, e.route, e.direction]);
  return { owner, stop, keys, backend, arm, edge, events, start, labels };
}
afterEach(() => vi.useRealTimers());

test("a second held key cannot take over when the owner releases, even on auto-repeat", async () => {
  const f = fixture();
  expect(await f.arm()).toEqual(f.labels);
  f.edge("crew", true);
  f.edge("crew", true);
  f.edge("orders", true);
  f.edge("crew", false);
  f.edge("orders", true);
  f.edge("orders", false);
  expect(f.events()).toEqual([
    ["test", "crew", "down"],
    ["test", "crew", "up"],
  ]);
  f.edge("orders", true);
  f.edge("orders", false);
  expect(f.events().slice(2)).toEqual([
    ["test", "orders", "down"],
    ["test", "orders", "up"],
  ]);
  f.keys.cancel();
  expect(f.stop).toHaveBeenCalledOnce();
});
test.each([
  "lost",
  "destroyed",
  "render-process-gone",
  "did-start-navigation",
  "timeout",
])("releases on %s and ignores stale edges", async (reason) => {
  vi.useFakeTimers();
  const f = fixture();
  await f.arm();
  f.edge("orders", true);
  if (reason === "lost") f.start.mock.calls[0][1]();
  else if (reason === "timeout") vi.advanceTimersByTime(60000);
  else f.owner.emit(reason);
  f.edge("crew", true);
  expect(f.stop).toHaveBeenCalledOnce();
  expect(f.events()).toEqual([
    ["test", "orders", "down"],
    ["test", "orders", "up"],
    ["test", undefined, "lost"],
  ]);
});
test("pending registration cannot transmit or outlive cancellation", async () => {
  const f = fixture();
  const result = f.arm();
  f.edge("crew", true);
  f.keys.cancel();
  expect(await result).toBeNull();
  expect(f.events()).toEqual([["test", undefined, "lost"]]);
});
test("denied shortcut setup cleans up, without falling back", async () => {
  const f = fixture();
  f.backend.ready = Promise.reject(Error("cancelled"));
  expect(await f.arm()).toBeNull();
  expect(f.stop).toHaveBeenCalledOnce();
});
test("focus gate closes during hold, no auto-resume", async () => {
  vi.useFakeTimers();
  const f = fixture();
  let allowed = true;
  await f.keys.arm(f.owner as any, "test", f.start, () => allowed);
  f.edge("crew", true);
  allowed = false;
  vi.advanceTimersByTime(500);
  allowed = true;
  f.edge("crew", true);
  expect(f.events()).toEqual([
    ["test", "crew", "down"],
    ["test", "crew", "up"],
  ]);
  f.keys.cancel();
});
test("only explicit, distinct, platform-appropriate bindings cross IPC", () => {
  expect(validBindings("linux", { crew: "portal", orders: "portal" })).toBe(
    true,
  );
  expect(validBindings("win32", { orders: "Mouse4", crew: "F24" })).toBe(true);
  for (const b of [
    {},
    null,
    { crew: "F25" },
    { crew: "F1", orders: "F1" },
    { crew: "A" },
    { crew: "portal" },
    { foo: "F1" },
    ["F2"],
  ])
    expect(validBindings("win32", b)).toBe(false);
  expect(validBindings("linux", { orders: "F1" })).toBe(false);
  expect(validBindings("darwin", { crew: "F1" })).toBe(false);
});
