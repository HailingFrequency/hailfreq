import { afterEach, expect, it, vi } from "vitest";
import { registration } from "../../src/renderer/matrix/registration";
import { validLayout } from "../../src/renderer/matrix/layoutApi";
import { orderedNodes } from "../../src/renderer/matrix/layoutApply";
import type { LayoutState } from "../../src/renderer/matrix/layoutTypes";
const server = { url: "https://server.test", token: () => "lab" };
const actor = "@owner:t",
  revision = 7;
const cat = { id: "!net:t", name: "General" };
const chat = {
  id: "!new:t",
  name: "Announcements & News",
  kind: "text" as const,
};
const voice = { id: "!v:t", name: "Voice", kind: "voice" as const };
const directory = {
  actor,
  revision,
  categories: [{ ...cat, channels: [chat, voice] }],
};
const state: LayoutState = {
  actor,
  owner: true,
  revision,
  categories: [
    {
      ...cat,
      rules: {},
      channels: [chat, voice].map((c) => ({ ...c, synced: true, rules: {} })),
    },
  ],
};
const access = { published: [cat.id, chat.id], archived: [voice.id] };
afterEach(() => vi.unstubAllGlobals());
it("explains a blocked restore without treating it as success or retrying", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 412 }));
  vi.stubGlobal("fetch", fetch);
  await expect(
    registration(server, {
      action: "layoutAccess",
      revision,
      published: [],
      archived: [],
    }),
  ).rejects.toThrow(/still removing/);
  expect(fetch).toHaveBeenCalledOnce();
});
it("shows saved order without archived channels and rejects invalid directory state", () => {
  const nodes = [{ ...cat, children: [voice, chat] }] as any;
  expect(
    orderedNodes(nodes, state.categories, access.archived)[0].children.map(
      (c) => c.id,
    ),
  ).toEqual([chat.id]);
  expect(validLayout({ ...state, channelAccess: access })).toBe(true);
  for (const delta of [
    { published: [chat.id] },
    { published: [cat.id, cat.id] },
    { archived: [cat.id] },
    { archived: ["!unknown:t"] },
    { archived: [chat.id] },
  ])
    expect(
      validLayout({ ...state, channelAccess: { ...access, ...delta } }),
    ).toBe(false);
  expect(validLayout({ ...state, owner: false, channelAccess: access })).toBe(
    false,
  );
});
it("only sends authenticated access requests, validates the directory and rejects extra rules or unexpected targets", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const [request, result] of [
    [
      { action: "layoutAccess", revision, ...access },
      { ...state, channelAccess: access },
    ],
    [{ action: "layoutDirectory" }, directory],
    [
      { action: "layoutRequest", revision, roomId: chat.id },
      { actor, revision, roomId: chat.id },
    ],
  ] as const) {
    await expect(registration({ url: server.url }, request)).rejects.toThrow(
      /sign in/i,
    );
    fetch.mockResolvedValueOnce(Response.json(result));
    await expect(registration(server, request)).resolves.toEqual(result);
    expect(fetch.mock.lastCall![1].headers.Authorization).toBe("Bearer lab");
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  for (const group of [
    { ...cat, channels: [chat, chat] },
    { ...cat, channels: [{ ...chat, kind: "private" }] },
    { ...cat, channels: [chat], rules: {} },
  ]) {
    fetch.mockResolvedValueOnce(
      Response.json({ ...directory, categories: [group] }),
    );
    await expect(
      registration(server, { action: "layoutDirectory" }),
    ).rejects.toThrow(/unexpected/i);
  }
});
import {
  changeListing,
  joinListed,
  accessChanges,
} from "../../src/renderer/matrix/channelAccess";
it("publishes parent first, archives exclusively, restores as invite-only and never changes ACLs", () => {
  const saved = structuredClone(state);
  const base = { published: [], archived: [] };
  const list = changeListing(state.categories, base, chat.id, "publish");
  expect(list).toEqual({ published: [cat.id, chat.id], archived: [] });
  const all = changeListing(state.categories, list, cat.id, "group");
  expect(all.published).toEqual([cat.id, chat.id, voice.id]);
  const removed = changeListing(state.categories, all, voice.id, "archive");
  expect(removed).toEqual(access);
  expect(changeListing(state.categories, removed, cat.id, "group")).toEqual(
    access,
  );
  expect(changeListing(state.categories, removed, cat.id, "hide")).toEqual({
    published: [],
    archived: [voice.id],
  });
  expect(changeListing(state.categories, removed, voice.id, "restore")).toEqual(
    list,
  );
  expect(changeListing(state.categories, list, cat.id, "archive")).toEqual(
    list,
  );
  expect(accessChanges(state.categories, all, access).join(" ")).toMatch(
    /Archive.*Voice.*!v:t/,
  );
  expect(state).toEqual(saved);
});
function makeClient() {
  const joined = new Set<string>();
  return {
    getUserId: () => actor,
    getRoom: (id: string) =>
      joined.has(id) ? { getMyMembership: () => "join" } : null,
    joinRoom: vi.fn(async (id: string) => {
      joined.add(id);
      return { roomId: id };
    }),
  } as any;
}
it("joins only the requested channel and parent on explicit approval and skips joined rooms", async () => {
  const client = makeClient();
  const request = vi.fn(async (roomId: string) => ({
    actor,
    revision,
    roomId,
  }));
  await joinListed(client, directory, [cat.id, chat.id], request);
  expect(request.mock.calls).toEqual([[cat.id], [chat.id]]);
  expect(client.joinRoom.mock.calls).toEqual([[cat.id], [chat.id]]);
  await joinListed(client, directory, [chat.id], request);
  expect(request).toHaveBeenCalledTimes(2);
});
it("refuses arbitrary, stale, mismatched and cross-account joins without replay", async () => {
  for (const problem of [
    "unknown",
    "parent",
    "wrongRoom",
    "wrongRevision",
    "actor",
    "changed",
    "network",
    "cancel",
  ]) {
    const client = makeClient();
    const abort = new AbortController();
    const request = vi.fn(async (roomId: string) => {
      if (problem === "network") throw Error("unconfirmed");
      if (problem === "changed") client.getUserId = () => "@other:t";
      if (problem === "cancel") abort.abort();
      return {
        actor: problem === "actor" ? "@other:t" : actor,
        revision: problem === "wrongRevision" ? revision - 1 : revision,
        roomId: problem === "wrongRoom" ? voice.id : roomId,
      };
    });
    const ids =
      problem === "unknown"
        ? [cat.id, "!bad:t"]
        : problem === "parent"
          ? [voice.id]
          : [cat.id, chat.id];
    await expect(
      joinListed(client, directory, ids, request, abort.signal),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(
      ["unknown", "parent"].includes(problem) ? 0 : 1,
    );
    expect(client.joinRoom).not.toHaveBeenCalled();
  }
});
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChannelOrganizer } from "../../src/renderer/components/ChannelOrganizer";
it("exposes order on either server, with archive and permission discovery only when supported", () => {
  const render = (s: LayoutState) =>
    renderToStaticMarkup(
      createElement(ChannelOrganizer, {
        state: s,
        saveOrder: async () => {},
        saveAccess: async () => {},
        dirty: () => {},
        busy: false,
      }),
    );
  const old = render(state);
  expect(old).toContain("Move Announcements &amp; News up");
  expect(old).toContain("Move to top");
  expect(old).toContain("server update");
  expect(old).not.toContain("Archive Announcements");
  const current = render({ ...state, channelAccess: access });
  expect(current).toContain("Archive Announcements &amp; News");
  expect(current).toContain("Restore Voice");
  expect(current).toContain("List by permissions");
});
