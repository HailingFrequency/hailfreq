import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestAccess } from "../../src/renderer/components/RequestAccess";

// Drive the form's change and submit handlers in Vitest's Node environment.
const hooks = vi.hoisted(() => ({ states: [] as unknown[], slot: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "request-hint",
  useState(initial: unknown) {
    const slot = hooks.slot++;
    if (!(slot in hooks.states)) hooks.states[slot] = initial;
    return [hooks.states[slot], (value: unknown) => (hooks.states[slot] = value)];
  },
}));

const send = vi.fn<typeof fetch>();
function reply(username: string) {
  send.mockResolvedValueOnce(Response.json({
    state: "pending", username, expires: 1000,
    receipt: "X".repeat(43), id: "a".repeat(32),
  }));
}

beforeEach(() => {
  hooks.states = [];
  vi.stubGlobal("fetch", send.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

function render() {
  hooks.slot = 0;
  return RequestAccess({
    url: "https://example.invalid",
    policy: { mode: "approval", days: 7, requireNote: false },
    back: vi.fn(),
  });
}

function propsFor(key: string, value?: string) {
  function find(node: ReactNode): Record<string, any> | undefined {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<Record<string, any>>(child)) continue;
      if (value === undefined ? key in child.props : child.props[key] === value) return child.props;
      const match = find(child.props.children);
      if (match) return match;
    }
  }
  const match = find(render());
  if (!match) throw Error(`Missing ${key}: ${value}`);
  return match;
}

function fill(label: string, value: string) {
  propsFor("label", label).onChange({ target: { value } });
}

function preview() {
  return renderToStaticMarkup(render()).replace(/<[^>]+>/g, "");
}

async function submit() {
  propsFor("onSubmit").onSubmit({ preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
}

it("previews and submits the lowercase login with the typed display capitalization", async () => {
  fill("Username", "TEST.Pilot_2-A");
  expect(propsFor("type", "submit").disabled).toBe(false);
  expect(preview()).toContain("Login ID: test.pilot_2-a");
  expect(preview()).toContain("Display name: TEST.Pilot_2-A");
  expect(send).not.toHaveBeenCalled();
  reply("test.pilot_2-a");
  await submit();
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
    action: "apply", username: "test.pilot_2-a", display: "TEST.Pilot_2-A", note: "",
  });
  expect(preview()).toContain("Awaiting approval");
});

it.each([
  ["P", "Use 2–32 characters"],
  ["A".repeat(33), "Use 2–32 characters"],
  ["1Pilot", "Start with a letter"],
  ["Test Pilot", "Use only"],
  ["Pilot!", "Use only"],
  ["TestK", "Use only"],
  ["Pilot ", "Use only"],
])("explains invalid input %s and never submits it", async (typed, message) => {
  fill("Username", typed);
  expect(propsFor("type", "submit").disabled).toBe(true);
  expect(propsFor("label", "Username")["aria-invalid"]).toBe(true);
  expect(renderToStaticMarkup(render())).toContain(message);
  await submit();
  expect(send).not.toHaveBeenCalled();
});

it("does not silently shorten a long paste to a different login", () => {
  expect(propsFor("label", "Username").maxLength).toBeUndefined();
  fill("Username", "A".repeat(32));
  expect(propsFor("type", "submit").disabled).toBe(false);
  fill("Username", "A".repeat(33));
  expect(renderToStaticMarkup(render())).not.toContain("Login ID:");
});

it("keeps an explicit display across username edits, then restores the default when cleared", () => {
  fill("Username", "Pilot");
  fill("Display name (optional)", "  Test Crew  ");
  fill("Username", "AB");
  expect(preview()).toContain("Login ID: ab");
  expect(preview()).toContain("Display name: Test Crew");
  fill("Display name (optional)", "");
  expect(preview()).toContain("Display name: AB");
});

it("does not accept a different login in the server response", async () => {
  fill("Username", "Pilot");
  reply("other");
  await submit();
  expect(preview()).toContain("Unexpected account name");
});

it("associates invalid input feedback with Username rather than Display name", () => {
  fill("Username", "A!");
  const description = propsFor("label", "Username")["aria-describedby"];
  expect(description).toBeTruthy();
  expect(renderToStaticMarkup(render())).toContain(`id="${description}"`);
});

it("sends the chosen display instead of the original capitalization", async () => {
  fill("Username", "TestPilot");
  fill("Display name (optional)", "  Test Crew  ");
  reply("testpilot");
  await submit();
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({
    username: "testpilot", display: "Test Crew",
  });
});

it.each(["status", "finish"])("distinguishes a created account from community membership after %s", async action => {
  propsFor("children", "I have a request code").onClick();
  fill("Private request code", "X".repeat(43));
  send.mockResolvedValueOnce(Response.json({
    state: action === "status" ? "created" : "approved",
    username: "pilot", expires: 1000, id: "a".repeat(32),
  }));
  await submit();
  if (action === "finish") {
    fill("New password", "x".repeat(16));
    fill("Confirm password", "x".repeat(16));
    send.mockResolvedValueOnce(Response.json({ state: "created", username: "pilot" }));
    await submit();
  }
  const message = preview();
  expect(message).toContain("Account ready");
  expect(message).toMatch(/community membership is separate/i);
  expect(message).toMatch(/ask .*owner/i);
  expect(message).toContain("Browse channels");
  expect(message).toContain("direct room invitations separately");
  expect(message).toContain("Continue to sign in");
});

it("keeps the request code case-sensitive and separate from a new draft", async () => {
  fill("Username", "TestPilot");
  propsFor("children", "I have a request code").onClick();
  expect(preview()).not.toContain("Login ID:");
  const receipt = "Ab_".repeat(14) + "Z";
  fill("Private request code", receipt);
  reply("original");
  await submit();
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
    action: "status", receipt,
  });
  expect(preview()).toContain("original · example.invalid");
});
