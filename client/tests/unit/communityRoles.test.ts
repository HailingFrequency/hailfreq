import { it, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  OwnershipPanel,
  PersonalAccess,
} from "../../src/renderer/components/CommunityRoles";
import {
  validRoster,
  validCreation,
  permissions,
  canAssign,
  canEdit,
  canMove,
  effective,
  validSnapshot,
  groupFor,
  type RoleState,
  type Role,
} from "../../src/renderer/matrix/communityRoles";
import { registration } from "../../src/renderer/matrix/registration";
afterEach(() => vi.unstubAllGlobals());
const defs = [
  "Officer",
  "Officer2",
  "Pilot",
  "Member",
  "Recruit",
  "Guest",
  "@everyone",
];
const roles: Role[] = defs.map((name, i) => ({
  id: i < 3 ? String(i).repeat(24) : name,
  name,
  icon: "",
  color: "#55ffee",
  permissions: i === 0 ? ["roles", "assign"] : i === 1 ? ["audit"] : [],
  separate: i < 2,
}));
const self = { account: "@me:local", owner: false, roles: [roles[0].id] };
const peer = { account: "@peer:local", owner: false, roles: [roles[0].id] };
const lower = {
  account: "@rook:local",
  owner: false,
  roles: ["Member", roles[2].id],
};
const state: RoleState = {
  actor: self.account,
  owner: false,
  rank: 0,
  initialized: true,
  canSetup: false,
  revision: 7,
  access: ["roles", "assign", "directory"],
  own: self.roles,
  roles,
  audit: [],
  members: [self, peer, lower],
};
it("orders authority independently of assignment order, includes implied directory and groups by highest separate role", () => {
  const ids = ["Guest", roles[1].id, roles[0].id];
  expect(effective(roles, ids).sort()).toEqual([
    "assign",
    "audit",
    "directory",
    "roles",
  ]);
  expect(groupFor(roles, ids)).toBe("Officer");
  expect(groupFor(roles, lower.roles)).toBe("Members");
});
it("protects elevated, peer, self, starter and owner roles and prevents crossing boundaries", () => {
  expect(canAssign(state, self)).toBe(false);
  expect(canAssign(state, peer)).toBe(false);
  expect(canAssign(state, { ...lower, owner: true })).toBe(false);
  expect(canAssign(state, lower)).toBe(true);
  expect(canEdit(state, roles[1])).toBe(false);
  expect(canEdit(state, roles[2])).toBe(true);
  expect(canEdit(state, roles[3])).toBe(false);
  expect(canMove(state, 2, 1)).toBe(false);
  expect(canMove({ ...state, owner: true, rank: -1 }, 2, 0)).toBe(true);
});
it("locks roles referenced by channel rules against delegated edits and assignment", () => {
  const pilot = { ...roles[2], channelRules: true };
  const policy = {
    ...state,
    roles: [...roles.slice(0, 2), pilot, ...roles.slice(3)],
  };
  expect(validSnapshot(policy)).toBe(true);
  expect(canEdit(policy, pilot)).toBe(false);
  expect(canAssign(policy, lower)).toBe(false);
  expect(canAssign({ ...policy, owner: true, rank: -1 }, lower)).toBe(true);
  expect(
    validSnapshot({
      ...policy,
      roles: [{ ...roles[0], channelRules: 1 }, ...roles.slice(1)],
    }),
  ).toBe(false);
});
it("accepts the original four owner rights without inventing creation permissions", () => {
  const legacy = {
    ...state,
    owner: true,
    rank: -1,
    access: ["roles", "assign", "directory", "audit"],
  };
  expect(validSnapshot(legacy)).toBe(true);
  expect(validSnapshot({ ...legacy, access: legacy.access.slice(1) })).toBe(
    false,
  );
  expect(
    validSnapshot({ ...legacy, access: [...legacy.access, "missions"] }),
  ).toBe(false);
  expect(
    validSnapshot({
      ...legacy,
      roles: [{ ...roles[0], permissions: ["missions"] }, ...roles.slice(1)],
    }),
  ).toBe(false);
});
it("rejects malformed role data before rendering", () => {
  expect(validSnapshot(state)).toBe(true);
  for (const broken of [
    { revision: -1 },
    { roles: [...roles, roles[0]] },
    { members: [{ ...peer, roles: ["unknown"] }] },
    { roles: [{ ...roles[0], color: "url(x)" }, ...roles.slice(1)] },
    { access: ["server_admin"] },
    { own: ["@everyone"] },
  ])
    expect(validSnapshot({ ...state, ...broken })).toBe(false);
});
it("authenticates edits, refuses stale revisions without replaying them", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  const server = { url: "https://local.test", token: () => "exercise" };
  await expect(
    registration(server, {
      action: "roleEdit",
      op: "delete",
      id: roles[2].id,
      revision: 7,
    }),
  ).rejects.toThrow(/changed/);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer exercise");
  await expect(
    registration({ url: server.url }, { action: "roleState" }),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("separates owner grants from assignments, implied baseline and selected role", () => {
  const render = (s: RoleState) =>
    renderToStaticMarkup(createElement(PersonalAccess, { state: s }));
  const owner = render({
    ...state,
    owner: true,
    rank: -1,
    access: ["roles", "assign", "directory", "audit"],
  });
  expect(owner).toContain("Granted by Community owner");
  expect(owner).not.toContain("@everyone");
  expect(owner).toContain("Assigned roles");
  expect(owner).toContain("Officer");
  expect(owner).not.toContain("✓ Create missions");
  expect(owner).not.toContain("Pilot");
  const plain = render({ ...state, rank: 6, access: [], own: [], members: [] });
  expect(plain).toContain("Inherited: @everyone");
  expect(plain).toContain("No assigned roles");
  expect(plain).not.toContain("Community owner");
  expect(render(state)).toContain("✓ View member list");
  expect(render(state)).toContain("Officer");
});
const offer = {
  owner: "@owner:local",
  canRecover: false,
  candidates: [],
  pending: {
    proposer: "@owner:local",
    recipient: self.account,
    expires: 1_900_000_000_000,
  },
};
const incoming: RoleState = {
  ...state,
  access: [],
  own: [],
  members: [],
  rank: 6,
  ownership: offer,
};
const ownerState: RoleState = {
  ...state,
  actor: offer.owner,
  owner: true,
  rank: -1,
  access: [
    "roles",
    "assign",
    "directory",
    "audit",
    "missions",
    "organizations",
  ],
  own: [],
  members: [...state.members, { account: offer.owner, owner: true, roles: [] }],
  ownership: { ...offer, pending: null, candidates: [self.account] },
};
it("validates optional ownership against authenticated local parties without weakening either rights version", () => {
  expect(validSnapshot(incoming)).toBe(true);
  expect(validSnapshot(ownerState)).toBe(true);
  expect(
    validSnapshot({ ...ownerState, access: [...ownerState.access, "roles"] }),
  ).toBe(false);
  for (const ownership of [
    null,
    {},
    { ...offer, canRecover: "yes" },
    { ...offer, pending: null },
    { ...offer, candidates: [peer.account] },
    { ...offer, owner: self.account },
    { ...offer, owner: "@other:remote" },
    ...[
      { recipient: peer.account },
      { proposer: self.account },
      { expires: -1 },
      { expires: "never" },
      { proposer: "@x:remote" },
    ].map((fields) => ({
      ...offer,
      pending: { ...offer.pending, ...fields },
    })),
  ])
    expect(validSnapshot({ ...incoming, ownership })).toBe(false);
  for (const candidates of [
    [self.account, self.account],
    [offer.owner],
    ["@x:remote"],
    ["@missing:local"],
  ])
    expect(
      validSnapshot({ ...ownerState, ownership: { ...offer, candidates } }),
    ).toBe(false);
  expect(
    validSnapshot({ ...ownerState, ownership: { ...offer, canRecover: true } }),
  ).toBe(false);
  expect(
    validSnapshot({
      ...incoming,
      ownership: {
        ...offer,
        canRecover: true,
        pending: null,
        candidates: [peer.account],
      },
    }),
  ).toBe(true);
  expect(
    validSnapshot({
      ...incoming,
      ownership: {
        ...offer,
        pending: { ...offer.pending, proposer: "@admin:local" },
      },
    }),
  ).toBe(true);
});
it("sends a revision-bound acceptance through roleEdit without bearer material in the body", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(
    Response.json({
      ...ownerState,
      actor: self.account,
      members: [{ ...self, owner: true, roles: [] }],
      ownership: {
        owner: self.account,
        candidates: [],
        pending: null,
        canRecover: false,
      },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const edit = {
    action: "roleEdit",
    op: "acceptOwner",
    confirmOwner: offer.owner,
    revision: 6,
  } as const;
  await registration(
    { url: "https://local.test", token: () => "exercise" },
    edit,
  );
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(edit);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer exercise");
});
it("offers distinct owner, recipient and recovery reviews, never one-click changes", () => {
  const render = (state: RoleState) =>
    renderToStaticMarkup(
      createElement(OwnershipPanel, {
        state,
        disabled: false,
        review: vi.fn(),
      }),
    );
  expect(render(state)).toBe("");
  const propose = render(ownerState);
  expect(propose).toContain("Review transfer");
  expect(propose).toContain(self.account);
  expect(propose).toContain("24 hours");
  expect(propose).toContain("No roles are granted");
  expect(propose).toContain("radio");
  expect(propose).not.toContain("Review acceptance");
  const waiting = render({
    ...ownerState,
    ownership: { ...ownerState.ownership!, pending: offer.pending },
  });
  expect(waiting).toContain("Cancel transfer");
  expect(waiting).not.toContain("Review acceptance");
  const accept = render(incoming);
  expect(accept).toContain("Review acceptance");
  expect(accept).toContain("Decline transfer");
  expect(accept).toContain("Expires");
  expect(accept).not.toContain("Review transfer");
  const recover = render({
    ...incoming,
    ownership: {
      ...offer,
      pending: null,
      canRecover: true,
      candidates: [peer.account],
    },
  });
  expect(recover).toContain("Review recovery");
  expect(recover).toContain("deactivated");
  expect(recover).not.toContain("Review acceptance");
});
const entry = {
  account: "@rook:local",
  display: "Rook",
  rank: "Officer",
  icon: "★",
  color: "#22ccaa",
  order: 0,
};
const roster = { scope: "community", actor: entry.account, members: [entry] };
it("accepts distinct local people and rejects leaked or unusable ranks", () => {
  expect(validRoster(roster)).toBe(true);
  for (const m of [
    { ...entry, account: "@peer:elsewhere" },
    { ...entry, color: "url(x)" },
    { ...entry, order: -2 },
    { ...entry, rank: "" },
    { ...entry, display: "X\u202eY" },
  ])
    expect(validRoster({ ...roster, members: [m] })).toBe(false);
  expect(validRoster({ ...roster, members: [entry, entry] })).toBe(false);
  expect(
    validRoster({
      ...roster,
      scope: "self",
      members: [{ ...entry, account: "@other:local" }],
    }),
  ).toBe(false);
});
it("keeps organization creation independent of mission planning and roster management", () => {
  const next = {
    actor: entry.account,
    initialized: true,
    missions: true,
    organizations: false,
  };
  expect(validCreation(next)).toBe(true);
  expect(validCreation({ ...next, initialized: false })).toBe(false);
  expect(validCreation({ ...next, missions: "yes" })).toBe(false);
  expect(permissions.missions[0]).toBe("Create missions");
  expect(permissions.organizations[0]).toBe("Create organizations");
  const planner: Role = { ...roles[2], permissions: ["missions"] };
  expect(effective([planner], [planner.id])).toEqual(["missions"]);
  expect(canEdit(state, planner)).toBe(false);
});
it.each(["serverRoster", "creationAccess"] as const)(
  "authenticates and validates %s",
  async (action) => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", fetch);
    await expect(
      registration({ url: "https://local.test" }, { action }),
    ).rejects.toThrow(/sign in/i);
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      registration(
        { url: "https://local.test", token: () => "exercise" },
        { action },
      ),
    ).rejects.toThrow(/Unexpected/);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer exercise",
    );
  },
);
