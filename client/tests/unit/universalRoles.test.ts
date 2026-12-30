import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { roleLanding, rolePages } from "../../src/renderer/components/CommunityRoles";
import { DirectoryList } from "../../src/renderer/components/MemberDirectory";
import {
  canAssign,
  canEdit,
  canGrant,
  canMove,
  effective,
  rankRole,
  replaceMembership,
  selfChoices,
  selfEdit,
  rights,
  validSnapshot,
  type Role,
  type RoleState,
} from "../../src/renderer/matrix/communityRoles";

function custom(name: string, id: string, kind?: Role["kind"]): Role {
  return {
    id: id.repeat(24), name, ...(kind && { kind }),
    color: "#aabbcc", icon: "", permissions: [], separate: false,
  };
}
const badge = { ...custom("Star", "a", "vanity"), selfAssignable: true };
const extra = custom("Events", "b", "supplementary");
const legacy: Role = { ...custom("Organizer", "c"), permissions: ["missions"] };
const senior = custom("Regular", "d", "membership");
const junior = custom("Newcomer", "e", "membership");
const fixed = ["Member", "Recruit", "Guest", "@everyone"].map((id) => ({
  ...custom(id, "f"), id,
}));
const state: RoleState = {
  roleKinds: true, enrolled: true, actor: "@me:local", owner: false,
  rank: 4, initialized: true, canSetup: false, revision: 2, access: ["missions"],
  own: [legacy.id, extra.id, "Guest", badge.id, junior.id],
  roles: [badge, extra, legacy, senior, junior, ...fixed], members: [], audit: [],
};

it("validates membership rank before legacy, then starter, then unranked even with higher badges", () => {
  expect(validSnapshot(state)).toBe(true);
  expect(validSnapshot({ ...state, rank: 0 })).toBe(false);
  expect(validSnapshot({ ...state, rank: 2 })).toBe(false);
  expect(validSnapshot({ ...state, own: [legacy.id, badge.id, "Guest"], rank: 2 })).toBe(true);
  expect(validSnapshot({ ...state, own: [badge.id, extra.id, "Guest"], rank: 7, access: [] })).toBe(true);
  expect(validSnapshot({ ...state, own: [extra.id, badge.id], rank: 8, access: [] })).toBe(true);
  expect(effective([{ ...badge, permissions: ["audit"] }, legacy], state.own)).toEqual(["missions"]);
});

const member = { account: "@peer:local", owner: false, roles: state.own };
const owner: RoleState = {
  ...state, owner: true, rank: -1, own: [], access: rights,
  members: [member, { account: state.actor, owner: true, roles: [] }],
};

it("rejects contradictory kinds, unsafe grants and double membership in personal and directory snapshots", () => {
  expect(validSnapshot(owner)).toBe(true);
  expect(validSnapshot({ ...state, roleKinds: undefined })).toBe(false);
  expect(validSnapshot({ ...state, enrolled: "yes" })).toBe(false);
  expect(validSnapshot({ ...state, own: [...state.own, senior.id], rank: 3 })).toBe(false);
  expect(validSnapshot({ ...owner, members: [{ ...member, roles: [senior.id, junior.id] }] })).toBe(false);
  for (const broken of [
    { kind: "new" }, { kind: null }, { selfAssignable: 1 },
    { kind: "legacy" }, { kind: "membership" }, { channelRules: true },
    { kind: "supplementary", channelRules: true },
    { kind: "supplementary", permissions: ["missions"] },
    { kind: "supplementary", permissions: ["assign"], selfAssignable: false },
    { permissions: ["audit"], selfAssignable: false },
  ]) {
    expect(validSnapshot({ ...owner, roles: [{ ...badge, ...broken }, ...owner.roles.slice(1)] })).toBe(false);
  }
  expect(validSnapshot({ ...owner, roles: owner.roles.map((r) => r.id === "Guest" ? { ...r, kind: "membership" } : r) })).toBe(false);
});

