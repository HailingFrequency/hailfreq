import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LoungeInvite } from "../../src/renderer/components/LoungeInvite";
import { joinedVoice } from "./manualVoiceFixture";
import { setup, recipient } from "./loungeInviteFixture";

// Drive React handlers and async updates in the Node-only unit harness.
const hooks = vi.hoisted(() => ({ slots: [] as any[], index: 0, rendering: false, writes: vi.fn() }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: any) => {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[i], (next: any) => {
      hooks.writes();
      hooks.slots[i] = typeof next === "function" ? next(hooks.slots[i]) : next;
    }];
  },
  useRef: (current: unknown) => hooks.slots[hooks.index++] ??= { current },
  useEffect: () => {}, useMemo: (compute: () => unknown) => compute(),
  useLayoutEffect(effect: () => void | (() => void), deps: unknown[]) {
    if (!hooks.rendering) return; // Skip the nested dialog's DOM effects.
    const i = hooks.index++;
    const last = hooks.slots[i];
    if (last && deps.every((d, j) => Object.is(d, last.deps[j]))) return;
    last?.cleanup?.();
    hooks.slots[i] = { deps, cleanup: effect() };
  },
}));
function unmount() {
  for (const slot of hooks.slots) slot?.cleanup?.();
  hooks.slots = [];
}
function draw() {
  const info = setup();
  const close = vi.fn();
  Object.assign(info.client, { getRooms: () => [], isLoggedIn: () => true });
  function render(connected = false) {
    hooks.index = 0;
    const props = { client: info.client, net: info.net, close, connected,
      idleForVoiceSetup: () => !connected, legacyVoiceVerified: () => true };
    const elements: any[] = [];
    function walk(node: any) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      elements.push(node.props);
      walk(node.props.children);
    }
    hooks.rendering = true;
    const dialog = LoungeInvite(props);
    hooks.rendering = false;
    walk(dialog);
    const html = renderToStaticMarkup(dialog);
    return {
      html,
      dialog: dialog.props,
      change: elements.find(p => p.change)?.change,
      button: (text: string) => elements.find(p => p.onClick && p.children === text),
      checkboxes: elements.filter(p => p.type === "checkbox"),
    };
  }
  render().change(recipient);
  function reopen() {
    unmount();
    render().change(recipient);
    return render();
  }
  return { ...info, render, close, reopen };
}
afterEach(() => { unmount(); vi.useRealTimers(); });
it("labels current and pending rooms, reports a partial send without replay or leaking errors", async () => {
  const { render, membership, calls, invite } = draw();
  membership.set("!net", "join");
  membership.set("!second", "invite");
  const before = render();
  expect(before.html).toContain("Joined");
  expect(before.html).toContain("Invitation pending");
  expect(before.checkboxes.map(c => [c.checked, c.disabled])).toEqual([[true,false],[true,true],[false,false]]);
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(Error("private server details"));
  await before.button(`Invite ${recipient}`).onClick();
  const { html } = render();
  expect(calls()).toEqual(["!text", "!main"]);
  expect(html).toContain("2 of 3");
  expect(html).toContain("1 joined · 0 pending · 1 sent awaiting sync · 1 unconfirmed");
  expect(html).not.toContain("rooms joined, pending or sent");
  expect(html).toContain("Browse channels");
  expect(html).toContain("Sent");
  expect(html).toContain("Not confirmed");
  expect(html).not.toContain("private server details");
});
it.each(["close", "account", "rooms", "escape"])("allows %s during a long wait and cancels automatic sending", async action => {
  vi.useFakeTimers();
  const { render, calls, invite, close } = draw();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce({ httpStatus: 429, data: { retry_after_ms: 320000 } });
  const pending = render().button(`Invite ${recipient}`).onClick();
  await vi.advanceTimersByTimeAsync(1);
  const view = render();
  expect(view.html).toContain("1 of 3");
  expect(view.html).toMatch(/resume automatically/i);
  expect(view.html).toContain("Rate limited");
  expect(view.dialog.busy).toBe(false);
  expect(view.button("Cancel").disabled).toBe(false);
  expect(view.checkboxes[0].disabled).toBe(false);
  expect(view.html).toContain("Clear selection");
  if (action === "close") view.button("Cancel").onClick();
  if (action === "escape") view.dialog.close();
  if (action === "account") view.change("");
  if (action === "rooms") view.checkboxes[0].onChange({ target: { checked: false } });
  await vi.runAllTimersAsync();
  await pending;
  expect(calls()).toEqual(["!net", "!text"]);
  expect(close).toHaveBeenCalledTimes(action === "close" || action === "escape" ? 1 : 0);
});
it.each([undefined, "leave", "invite", "join"])(
  "stops the cooldown and clears stale progress when a reviewed %s becomes a new leave", async initial => {
    vi.useFakeTimers();
    const { render, calls, sync, invite, close, listeners } = draw();
    if (initial) sync("!net", initial, "$before");
    const skipped = initial === "invite" || initial === "join";
    if (!skipped) invite.mockResolvedValueOnce({});
    invite.mockRejectedValueOnce({ httpStatus: 429, data: { retry_after_ms: 320000 } });
    const pending = render().button(`Invite ${recipient}`).onClick();
    await vi.advanceTimersByTimeAsync(1);
    expect(render().html).toContain("1 of 3");
    if (!skipped) {
      expect(render().html).toContain("Sent · awaiting sync");
      sync("!net", "invite", "$pending");
    }
    sync("!net", "leave", "$declined");
    await vi.advanceTimersByTimeAsync(1);
    const view = render();
    expect(view.html).not.toContain("Sent · awaiting sync");
    expect(view.html).toContain("0 of 3");
    expect(view.html).toMatch(/declined|withdrawn|left/i);
    expect(view.html).not.toMatch(/resume automatically/i);
    expect(view.button(`Invite ${recipient}`).disabled).toBe(true);
    expect(view.button("Cancel").disabled).toBe(false);
    expect(view.dialog.busy).toBe(false);
    await vi.runAllTimersAsync();
    await pending;
    expect(calls()).toEqual(skipped ? ["!text"] : ["!net", "!text"]);
    expect(listeners()).toBe(0);
    view.button("Cancel").onClick();
    expect(close).toHaveBeenCalledOnce();
  },
);
it("invalidates a sent receipt even if changing rooms stopped the wait before sync", async () => {
  vi.useFakeTimers();
  const { render, calls, sync, invite } = draw();
  sync("!net", "leave", "$before");
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce({ httpStatus: 429 });
  const pending = render().button(`Invite ${recipient}`).onClick();
  await vi.advanceTimersByTimeAsync(1);
  render().checkboxes[0].onChange({ target: { checked: false } });
  await pending;
  expect(render().html).toContain("1 of 2");
  sync("!net", "invite", "$pending");
  expect(render().html).toContain("Invitation pending");
  sync("!net", "leave", "$declined");
  const view = render();
  expect(view.html).toContain("0 of 2");
  expect(view.html).not.toContain("Sent · awaiting sync");
  expect(view.html).toMatch(/declined|withdrawn/i);
  expect(calls()).toEqual(["!net", "!text"]);
});
it("shows the wait limit instead of a username error and doesn't offer immediate retry", async () => {
  const { render, invite } = draw();
  invite.mockRejectedValueOnce({ httpStatus: 429, data: { retry_after_ms: 3600000 } });
  await render().button(`Invite ${recipient}`).onClick();
  const view = render();
  expect(view.html).toContain("Rate limited");
  expect(view.html).toMatch(/will not resume/i);
  expect(view.button(`Resume invitations for ${recipient}`).disabled).toBe(true);
});
it("does not replay a successful unsynced POST when changing rooms after a partial run", async () => {
  const { render, calls, invite } = draw();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(Error("unknown"));
  await render().button(`Invite ${recipient}`).onClick();
  const view = render();
  expect(view.button(`Invite ${recipient}`).disabled).toBe(true);
  view.checkboxes[0].onChange({ target: { checked: false } });
  await render().button(`Resume invitations for ${recipient}`).onClick();
  expect(calls()).toEqual(["!net", "!text", "!main"]);
});
it("shows a selected shared name with its exact account and distinguishes an unverified manual username", () => {
  const { render, client } = draw();
  Object.assign(client, { getRooms: () => [{
    getMyMembership: () => "join", getJoinedMembers: () => [{ userId: recipient, name: "River" }],
  }] });
  const selected = render();
  expect(selected.html).toContain("River");
  expect(selected.html).toContain(`Invite ${recipient}`);
  selected.change("another");
  const manual = render();
  expect(manual.html).toContain("Unverified");
  expect(manual.html).toContain("Invite @another:hf.test");
  manual.change("");
  expect(render().html).toContain(`aria-label="Select ${recipient}"`);
});
it("keeps the packaged manual voice flow separate from the invite batch", async () => {
  const f = draw();
  const { render, membership, invite, calls, client } = f;
  const sendEvent = vi.fn();
  render().checkboxes[2].onChange({ target: { checked: true } });
  await render().button(`Invite ${recipient}`).onClick();
  expect(invite).toHaveBeenCalledTimes(4);
  expect(render().html).toContain("Waiting for all invitations");
  expect(render().button("Finish voice setup").disabled).toBe(true);
  for (const room of calls()) membership.set(room, "join");
  joinedVoice(f);
  Object.assign(client, { sendEvent });
  expect(render(true).button("Finish voice setup").disabled).toBe(true);
  expect(sendEvent).not.toHaveBeenCalled();
  await render().button("Finish voice setup").onClick();
  expect(sendEvent.mock.calls.map(([room]) => room)).toEqual(["!net", "!second"]);
  expect(render().html).toContain("Voice access updated.");
  expect(render().button("Done").disabled).toBe(false);
});
it("can close during a slow POST and won't continue after its late success", async () => {
  const { render, calls, invite, close } = draw();
  let resolve!: (value: {}) => void;
  invite.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const running = render().button(`Invite ${recipient}`).onClick();
  const view = render();
  expect(view.dialog.busy).toBe(false);
  expect(view.button("Cancel").disabled).toBe(false);
  view.button("Cancel").onClick();
  resolve({});
  await running;
  expect(calls()).toEqual(["!net"]);
  expect(close).toHaveBeenCalledOnce();
});
it("counts down the full server wait and lets the inviter stop without closing", async () => {
  vi.useFakeTimers();
  const { render, invite, calls, close } = draw();
  invite.mockRejectedValueOnce({ httpStatus: 429, data: { retry_after_ms: 65000 } });
  const pending = render().button(`Invite ${recipient}`).onClick();
  await vi.advanceTimersByTimeAsync(250);
  expect(render().html).toContain("1m 05s");
  await vi.advanceTimersByTimeAsync(6000);
  expect(render().html).toContain("59s");
  render().button("Stop remaining").onClick();
  await pending;
  expect(close).not.toHaveBeenCalled();
  expect(render().html).toContain("will not resume");
  await vi.advanceTimersByTimeAsync(59000);
  expect(calls()).toEqual(["!net"]);
  expect(render().html).not.toContain("Rate limited");
});
it("keeps a cancelled cooldown on reopen, then resumes only reviewed, missing rooms by explicit click", async () => {
  vi.useFakeTimers();
  const { render, reopen, calls, invite } = draw();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce({ httpStatus: 429 });
  render().checkboxes[0].onChange({ target: { checked: false } });
  render().checkboxes[2].onChange({ target: { checked: true } });
  const pending = render().button(`Invite ${recipient}`).onClick();
  await vi.advanceTimersByTimeAsync(1);
  render().button("Cancel").onClick();
  await pending;
  const view = reopen();
  expect(view.html).toContain("Rate limited");
  expect(view.html).toContain("Sent · awaiting sync");
  expect(view.html).toContain("Review the checked rooms");
  expect(view.html).toContain("only missing invitations");
  expect(view.checkboxes.map(c => c.checked)).toEqual([false, true, true]);
  expect(view.button(`Resume invitations for ${recipient}`).disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls()).toEqual(["!net", "!main"]);
  await render().button(`Resume invitations for ${recipient}`).onClick();
  expect(calls()).toEqual(["!net", "!main", "!main", "!second"]);
});
it.each(["stopped", "closed", "unmounted", "reopened"])("retains a late throttle when %s without restarting the queue", async mode => {
  vi.useFakeTimers();
  const { render, reopen, calls, invite, listeners } = draw();
  let reject!: (error: unknown) => void;
  invite.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const first = render().button(`Invite ${recipient}`);
  const pending = first.onClick();
  render().button("Stop remaining").onClick();
  expect(render().button(`Invite ${recipient}`).disabled).toBe(true);
  if (mode === "closed") render().dialog.close();
  if (mode === "unmounted") unmount();
  if (mode === "reopened") reopen();
  await vi.advanceTimersByTimeAsync(9000);
  hooks.writes.mockClear();
  reject({ httpStatus: 429, data: { retry_after_ms: 6000 } });
  await pending;
  const closed = mode === "closed" || mode === "unmounted";
  if (closed) await first.onClick(); // A stale handler must not write to the dismissed dialog.
  expect(hooks.writes).toHaveBeenCalledTimes(closed ? 0 : 1);
  expect(listeners()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  const view = closed ? reopen() : render();
  expect(view.html).toContain("will not resume automatically");
  const resume = `Resume invitations for ${recipient}`;
  await vi.advanceTimersByTimeAsync(6249);
  expect(render().button(resume).disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls()).toEqual(["!net"]);
  await render().button(resume).onClick();
  expect(calls()).toEqual(["!net", "!net", "!text", "!main"]);
});
async function replaceStoppedBatch() {
  vi.useFakeTimers();
  const f = draw();
  const { render, calls, invite } = f;
  let rejectText!: (error: unknown) => void;
  let confirmMain!: (value: {}) => void;
  let rejectMain!: (error: unknown) => void;
  invite.mockResolvedValueOnce({})
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectText = reject; }))
    .mockImplementationOnce(() => new Promise((resolve, reject) => { confirmMain = resolve; rejectMain = reject; }));
  render().checkboxes[2].onChange({ target: { checked: true } });
  const original = render().button(`Invite ${recipient}`).onClick();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toEqual(["!net", "!text"]);
  render().button("Stop remaining").onClick();
  render().checkboxes[0].onChange({ target: { checked: false } });
  const resume = `Resume invitations for ${recipient}`;
  const replacement = render().button(resume).onClick();
  expect(calls()).toEqual(["!net", "!text", "!main"]);
  async function throttleText() {
    rejectText({ httpStatus: 429, data: { retry_after_ms: 6000 } });
    await original;
    expect(render().html).toContain("Rate limited");
    expect(render().html).not.toContain("will resume automatically");
  }
  return { ...f, resume, replacement, confirmMain, rejectMain, throttleText };
}
it("stops a replacement batch before its next POST when a stopped room reports a late 429", async () => {
  const { render, calls, resume, replacement, confirmMain, throttleText } = await replaceStoppedBatch();
  await throttleText();
  confirmMain({});
  await replacement;
  expect(calls()).toEqual(["!net", "!text", "!main"]);
  const paused = render();
  expect(paused.html).toContain("2 sent awaiting sync · 1 not invited");
  expect(paused.html).not.toContain("Not confirmed");
  expect(paused.html).toContain("will not resume automatically");
  await vi.advanceTimersByTimeAsync(6249);
  expect(render().button(resume).disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(render().button(resume).disabled).toBe(false);
  await render().button(resume).onClick();
  expect(calls()).toEqual(["!net", "!text", "!main", "!second"]);
});
it("checks the longer shared cooldown before an automatic retry", async () => {
  const { render, calls, resume, replacement, rejectMain, throttleText, listeners } = await replaceStoppedBatch();
  rejectMain({ httpStatus: 429 });
  await vi.advanceTimersByTimeAsync(0);
  expect(render().html).toContain("will resume automatically");
  await throttleText();
  await vi.advanceTimersByTimeAsync(5000);
  await replacement;
  expect(calls()).toEqual(["!net", "!text", "!main"]);
  expect(listeners()).toBe(0);
  expect(render().html).not.toContain("Not confirmed");
  expect(render().button(resume).disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(1250);
  await render().button(resume).onClick();
  expect(calls()).toEqual(["!net", "!text", "!main", "!main", "!second"]);
});
it("continues if the late cooldown has already expired before the next POST", async () => {
  const { calls, replacement, confirmMain, throttleText } = await replaceStoppedBatch();
  await throttleText();
  await vi.advanceTimersByTimeAsync(6250);
  confirmMain({});
  await replacement;
  expect(calls()).toEqual(["!net", "!text", "!main", "!second"]);
});
it("reconciles a late access refusal after Stop, but waits for a new review", async () => {
  const { render, calls, invite } = draw();
  invite.mockRejectedValueOnce({ httpStatus: 403 });
  const pending = render().button(`Invite ${recipient}`).onClick();
  render().button("Stop remaining").onClick();
  await pending;
  expect(calls()).toEqual(["!net"]);
  expect(render().html).toContain("Refused");
  expect(render().button(`Resume invitations for ${recipient}`).disabled).toBe(false);
});
it("treats a cancelled in-flight POST as unconfirmed until membership sync on reopen", async () => {
  const { render, reopen, calls, invite, sync, actor } = draw();
  let resolve!: (value: {}) => void;
  invite.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const pending = render().button(`Invite ${recipient}`).onClick();
  render().button("Cancel").onClick();
  resolve({});
  await pending;
  const view = reopen();
  expect(view.html).toContain("Not confirmed");
  expect(view.html).toContain("Wait for sync");
  expect(view.button(`Invite ${recipient}`).disabled).toBe(true);
  await view.button(`Invite ${recipient}`).onClick();
  expect(calls()).toEqual(["!net"]);
  view.change("other");
  expect(render().html).not.toContain("Not confirmed");
  actor.device = "two";
  expect(reopen().html).not.toContain("Not confirmed");
  actor.device = "one";
  actor.id = "@different:hf.test";
  expect(reopen().html).not.toContain("Not confirmed");
  actor.id = "@me:hf.test";
  expect(reopen().html).toContain("Not confirmed");
  sync("!net", "invite", "$accepted");
  await render().button(`Resume invitations for ${recipient}`).onClick();
  expect(calls()).toEqual(["!net", "!text", "!main"]);
});
it.each(["join", "invite", "leave", undefined])(
  "blocks resume if a reviewed %s becomes a new leave after closing, even just before click", async initial => {
    vi.useFakeTimers();
    const { render, reopen, calls, invite, sync } = draw();
    if (initial) sync("!net", initial, "$old");
    invite.mockRejectedValueOnce({ httpStatus: 429 });
    const pending = render().button(`Invite ${recipient}`).onClick();
    await vi.advanceTimersByTimeAsync(1);
    render().dialog.close();
    await pending;
    await vi.advanceTimersByTimeAsync(5000);
    const before = reopen();
    sync("!net", "leave", "$declined");
    await before.button(`Resume invitations for ${recipient}`).onClick();
    expect(calls()).toHaveLength(1);
    expect(render().html).toContain("Declined, withdrawn or left");
  },
);
it("offers voice fallback directly when all selected rooms are already joined", () => {
  const { render, membership, calls } = draw();
  for (const room of ["!net", "!main", "!text"]) membership.set(room, "join");
  expect(render().button("Finish voice setup")?.disabled).toBe(false);
  expect(render(true).button("Finish voice setup").disabled).toBe(true);
  expect(render().button(`Invite ${recipient}`)).toBeUndefined();
  expect(calls()).toEqual([]);
});
it.each([
  { httpStatus: 403 }, { httpStatus: 403, errcode: "M_FORBIDDEN" },
  { httpStatus: 403, errcode: "M_UNKNOWN" }, { httpStatus: 401, errcode: "M_MISSING_TOKEN" },
  { errcode: "M_FORBIDDEN" }, { httpStatus: 404, errcode: "M_NOT_FOUND" },
])("allows reviewed retry after a refusal (%#) without repeating earlier sends", async error => {
  const { render, reopen, calls, invite, blocked } = draw();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(error);
  const original = render().button(`Invite ${recipient}`);
  await original.onClick();
  expect(render().html).toContain("Refused");
  expect(render().html).not.toContain("Not confirmed");
  await original.onClick();
  expect(calls()).toEqual(["!net", "!text"]);
  const review = reopen();
  expect(review.html).toContain("Check room access");
  const resume = review.button(`Resume invitations for ${recipient}`);
  expect(resume.disabled).toBe(false);
  blocked.add("!text");
  await resume.onClick();
  expect(calls()).toEqual(["!net", "!text"]);
  blocked.clear();
  await render().button(`Resume invitations for ${recipient}`).onClick();
  expect(calls()).toEqual(["!net", "!text", "!text", "!main"]);
});
it.each([
  { httpStatus: 408 }, { httpStatus: 503, errcode: "M_FORBIDDEN" },
  { httpStatus: 403, errcode: "M_LIMIT_EXCEEDED" }, { httpStatus: 429, errcode: "M_FORBIDDEN" },
])("keeps ambiguous or contradictory responses blocked (%#)", async error => {
  const { render, reopen, calls, invite } = draw();
  invite.mockRejectedValueOnce(error);
  await render().button(`Invite ${recipient}`).onClick();
  expect(reopen().button(`Invite ${recipient}`).disabled).toBe(true);
  expect(calls()).toEqual(["!net"]);
});
it("keeps an ambiguous server response blocked on reopen and on a stale click", async () => {
  const { render, reopen, calls, invite } = draw();
  invite.mockResolvedValueOnce({}).mockRejectedValueOnce(Error("timeout"));
  const first = render().button(`Invite ${recipient}`);
  await first.onClick();
  const view = reopen();
  expect(view.html).toContain("Uncheck optional rooms");
  expect(view.button(`Invite ${recipient}`).disabled).toBe(true);
  await first.onClick();
  expect(calls()).toEqual(["!net", "!text"]);
});
it("does not turn a displayed pending invitation into a new POST between review and submission", async () => {
  const { render, calls, sync } = draw();
  sync("!net", "invite", "$pending");
  const before = render();
  sync("!net", "leave", "$declined");
  await before.button(`Invite ${recipient}`).onClick();
  expect(calls()).toEqual([]);
  expect(render().html).toContain("Membership changed");
});
