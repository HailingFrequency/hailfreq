import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RegistrationQueue, type QueuePage } from "../../src/renderer/components/RegistrationQueue";

// Drive the badge effect in Node, with the real registration client and a fake clock.
const hooks = vi.hoisted(() => ({
  state: [] as unknown[],
  index: 0,
  effect: undefined as undefined | (() => () => void),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const index = hooks.index++;
    if (!(index in hooks.state)) hooks.state[index] = initial;
    return [hooks.state[index], (value: unknown) => {
      hooks.state[index] = typeof value === "function" ? value(hooks.state[index]) : value;
    }];
  },
  useEffect(effect: () => () => void) { hooks.effect = effect; },
}));

const server = { url: "https://guild.test", token: () => "exercise" };
const send = vi.fn<typeof fetch>();
let cleanup: (() => void) | undefined;
function render(open = false, settings?: Parameters<typeof RegistrationQueue>[0]["settings"]) {
  hooks.index = 0;
  return RegistrationQueue({ server, open, setOpen: () => {}, settings });
}
const badge = () => renderToStaticMarkup(render());

function shortcut(page: QueuePage) {
  let show: ((target: QueuePage) => void) | undefined;
  render(false, (open) => { show = open; return null; });
  show!(page);
}

it.each([["history", "Registration history"], ["links", "Invite links"]] as const)(
  "opens the requested %s view after confirming queue access", async (page, title) => {
    send.mockResolvedValueOnce(Response.json({ pending: 0 }))
      .mockResolvedValueOnce(Response.json({ requests: [], audit: [] }));
    await mount();
    shortcut(page);
    await vi.advanceTimersByTimeAsync(0);
    expect(renderToStaticMarkup(render(true))).toContain(`aria-label="${title}"`);
  },
);

it("only offers settings an invitation shortcut after count and rechecks the queue before opening links", async () => {
  send.mockResolvedValueOnce(Response.json({ pending: 0 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const settings = vi.fn(() => null);
  render(false, settings);
  expect(settings).toHaveBeenCalledWith(undefined);
  await mount();
  shortcut("links");
  await vi.advanceTimersByTimeAsync(0);
  expect(renderToStaticMarkup(render(true))).toContain("Server administrator access required.");
  expect(badge()).toBe("");
});
async function mount() {
  render();
  cleanup = hooks.effect!();
  await vi.advanceTimersByTimeAsync(0);
}
beforeEach(() => {
  hooks.state = [];
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("fetch", send.mockReset());
});
afterEach(() => {
  cleanup?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the administrator's Requests button through an outage and resumes counts", async () => {
  send.mockResolvedValueOnce(Response.json({ pending: 2 }))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(Response.json({ pending: 3 }));
  await mount();
  expect(badge()).toContain("Registration requests (2)");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(badge()).toContain("Registration requests (count unavailable)");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(badge()).toContain("Registration requests (3)");
});

it.each([new TypeError("disconnected"), new DOMException("timeout", "TimeoutError")])(
  "retries a 200 response whose body stream fails: %s", async (error) => {
    const interrupted = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.error(error); },
    }));
    send.mockResolvedValueOnce(Response.json({ pending: 2 }))
      .mockResolvedValueOnce(interrupted)
      .mockResolvedValueOnce(Response.json({ pending: 4 }));
    await mount();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(badge()).toContain("Registration requests (count unavailable)");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(badge()).toContain("Registration requests (4)");
  },
);

it("does not retry a complete but invalid JSON response", async () => {
  send.mockResolvedValueOnce(Response.json({ pending: 2 }))
    .mockResolvedValueOnce(new Response("not JSON"));
  await mount();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(badge()).toBe("");
  expect(send).toHaveBeenCalledTimes(2);
});

it("backs off even on initial failure, caps delays and resets after recovery", async () => {
  for (const status of [429, 503, 408, 502, 500]) {
    send.mockResolvedValueOnce(new Response(null, { status }));
  }
  send.mockResolvedValueOnce(Response.json({ pending: 0 }))
    .mockResolvedValueOnce(Response.json({ pending: 1 }));
  await mount();
  for (const seconds of [60, 120, 240, 300, 300]) {
    const calls = send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(send).toHaveBeenCalledTimes(calls);
    expect(badge()).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(calls + 1);
  }
  expect(badge()).toContain("Registration requests (0)");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(badge()).toContain("Registration requests (1)");
});

it.each([401, 403, 404, 405])("hides the badge and stops polling on HTTP %i", async (status) => {
  send.mockResolvedValueOnce(Response.json({ pending: 1 }))
    .mockResolvedValueOnce(new Response(null, { status }));
  await mount();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(badge()).toBe("");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(send).toHaveBeenCalledTimes(2);
});

it("removes the prior count immediately if opening the queue reveals lost access", async () => {
  send.mockResolvedValueOnce(Response.json({ pending: 7 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  await mount();
  render()!.props.children[0].props.onClick();
  cleanup?.();
  await vi.advanceTimersByTimeAsync(0);
  const html = renderToStaticMarkup(render(true));
  expect(html).toContain("Server administrator access required.");
  expect(html).not.toContain("reg-badge");
  expect(badge()).toBe("");
});

it("does not reschedule after an in-flight failure outlives the effect", async () => {
  let reject!: (error: Error) => void;
  send.mockReturnValueOnce(new Promise<Response>((_, fail) => { reject = fail; }));
  await mount();
  cleanup?.();
  reject(new TypeError("offline"));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(send).toHaveBeenCalledTimes(1);
});
