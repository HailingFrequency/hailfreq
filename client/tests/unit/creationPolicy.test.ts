import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { useCreationAccess } from "../../src/renderer/components/useCreationAccess";
import {
  registration,
  type RegistrationServer,
} from "../../src/renderer/matrix/registration";

// Run the dialog effect and its cleanup with the real registration transport.
const decide = vi.fn();
let unmount: () => void;
vi.mock("react", () => ({
  useState: () => [undefined, decide],
  useEffect: (effect: () => () => void) => {
    unmount = effect();
  },
}));
const info = { mode: "approval", requireNote: false, days: 7 };
const advertised = { ...info, creationPolicy: true };
const planner = {
  actor: "@rook:guild.test",
  initialized: true,
  missions: true,
  organizations: false,
};
function setup(url = "https://guild.test") {
  const server = { url, token: vi.fn(() => "exercise") };
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  return { server, send };
}
async function restriction(
  server: RegistrationServer,
  kind: "missions" | "organizations" = "missions",
): Promise<string> {
  decide.mockClear();
  useCreationAccess(server, true, kind);
  await setImmediate();
  unmount();
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide.mock.calls[0][0].server).toBe(server);
  return decide.mock.calls[0][0].reason;
}
afterEach(() => {
  decide.mockClear();
  vi.unstubAllGlobals();
});

it("keeps native Matrix creation if CORS hides a missing registration endpoint", async () => {
  const { server, send } = setup();
  send.mockRejectedValue(new TypeError("Failed to fetch"));
  expect(await restriction(server)).toBe("");
  expect(server.token).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "https://guild.test/_hailfreq/registration",
    expect.objectContaining({
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "info" }),
    }),
  );
});

it.each(["https://guild.test/matrix", "http://127.0.0.1:8008"])(
  "does not probe an alternate URL or restrict native creation for %s",
  async (url) => {
    vi.stubGlobal("location", { origin: "http://127.0.0.1:3000" });
    const { server, send } = setup(url);
    expect(await restriction(server, "organizations")).toBe("");
    expect(server.token).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  },
);

it.each([
  new Response(null, { status: 404 }),
  Response.json(info),
  Response.json({ ...info, creationPolicy: false }),
  Response.json({ creationPolicy: true }),
  Response.json({ ...info, creationPolicy: "true" }),
])("requires valid opt-in before reading a token (%#)", async (response) => {
  const { server, send } = setup();
  send.mockResolvedValueOnce(response);
  expect(await restriction(server)).toBe("");
  expect(server.token).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it("rejects non-boolean policy markers in public info", async () => {
  const { server, send } = setup();
  send.mockResolvedValueOnce(Response.json({ ...info, creationPolicy: 1 }));
  await expect(registration(server, { action: "info" })).rejects.toThrow(
    /Unexpected/,
  );
});

it.each([400, 401, 403, 404, 503, "network", "malformed"])(
  "never falls back to native creation on a failed advertised check (%s)",
  async (failure) => {
    const { server, send } = setup();
    send.mockResolvedValueOnce(Response.json(advertised));
    if (failure === "network") send.mockRejectedValueOnce(new TypeError());
    else if (typeof failure === "number")
      send.mockResolvedValueOnce(new Response(null, { status: failure }));
    else send.mockResolvedValueOnce(Response.json({ missions: true }));
    expect(await restriction(server)).toMatch(/retry/);
    expect(send).toHaveBeenNthCalledWith(
      2,
      "https://guild.test/_hailfreq/registration",
      expect.objectContaining({
        redirect: "error",
        headers: expect.objectContaining({ Authorization: "Bearer exercise" }),
        body: JSON.stringify({ action: "creationAccess" }),
      }),
    );
  },
);

it("applies each creation right separately and requires role setup", async () => {
  const { server, send } = setup();
  send
    .mockResolvedValueOnce(Response.json(advertised))
    .mockResolvedValueOnce(Response.json(planner))
    .mockResolvedValueOnce(Response.json(planner))
    .mockResolvedValueOnce(
      Response.json({ ...planner, initialized: false, missions: false }),
    );
  expect(await restriction(server)).toBe("");
  expect(await restriction(server, "organizations")).toMatch(
    /does not allow.*organizations/,
  );
  expect(await restriction(server)).toMatch(/set up/);
});

it("remembers support, not grants, across failures only for the same server object", async () => {
  const { server, send } = setup();
  send
    .mockResolvedValueOnce(Response.json(advertised))
    .mockResolvedValueOnce(Response.json(planner))
    .mockRejectedValue(new TypeError());
  expect(await restriction(server)).toBe("");
  expect(await restriction(server)).toMatch(/retry/);
  expect(await restriction({ ...server })).toBe("");
  expect(server.token).toHaveBeenCalledTimes(2);
});

it("does not authenticate a different address if the server changes during discovery", async () => {
  const { server, send } = setup();
  send.mockResolvedValueOnce(Response.json(advertised));
  useCreationAccess(server, true, "missions");
  server.url = "https://different.test";
  await setImmediate();
  unmount();
  expect(server.token).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it("aborts discovery on unmount even if a late advertisement arrives", async () => {
  const { server, send } = setup();
  send.mockResolvedValueOnce(Response.json(advertised));
  useCreationAccess(server, true, "missions");
  unmount();
  await setImmediate();
  expect(send.mock.calls[0][1].signal.aborted).toBe(true);
  expect(server.token).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(decide).not.toHaveBeenCalled();
});

it("aborts the authenticated check and ignores a late grant on unmount", async () => {
  const { server, send } = setup();
  send
    .mockResolvedValueOnce(Response.json(advertised))
    .mockImplementationOnce(async () => {
      unmount();
      return Response.json(planner);
    });
  useCreationAccess(server, true, "missions");
  await setImmediate();
  expect(send.mock.calls[1][1].signal.aborted).toBe(true);
  expect(decide).not.toHaveBeenCalled();
});