it("protects typed roles and their holders even below a delegate; keeps lower legacy roles editable", () => {
  const delegate = { ...owner, owner: false, rank: 0 };
  expect(canEdit(delegate, legacy)).toBe(false);
  expect(canGrant(delegate, fixed[0])).toBe(true);
  expect(canEdit(delegate, extra)).toBe(false);
  expect(canMove(delegate, 3, 4)).toBe(false);
  expect(canGrant(delegate, junior)).toBe(false);
  expect(canAssign(delegate, { ...member, roles: [junior.id] })).toBe(false);
  expect(canAssign(owner, member)).toBe(true);
  expect(canAssign(owner, owner.members[1])).toBe(false);
  expect(canGrant(owner, fixed[3])).toBe(false);
  expect(canMove(owner, 3, 4)).toBe(true);
  const lower = { ...legacy, permissions: [] };
  expect(canEdit(delegate, lower)).toBe(true);
});

it("labels rank separately from other searchable assignments, including unranked badge holders", () => {
  const render = (search: string) => renderToStaticMarkup(createElement(DirectoryList, {
    state: { ...owner, members: [member, { ...member, account: "@second:local", roles: [badge.id] }] },
    search, disabled: false, add: vi.fn(), edit: vi.fn(), filter: vi.fn(),
  }));
  const matches = render("star");
  expect(matches).toContain("Rank: <bdi>Newcomer");
  expect(matches).toContain("Unranked");
  expect(matches).not.toContain("Rank: <bdi>Star");
  expect(render("unranked")).toContain("@second:local");
  expect(render("unranked")).not.toContain(member.account);
});

it("previews a demotion without replacing unrelated roles or accumulating privileges by seniority", () => {
  const roles: Role[] = [badge, { ...extra, permissions: ["organizations"] }, legacy,
    { ...senior, permissions: ["assign"] }, junior, ...fixed];
  const now = [badge.id, extra.id, senior.id, "Recruit", legacy.id];
  expect(effective(roles, now)).toEqual(["organizations", "missions", "assign", "directory"]);
  const next = replaceMembership(roles, now, junior.id);
  expect(next).toEqual([badge.id, extra.id, "Recruit", legacy.id, junior.id]);
  expect(effective(roles, next)).toEqual(["organizations", "missions"]);
  expect(rankRole(roles, next)?.id).toBe(junior.id);
  const cleared = replaceMembership(roles, next, "");
  expect(cleared).toEqual([badge.id, extra.id, "Recruit", legacy.id]);
  expect(rankRole(roles, cleared)?.id).toBe(legacy.id);
  expect(replaceMembership(roles, next, badge.id)).toEqual(next);
  expect(effective([{ ...extra, permissions: ["assign", "missions"] }], now)).toEqual(["missions"]);
  expect(effective([{ ...extra, selfAssignable: true, permissions: ["missions"] }], now)).toEqual([]);
});

it("gates My roles on advertised capability and enrollment; sends only desired opt-in IDs", () => {
  const interest = { ...extra, selfAssignable: true };
  const available = { ...state, own: [badge.id, legacy.id], roles: [badge, interest, ...state.roles.slice(2)] };
  expect(roleLanding(available, "My roles")).toBe("My roles");
  expect(selfChoices(available)).toEqual([badge, interest]);
  expect(selfEdit(available, [interest.id])).toEqual({ op: "self", roles: [interest.id] });
  expect(selfEdit(available, [])).toEqual({ op: "self", roles: [] });
  expect(selfEdit(available, [interest.id, legacy.id])).toBeUndefined();
  expect(selfEdit(available, [interest.id, interest.id])).toBeUndefined();
  expect(selfEdit(available, [badge.id])).toBeUndefined();
  for (const fields of [{ roleKinds: undefined }, { enrolled: undefined }, { enrolled: false }]) {
    const denied = { ...available, ...fields };
    expect(rolePages(denied)).not.toContain("My roles");
    expect(selfChoices(denied)).toEqual([]);
    expect(selfEdit(denied, [])).toBeUndefined();
  }
  for (const unsafe of [{ channelRules: true }, { permissions: ["missions"] as const }]) {
    const roles = [{ ...interest, ...unsafe } as Role];
    expect(selfChoices({ ...state, roles })).toEqual([]);
  }
});

it("does not advertise personal choices while the owner is still being set up", () => {
  const pending = { ...state, initialized: false };
  expect(rolePages(pending)).not.toContain("My roles");
  expect(selfChoices(pending)).toEqual([]);
});
