import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import { watchLayout } from "../../src/renderer/matrix/layoutRefresh";
import { registration, RegistrationError } from "../../src/renderer/matrix/registration";

vi.mock("../../src/renderer/matrix/registration", async (original) => ({
  ...await original<typeof import("../../src/renderer/matrix/registration")>(),
  registration: vi.fn(),
}));
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

const info = {layouts:true, roleSidebar:true, mode:"approval", days:1, requireNote:false} as const;
const snapshot = { actor:"@member:test", revision:4, owner:false, enrolled:true,
  categories:[{id:"!joined:test", name:"Guild", rules:{}, channels:[]}],
  withheld:[], order:["!joined:test", "!open:test"], available:{actor:"@member:test",revision:4,
    categories:[{id:"!open:test", name:"Crew", channels:[]}]} };

async function advertised() {
  vi.useFakeTimers();
  const events = new EventEmitter();
  const client = Object.assign(events, {getSafeUserId: () => "@member:test"}) as unknown as MatrixClient;
  const server = {url:"https://guild.test", token: () => "fixture"};
  const read = vi.mocked(registration);
  read.mockResolvedValueOnce(info).mockResolvedValueOnce(snapshot);
  const publish = vi.fn(), invalidate = vi.fn();
  const status = vi.fn();
  const start = () => watchLayout(client, server, publish, invalidate, status);
  const stop = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({
    categories: snapshot.categories, listings: {available:snapshot.available, order:snapshot.order},
  }));
  expect(invalidate).not.toHaveBeenCalled();
  return { events, read, start, stop, publish, invalidate, status };
}

it.each([
  new RegistrationError("Busy", 429),
  new RegistrationError("Offline", "network"),
  Error("Malformed info"),
])("withdraws only offers when replacement capability discovery fails: %s", async error => {
  const { read, start, stop, publish, invalidate } = await advertised();
  stop();
  read.mockRejectedValueOnce(error);
  const again = start();
  expect(invalidate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(read.mock.calls.at(-1)?.[1]).toEqual({action:"info"});
  expect(invalidate).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
  again();
});

it.each([true, false])("withdraws offers on loss of sidebar support (layouts: %s)", async layouts => {
  const { read, start, stop, publish, invalidate } = await advertised();
  stop();
  read.mockResolvedValueOnce({ ...info, layouts, roleSidebar: false });
  if (layouts) read.mockRejectedValueOnce(Error("Legacy state unavailable"));
  const again = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(read.mock.calls.slice(2).map(([, req]) => req.action)).toEqual(
    layouts ? ["info", "layoutState"] : ["info"],
  );
  expect(invalidate).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
  again();
});

it("does not interrupt a join on successful restarts, polls or superseded info replies", async () => {
  const { read, start, stop, publish, invalidate } = await advertised();
  stop();
  read.mockRejectedValueOnce(new RegistrationError("Busy", 429))
    .mockResolvedValueOnce({ ...info, layouts: false })
    .mockResolvedValueOnce(info).mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot);
  // Stop both probes before their promise continuations run.
  start()();
  start()();
  const again = start();
  await vi.advanceTimersByTimeAsync(8000);
  expect(publish).toHaveBeenCalledTimes(3);
  expect(invalidate).not.toHaveBeenCalled();
  again();
});

it("backs off a throttled sidebar, including across hierarchy events and observer replacement, then does a full read", async () => {
  const { events, read, start, stop, publish, invalidate } = await advertised();
  read.mockRejectedValueOnce(new RegistrationError("Busy",429))
    .mockResolvedValueOnce(info).mockResolvedValueOnce(snapshot);
  await vi.advanceTimersByTimeAsync(8000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(invalidate).toHaveBeenCalledOnce();
  events.emit("Room.myMembership", {}, "leave", "join");
  await vi.advanceTimersByTimeAsync(2000);
  expect(read).toHaveBeenCalledTimes(3);
  stop();
  invalidate.mockClear();
  const again = start();
  expect(invalidate).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(57000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(read.mock.calls.filter(([, req]) => req.action === "layoutSidebar")).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(6500);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(read.mock.calls.at(-1)?.[1]).toEqual({action:"layoutSidebar"});
  again();
});

it("reports a delayed role grant across manual refresh and restores same-revision offers after cooldown", async () => {
  const { read, start, stop, publish, invalidate, status } = await advertised();
  const grant = { ...snapshot, available: { ...snapshot.available, categories: [
    ...snapshot.available.categories, { id: "!new:test", name: "New", channels: [] },
  ] }, order: [...snapshot.order, "!new:test"] };
  read.mockRejectedValueOnce(new RegistrationError("Busy", 429))
    .mockResolvedValueOnce(info).mockResolvedValueOnce(grant);
  await vi.advanceTimersByTimeAsync(8000);
  expect(invalidate).toHaveBeenCalledOnce();
  expect(status).toHaveBeenLastCalledWith("delayed");
  stop();
  status.mockClear();
  const again = start();
  await vi.advanceTimersByTimeAsync(59999);
  expect(status.mock.calls).toEqual([["delayed"]]);
  expect(read).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(5001);
  expect(read.mock.calls.at(-1)?.[1]).toEqual({action:"layoutSidebar"});
  expect(publish.mock.calls.at(-1)?.[0].listings.available).toEqual(grant.available);
  expect(status.mock.calls.slice(-2)).toEqual([["refreshing"], ["ready"]]);
  again();
});

it("retains the last revision across failed refresh and a manual watcher restart", async () => {
  const { read, stop, start, publish, invalidate, status } = await advertised();
  read.mockRejectedValueOnce(new RegistrationError("Offline", "network"))
    .mockResolvedValueOnce(info)
    .mockResolvedValueOnce({ ...snapshot, revision: 3, available: { ...snapshot.available, revision: 3 } })
    .mockResolvedValueOnce(snapshot);
  await vi.advanceTimersByTimeAsync(8000);
  expect(invalidate).toHaveBeenCalledOnce();
  stop();
  const again = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(status).toHaveBeenLastCalledWith("error");
  expect(publish).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(8000);
  expect(read.mock.calls.at(-1)?.[1]).toEqual({action:"layoutSidebar"});
  expect(status).toHaveBeenLastCalledWith("ready");
  expect(publish).toHaveBeenCalledTimes(2);
  again();
});

it("does not mark stale role data as recovered after a failed probe", async () => {
  const { read, stop, publish, status } = await advertised();
  read.mockRejectedValueOnce(new RegistrationError("Offline", "network"))
    .mockResolvedValueOnce({ ...snapshot, revision: 3, available: { ...snapshot.available, revision: 3 } })
    .mockResolvedValueOnce(snapshot);
  await vi.advanceTimersByTimeAsync(16000);
  expect(read.mock.calls.at(-1)?.[1]).toEqual({ action: "layoutSidebar" });
  expect(publish).toHaveBeenCalledOnce();
  expect(status).toHaveBeenLastCalledWith("error");
  await vi.advanceTimersByTimeAsync(8000);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(status).toHaveBeenLastCalledWith("ready");
  stop();
});
