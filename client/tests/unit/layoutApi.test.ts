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
it("retains the confirmed private room ID when linking fails without accepting a mismatched confirmation", async () => {
  const body = {
    action: "layoutCreate" as const,
    revision: 4,
    kind: "text" as const,
    name: "Flight",
    parentId: category.id,
  };
  const reply = {
    actor: state.actor,
    revision: 4,
    parentId: category.id,
    roomId: "!flight:test",
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(reply, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ ...reply, revision: 3 }, { status: 503 }),
    );
  vi.stubGlobal("fetch", fetch);
  await expect(registration(server, body)).rejects.toMatchObject({
    status: 503,
    partialRoom: reply,
  });
  await expect(registration(server, body)).rejects.not.toHaveProperty(
    "partialRoom.roomId",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("requires an authenticated layoutCreate and validates its confirmation", async () => {
  const body = {
    action: "layoutCreate" as const,
    revision: 4,
    kind: "text" as const,
    name: "Flight",
    parentId: category.id,
  };
  const reply = {
    actor: state.actor,
    revision: 4,
    parentId: category.id,
    roomId: "!flight:test",
  };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(reply));
  vi.stubGlobal("fetch", fetch);
  await expect(registration({ url: server.url }, body)).rejects.toThrow(
    /sign in/i,
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(await registration(server, body)).toEqual(reply);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer exercise");
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(body);
  for (const bad of [
    { actor: null },
    { revision: "4" },
    { parentId: "abc" },
    { roomId: "invalid" },
  ]) {
    fetch.mockResolvedValueOnce(Response.json({ ...reply, ...bad }));
    await expect(registration(server, body)).rejects.toThrow(/unexpected/i);
  }
});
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
    { importRooms: "yes" },
    { importRooms: true, owner: false, categories: [] },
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
