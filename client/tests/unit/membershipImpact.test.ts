import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect } from "vitest";
import { impact, MembershipImpact } from "../../src/renderer/components/MembershipImpact";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import type { LayoutState } from "../../src/renderer/matrix/layoutTypes";
const actor = "@owner:test",
  account = "@reader:test";
const state = {
  owner: true,
  actor,
  revision: 1,
  members: [{ account, roles: ["a", "other"] }],
  roles: [
    { id: "a", name: "First", permissions: [] },
    { id: "b", name: "Second", permissions: [] },
    { id: "other", name: "Other", permissions: [] },
  ],
} as unknown as RoleState;
const layout: LayoutState = {
  owner: true,
  actor,
  revision: 1,
  categories: ["a", "b", "other"].map((id) => ({
    id,
    name: id,
    rules: { "@everyone": { view: false }, [id]: { view: true } },
    channels: [{ id: id + "1", name: "Same", kind: "text", synced: true, rules: {} }],
  })),
};
it("previews actual changes including inherited access and unchanged specialist grants", () => {
  const result = impact(layout, state, account, ["b", "other"]);
  expect(result?.gain.map((r) => r.id)).toEqual(["b", "b1"]);
  expect(result?.loss.map((r) => r.id)).toEqual(["a", "a1"]);
  expect(result?.gain[1].path).toContain("b / Same");
  expect(state.members[0].roles).toEqual(["a", "other"]);
});
it.each([true, false])("distinguishes latent View changes from current access (archived: %s)", (archived) => {
  const parent = layout.categories[2];
  const categories = [{
    ...parent,
    rules: archived ? parent.rules : { "@everyone": { view: false } },
    channels: layout.categories.slice(0, 2).map(({ channels, rules }) => ({
      ...channels[0], synced: false, rules,
    })),
  }];
  const channelAccess = { published: [], archived: archived ? ["a1", "b1"] : [] };
  const delta = impact({ ...layout, categories, channelAccess }, state, account, ["b", "other"]);
  expect(delta?.gain).toEqual([]);
  expect(delta?.loss).toEqual([]);
  const html = renderToStaticMarkup(createElement(MembershipImpact, { delta }));
  expect(html).not.toContain("No change to View permissions.");
  expect(html).toContain("No change to current channel visibility.");
  expect(html).toContain(archived ? "Archived" : "Hidden by category");
  expect(html).toMatch(/Lose View.*a1.*Gain View.*b1/);
  expect(html).not.toContain("remove memberships");
});

it("explains listed and unlisted gains, unchanged denials and blocked parents without treating Member as a grant", () => {
  const starter = {
    ...state, roles: [...state.roles, { ...state.roles[0], id: "Member", name: "Member" }],
    members: [{ account, roles: ["Member"], owner: false }],
  };
  const [a, b] = layout.categories;
  const rooms: LayoutState = {
    ...layout, channelAccess: { published: ["a", "a1", "b", "b1", "denied"], archived: [] },
    categories: [
      { ...a, channels: [{ ...a.channels[0], synced: false, rules: {} }] },
      { ...b, rules: { ...b.rules, Member: { view: true } }, channels: [
        b.channels[0], { ...b.channels[0], id: "private", name: "Private" },
        { ...b.channels[0], id: "denied", name: "Restricted", synced: false, rules: { [account]: { view: false } } },
      ] },
    ],
  };
  const delta = impact(rooms, starter, account, ["Member", "b"]);
  expect(delta?.gain.map(r => r.id)).toEqual(["b", "b1", "private"]);
  const html = renderToStaticMarkup(createElement(MembershipImpact, { delta }));
  expect(html).toContain("Discoverable channels: 1");
  expect(html).toMatch(/b \/ Private.*Invite-only.*not listed/);
  expect(html).toMatch(/b \/ Restricted.*View denied.*Member: @reader:test/);
  expect(html).toMatch(/a \/ Same.*Hidden by category/);
  expect(html).toContain("Check channel access");
  expect(html).toContain("Permissions");
  expect(html).toContain("Channels");
});

it("names the inherited denial and never treats unavailable listing data as zero channels", () => {
  const delta = impact(layout, state, account, ["a", "other"]);
  const html = renderToStaticMarkup(createElement(MembershipImpact, { delta }));
  expect(html).toContain("Listing unavailable");
  expect(html).not.toContain("Discoverable channels: 0");
  expect(html).not.toContain("Review listings in Channels");
  expect(html).toMatch(/b \/ Same.*View denied.*@everyone.*Inherited from b/);
});

it("never substitutes an unrelated or stale member, actor or revision", () => {
  for (const l of [
    { ...layout, revision: 2 },
    { ...layout, actor: account },
    { ...layout, owner: false },
  ])
    expect(impact(l, state, account, [])).toBeNull();
  expect(impact(layout, state, "@other:test", [])).toBeNull();
});
