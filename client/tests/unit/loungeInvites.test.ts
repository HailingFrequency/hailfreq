import { afterEach, expect, it, vi } from "vitest";
import { voiceAccessTargets } from "../../src/renderer/matrix/loungeSetup";
import { setup, recipient } from "./loungeInviteFixture";

afterEach(() => vi.useRealTimers());
const limit = { httpStatus: 429, errcode: "M_LIMIT_EXCEEDED", data: { retry_after_ms: 318000 } };
it("keeps earlier successes, waits the full long Synapse hint, then resumes just missing rooms", async () => {
  vi.useFakeTimers();
  const { send, invite, membership, progress, calls } = setup();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(limit);
  const result = send().catch(() => "failed");
  await vi.advanceTimersByTimeAsync(317999);
  expect(calls()).toEqual(["!net", "!text"]);
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ room: "!net", state: "sent" }));
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ room: "!text", state: "waiting" }));
  membership.set("!main", "invite");
  await vi.advanceTimersByTimeAsync(1001);
  expect(await result).toBeUndefined();
  expect(calls()).toEqual(["!net", "!text", "!text", "!second"]);
});
it.each([
  ["HTTP 429", { httpStatus: 429, getRetryAfterMs: (): number => 9000 }],
  ["Matrix code", { errcode: "M_LIMIT_EXCEEDED", data: { retry_after_ms: 9000 } }],
  ["longer SDK hint", { ...limit, data: { retry_after_ms: 1 }, getRetryAfterMs: (): number => 9000 }],
  ["longer body hint", { ...limit, data: { retry_after_ms: 9000 }, getRetryAfterMs: (): number => 8000 }],
])("respects %s and skips the rejected target if membership synced", async (_, error) => {
  vi.useFakeTimers();
  const { send, invite, calls, membership } = setup();
  invite.mockRejectedValueOnce(error);
  const result = send().catch(() => "failed");
  await vi.advanceTimersByTimeAsync(8999);
  expect(calls()).toEqual(["!net"]);
  membership.set("!net", "join");
  await vi.advanceTimersByTimeAsync(1001);
  expect(await result).toBeUndefined();
  expect(calls()).toEqual(["!net", "!text", "!main", "!second"]);
});
it.each([
  new Error("timeout"), { httpStatus: 503 }, { httpStatus: 403, errcode: "M_LIMIT_EXCEEDED" },
  { httpStatus: 429, errcode: "M_FORBIDDEN" },
  { ...limit, data: { retry_after_ms: -10 } }, { ...limit, data: { retry_after_ms: 3600000 } },
  { ...limit, getRetryAfterMs: (): number => { throw Error(); } },
])("does not replay ambiguous, denied or unsafe waits (%#)", async error => {
  vi.useFakeTimers();
  const { send, invite, calls } = setup();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(error);
  const result = send().catch(() => "failed");
  await vi.runAllTimersAsync();
  expect(await result).toBe("failed");
  expect(calls()).toEqual(["!net", "!text"]);
});
it("bounds the cumulative wait across repeated long per-user limits", async () => {
  vi.useFakeTimers();
  const { send, invite, progress, calls } = setup();
  invite.mockRejectedValue(limit);
  const result = send().catch(() => "stopped");
  await vi.runAllTimersAsync();
  expect(await result).toBe("stopped");
  expect(calls()).toHaveLength(3);
  expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ state: "limited" }));
});
it("stops repeated rejections rather than retrying indefinitely", async () => {
  vi.useFakeTimers();
  const { send, invite, progress, calls } = setup();
  invite.mockRejectedValue({ httpStatus: 429 });
  const result = send().catch(() => "failed");
  await vi.runAllTimersAsync();
  expect(await result).toBe("failed");
  expect(calls().length).toBeLessThanOrEqual(7);
  expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ state: "limited" }));
});
it.each(["account", "device", "permission", "ban", "route", "withdrawal"])(
  "rechecks the whole review before resuming after a change to %s", async reason => {
    vi.useFakeTimers();
    const { send, invite, calls, actor, blocked, membership, types } = setup();
    membership.set("!second", "invite");
    invite.mockRejectedValueOnce(limit);
    const result = send().catch(() => "stopped");
    await vi.advanceTimersByTimeAsync(1000);
    if (reason === "account") actor.id = "@new:hf.test";
    if (reason === "device") actor.device = "two";
    if (reason === "permission") blocked.add("!main");
    if (reason === "ban") membership.set("!main", "ban");
    if (reason === "route") types.set("!main", "voice-room");
    if (reason === "withdrawal") membership.set("!second", "leave");
    await vi.runAllTimersAsync();
    expect(await result).toBe("stopped");
    expect(calls()).toEqual(["!net"]);
  },
);
it.each([undefined, "leave", "invite", "join"])(
  "stops when a new leave replaces %s between retry checkpoints", async initial => {
    vi.useFakeTimers();
    const { send, invite, calls, setMember, progress } = setup();
    if (initial) setMember("!net", initial, "$before");
    const skipped = initial === "invite" || initial === "join";
    if (!skipped) invite.mockResolvedValueOnce({});
    invite.mockRejectedValueOnce(limit);
    const result = send().catch(() => "stopped");
    await vi.advanceTimersByTimeAsync(1000);
    const expected = skipped ? ["!text"] : ["!net", "!text"];
    expect(calls()).toEqual(expected);
    // No intermediate callbacks: the checkpoint sees only the final event.
    if (!skipped) setMember("!net", "invite", "$pending");
    setMember("!net", "leave", "$declined");
    await vi.runAllTimersAsync();
    expect(calls()).toEqual(expected);
    expect(await result).toBe("stopped");
    expect(progress).toHaveBeenLastCalledWith({ room: "!net", state: "withdrawn" });
  },
);
it("allows a reviewed old leave to stay unchanged while a successful POST awaits sync", async () => {
  vi.useFakeTimers();
  const { send, invite, calls, sync } = setup();
  sync("!net", "leave", "$before");
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(limit);
  const result = send();
  await vi.runAllTimersAsync();
  await result;
  expect(calls()).toEqual(["!net", "!text", "!text", "!main", "!second"]);
});
it("aborts an outstanding wait immediately on close", async () => {
  vi.useFakeTimers();
  const { send, invite, calls, controller, listeners } = setup();
  invite.mockRejectedValueOnce(limit);
  const result = send().catch(() => "stopped");
  await vi.advanceTimersByTimeAsync(1000);
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toBe("stopped");
  expect(listeners()).toBe(0);
  expect(calls()).toEqual(["!net"]);
});
it("does not start a wait or another send if closed during an invite", async () => {
  vi.useFakeTimers();
  const { send, invite, calls, controller, progress } = setup();
  invite.mockRejectedValueOnce(limit);
  const result = send().catch(() => "stopped");
  controller.abort();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toBe("stopped");
  expect(calls()).toEqual(["!net"]);
  expect(progress).toHaveBeenCalledTimes(1);
});
it("only includes the parent and actual independent voice routes on a manual refresh", () => {
  const { client, net, membership, rooms, types } = setup();
  for (const id of [net.id, ...rooms]) membership.set(id, "join");
  expect(voiceAccessTargets(client, net, recipient, rooms)).toEqual(["!net", "!second"]);
  types.set("!second", "voice");
  expect(() => voiceAccessTargets(client, net, recipient, rooms)).toThrow();
});
it("stops on logout even if the SDK still holds a user ID and cached rooms", async () => {
  vi.useFakeTimers();
  const { client, send, calls, invite } = setup();
  let signedIn = true;
  Object.assign(client, { isLoggedIn: () => signedIn });
  invite.mockRejectedValueOnce(limit);
  const result = send().catch(() => "stopped");
  await vi.advanceTimersByTimeAsync(10);
  signedIn = false;
  await vi.runAllTimersAsync();
  expect(await result).toBe("stopped");
  expect(calls()).toEqual(["!net"]);
});
it("does not queue a retry when permissions changed during the request", async () => {
  vi.useFakeTimers();
  const { send, calls, blocked, invite } = setup();
  invite.mockRejectedValueOnce(limit);
  const result = send().catch(() => "stopped");
  blocked.add("!net");
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toBe("stopped");
  expect(calls()).toEqual(["!net"]);
});
it("backs off on repeated explicit throttle responses with no timing hint", async () => {
  vi.useFakeTimers();
  const { send, invite, calls } = setup();
  const rejection = { httpStatus: 429 };
  invite.mockRejectedValueOnce(rejection).mockRejectedValueOnce(rejection);
  const result = send();
  await vi.advanceTimersByTimeAsync(4999);
  expect(calls()).toEqual(["!net"]);
  await vi.advanceTimersByTimeAsync(10000);
  expect(calls()).toEqual(["!net", "!net"]);
  await vi.runAllTimersAsync();
  await result;
});
