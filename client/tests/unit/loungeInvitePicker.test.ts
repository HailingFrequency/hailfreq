import * as picker from "../../src/renderer/matrix/loungeInvitePeople";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import { LoungeInvite } from "../../src/renderer/components/LoungeInvite";

const me = "@me:hf.test";
const pilot = "@pilot:hf.test";
const client = {
  getUserId: () => me, getSafeUserId: () => me,
  getHomeserverUrl: () => "https://hf.test", getDomain: () => "hf.test",
  getAccessToken: () => "synthetic",
  getRooms: () => [
    { getMyMembership: () => "join", getJoinedMembers: () => [
      { userId: me }, { userId: pilot, name: "Echo" }, { userId: pilot },
      { userId: "@visitor:away.test" },
    ] },
    { getMyMembership: () => "leave", getJoinedMembers: () => [{ userId: "@former:hf.test" }] },
  ],
} as unknown as MatrixClient;
afterEach(() => vi.unstubAllGlobals());
it("shows known local members without typing and keeps exact Username for manual entry", () => {
  const html = renderToStaticMarkup(createElement(LoungeInvite, {
    client, net: { id: "!net", type: "net", name: "General", children: [] },
    close: vi.fn(), connected: false,
  }));
  expect(html).toContain("Find people");
  expect(html).toContain("Echo");
  expect(html).toContain(`aria-label="Select ${pilot}"`);
  expect(html).not.toMatch(/@me:|@visitor:|@former:/);
  expect(html).toContain("Username");
});

const member = (account: string, display = "") => ({
  account, display, rank: "Member", color: "#abcdef", icon: "", order: 1,
});
const newcomer = "@newcomer:hf.test";
const list = {
  scope: "community", actor: me,
  members: [member(me), member(newcomer, "Sky Hawk"), member("@other:hf.test", "Sky Hawk")],
};
it.each(["server", "community"])("prefills from the authorized %s list even without a shared room; filters locally", async scope => {
  const send = vi.fn().mockResolvedValue(Response.json({ ...list, scope }));
  vi.stubGlobal("fetch", send);
  const roster = await picker.loadLoungeRoster(client, new AbortController().signal);
  const ids = (term: string) => picker.loungePeople(client, term, roster).map(p => p.userId);
  expect(ids("")).toEqual([newcomer, "@other:hf.test"]);
  expect(ids("Y Ha")).toEqual(ids(""));
  expect(ids("wCo")).toEqual([newcomer]);
  expect(ids("mer:hf")).toEqual([newcomer]);
  expect(ids("Echo")).toEqual([]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toBe("https://hf.test/_hailfreq/registration");
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ action: "serverRoster" });
});
it.each([
  new Response(null, { status: 404 }),
  Response.json({ ...list, scope: "self", members: [member(me)] }),
  Response.json({ ...list, actor: newcomer }),
  Response.json({ ...list, members: [...list.members, member("@outsider:else.test")] }),
])("uses only current shared rooms when roster is absent, private or mismatched (%#)", async response => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const roster = await picker.loadLoungeRoster(client, new AbortController().signal);
  expect(picker.loungePeople(client, "", roster)).toEqual([{ userId: pilot, displayName: "Echo" }]);
});
it("does not apply a late roster after cancellation or account change", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json(list)));
  const controller = new AbortController();
  const pending = picker.loadLoungeRoster(client, controller.signal);
  controller.abort();
  expect(await pending).toBeUndefined();
  let actor = me;
  const next = picker.loadLoungeRoster(Object.assign({}, client, { getUserId: () => actor }), new AbortController().signal);
  actor = newcomer;
  expect(await next).toBeUndefined();
});
