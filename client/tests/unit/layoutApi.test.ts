import { it, expect, vi, afterEach } from "vitest";
import { registration } from "../../src/renderer/matrix/registration";
const server = { url: "https://server.test", token: () => "exercise" };
const channel = {
  id: "!chat:test",
  name: "Chat",
  kind: "text" as const,
  synced: true,
  rules: {},
};
const category = {
  id: "!net:test",
  name: "Club",
  rules: { "@everyone": { send: false } },
  channels: [channel],
};
const state = {
  owner: true,
  actor: "@boss:test",
  revision: 4,
  categories: [category],
};
afterEach(() => vi.unstubAllGlobals());
it("requires auth and validates layout reads, edits, and inspections", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({ rights: { view: true }, reasons: {} }),
    );
  vi.stubGlobal("fetch", fetch);
  await expect(
    registration({ url: server.url }, { action: "layoutState" }),
  ).rejects.toThrow(/sign in/i);
  expect(fetch).not.toHaveBeenCalled();
  expect(await registration(server, { action: "layoutState" })).toEqual(state);
  await expect(
    registration(server, {
      action: "layoutSave",
      revision: 4,
      categories: state.categories,
    }),
  ).rejects.toThrow(/changed/i);
  await expect(
    registration(server, {
      action: "layoutInspect",
      roomId: channel.id,
      subject: "@everyone",
    }),
  ).rejects.toThrow(/unexpected/i);
  for (const [, init] of fetch.mock.calls) {
    expect(init.headers.Authorization).toBe("Bearer exercise");
    expect(init.redirect).toBe("error");
  }
});
it("rejects ambiguous, malformed or overexposed channel data", async () => {
  for (const delta of [
    { revision: -1 },
    { owner: false },
    { categories: [category, category] },
    { categories: [{ ...category, channels: [{ ...channel, kind: "ship" }] }] },
    { categories: [{ ...category, rules: { Member: { admin: true } } }] },
  ]) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ ...state, ...delta })),
    );
    await expect(
      registration(server, { action: "layoutState" }),
    ).rejects.toThrow(/unexpected/i);
  }
});
