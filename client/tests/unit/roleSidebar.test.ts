import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi, afterEach } from "vitest";
import { LoungeGuide } from "../../src/renderer/components/LoungeGuide";
import { CommunityNav } from "../../src/renderer/components/Community";
import { registration } from "../../src/renderer/matrix/registration";
import type { HierarchyNode } from "../../src/renderer/matrix/hierarchyTypes";

const actor = "@pilot:guild.test";
const server = { url: "https://guild.test", token: () => "test" };
const parent = { id: "!public", name: "Public" };
const call = { id: "!voice", name: "Public 2", kind: "voice" };
const chat = { id: "!general", name: "general", kind: "text" };
const available = { actor, revision: 9, categories: [{ ...parent, channels: [call, chat] }] };
const state = {
  actor, owner: false, enrolled: true, revision: 9, channelAccess: {published: [], archived: []}, categories: [],
  order: [parent.id, call.id, chat.id], withheld: [], available,
};
const ask = () => registration(server, { action: "layoutSidebar" });
afterEach(() => vi.unstubAllGlobals());

it("only accepts authenticated same-actor, same-revision listings with a safe relative order", async () => {
  const fetch = vi.fn(async () => Response.json(state));
  vi.stubGlobal("fetch", fetch);
  expect(await ask()).toEqual(state);
  expect(fetch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    headers: expect.objectContaining({ Authorization: "Bearer test" }),
  }));
  for (const invalid of [
    { ...state, available: { ...available, actor: "@other:guild.test" } },
    { ...state, available: { ...available, revision: 10 } },
    { ...state, order: [...state.order, "!other"] },
    { ...state, order: [parent.id, parent.id, call.id] },
    { ...state, withheld: [parent.id] },
    { ...state, available: { ...available, categories: [{ ...parent, channels: [{ ...call, rules: {} }, chat] }] } },
    { ...state, unchanged: true },
  ]) {
    fetch.mockResolvedValueOnce(Response.json(invalid));
    await expect(ask()).rejects.toThrow(/Unexpected/);
  }
});

function nav(nodes: HierarchyNode[] = [], directory = available, overrides: Partial<ComponentProps<typeof CommunityNav>> = {}) {
  return renderToStaticMarkup(createElement(CommunityNav, {
    client: { getRooms: () => [], getRoom: (id: string) => id === parent.id && nodes.length ? { getMyMembership: () => "join", currentState: { maySendStateEvent: () => false } } : null, getSafeUserId: () => actor, getUserId: () => actor },
    info: {rooms: []}, server: "Club", operations: [], nodes, layout: state,
    listings: { available: directory, order: state.order }, ...overrides,
  } as unknown as ComponentProps<typeof CommunityNav>));
}
it("shows unjoined role channels before Browse, without a voice or chat action", () => {
  const html = nav();
  expect(html).toContain('aria-label="Join both Public / general"');
  expect(html).toContain('aria-label="Join both Public / Public 2"');
  expect(html).not.toMatch(/Talk in Public 2|Listen to Public 2|aria-label="general"|Getting started/);
  expect(html).not.toContain("Invite to Public");
  expect(nav([], { ...available, actor: "@other:guild.test" })).not.toContain("Public 2");
  expect(nav([], { ...available, revision: 8 })).not.toContain("Public 2");
});
it("weaves eligible calls and joined text in saved order without duplicates or fake routes", () => {
  const html = nav([{...parent,type:"net",children:[{id:chat.id,name:chat.name,netId:parent.id,type:"text",children:[]}]}]);
  expect(html).toContain('aria-label="Join channel Public / Public 2"');
  expect(html.indexOf("Public 2")).toBeLessThan(html.indexOf('aria-label="general"'));
  expect(html.match(/aria-label="general"/g)).toHaveLength(1);
  expect(html).not.toMatch(/Join channel Public \/ general|Talk in Public 2|Listen to Public 2/);
});

it("welcomes an enrolled member with room guidance rather than telling them to create General", () => {
  const guide = (count: number) => renderToStaticMarkup(createElement(LoungeGuide, {
    client: { getDomain: () => "guild.test", getRooms: () => [] }, nodes: [],
    memberChannels: {count, browse: () => {}},
  } as unknown as ComponentProps<typeof LoungeGuide>));
  expect(guide(2)).toContain("Join both");
  expect(guide(0)).toContain("No channels listed");
  expect(guide(2) + guide(0)).not.toMatch(/Set up General|FOR ORGANIZERS|Create a custom net/);
});

it("distinguishes refresh, cooldown and failure from a confirmed empty role directory", () => {
  const unavailable = (channelRefresh: "refreshing" | "delayed" | "error") =>
    nav([], available, { channelRefresh, listings: undefined });
  expect(unavailable("refreshing")).toContain("Refreshing channels");
  const delayed = unavailable("delayed");
  expect(delayed).toMatch(/refresh delayed.*automatically/i);
  expect(delayed).toMatch(/aria-label="Refresh channels"[^>]*disabled/);
  expect(unavailable("error")).toMatch(/could not refresh channels/i);
  expect(delayed + unavailable("error")).not.toMatch(/No channels listed|Public 2/);
  const empty = nav([], { ...available, categories: [] });
  expect(empty).toContain("No channels listed for your roles");
  expect(empty).not.toMatch(/ask.*(admin|owner)|Public 2/i);
  expect(nav()).toMatch(/your roles.*Join both.*category.*channel.*audio/i);
});

it("never presents role offers from an unenrolled snapshot", () => {
  const html = nav([], available, { layout: { ...state, enrolled: false } });
  expect(html).not.toMatch(/Public 2|Join both|Available for your roles/);
});

it("explains only a single join when the member already belongs to the category", () => {
  const html = nav([{ ...parent, type: "net", children: [] }]);
  expect(html).toContain("Join channel Public / general");
  expect(html).toContain("Choose Join");
  expect(html).not.toContain("Join both");
});
