import { Children, isValidElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CommunityRoles, type RolePage } from "../../src/renderer/components/CommunityRoles";
import type { LayoutState } from "../../src/renderer/matrix/layoutTypes";
import * as api from "../../src/renderer/matrix/registration";
import { rights, type Role, type RoleState } from "../../src/renderer/matrix/communityRoles";

// Exercise the dialog's own draft, confirmation and submission handlers without a server.
const hooks = { slots: [] as unknown[], index: 0, effects: [] as (() => void)[] };
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = initial;
    return [hooks.slots[i], (value: unknown) => { hooks.slots[i] = value; }];
  },
  useRef(current: unknown) { return hooks.slots[hooks.index++] ??= { current }; },
  useLayoutEffect() {},
  useEffect(effect: () => void) { hooks.effects.push(effect); },
}));
afterEach(() => { vi.restoreAllMocks(); });
const role = (id: string, kind?: Role["kind"], selfAssignable?: boolean): Role => ({
  id, name: id, icon: "", color: "#7DD3FC", permissions: [], separate: false,
  ...(kind && { kind }), ...(selfAssignable && { selfAssignable }),
});
const self: RoleState = {
  actor: "@user:local", initialized: true, roleKinds: true, enrolled: true,
  owner: false, canSetup: false, audit: [], members: [], rank: 5, revision: 7,
  own: ["Day", "Old", "Junior", "Guest"], access: [],
  roles: [role("Star", "vanity", true), role("Day", "supplementary", true),
    role("Music", "supplementary"), role("Old"), role("Senior", "membership"),
    role("Junior", "membership"), role("Member"), role("Recruit"), role("Guest"), role("@everyone")],
};
const owner: RoleState = {
  ...self, actor: "@owner:local", owner: true, rank: -1, access: rights, own: [],
  members: [{ account: self.actor, roles: self.own, owner: false }],
};
const layout: LayoutState = {
  owner: true, actor: owner.actor, revision: owner.revision,
  categories: ["Junior", "Senior"].map((id) => ({
    id, name: id, rules: { "@everyone": { view: false }, [id]: { view: true } },
    channels: [{ id: `${id}-room`, name: "Meeting", kind: "voice", synced: true, rules: {} }],
  })),
};
type Control = {
  children?: ReactNode;
  "aria-label"?: string;
  disabled?: boolean;
  checked?: boolean;
  value?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string; checked?: boolean } }) => void;
};
async function open(state: RoleState, start: RolePage) {
  const server = { url: "https://test.invalid" };
  const request = vi.spyOn(api, "registration").mockRejectedValue(Error("Unexpected request"))
    .mockResolvedValueOnce(state);
  hooks.slots = [];
  function draw(actor = state.actor) {
    hooks.index = 0;
    hooks.effects = [];
    const tree = CommunityRoles({ server, start, actor, close: vi.fn() });
    const controls = new Map<string, Control>();
    const text: string[] = [];
    function visit(node: ReactNode, locked = false) {
      for (const el of Children.toArray(node)) {
        if (typeof el === "string") text.push(el);
        if (!isValidElement<Control>(el)) continue;
        const { type, props } = el;
        if (typeof type === "function") {
          visit((type as (p: Control) => ReactNode)(props), locked);
          continue;
        }
        const key = props["aria-label"] ?? (typeof props.children === "string" ? props.children : "");
        if (key && (!controls.has(key) || props.onChange || props.onClick)) controls.set(key, { ...props, disabled: !!props.disabled || locked });
        visit(props.children, locked || (type === "fieldset" && !!props.disabled));
      }
    }
    visit(tree);
    return { controls, text: text.join(" ") };
  }
  draw();
  hooks.effects[0]();
  await Promise.resolve();
  const get = (name: string) => draw().controls.get(name)!;
  const click = (name: string) => {
    const button = get(name);
    expect(button, name).toBeDefined();
    expect(button.disabled, name).toBe(false);
    button.onClick!();
  };
  const change = (name: string, value = "", checked = true) => {
    const input = get(name);
    expect(input, name).toBeDefined();
    expect(input.disabled, name).toBe(false);
    input.onChange!({ target: { value, checked } });
  };
  return { draw, get, click, change, request };
}

it("offers only safe opt-ins, holds edits through cancel, and submits no other assignments", async () => {
  const { get, click, change, request, draw } = await open(self, "My roles");
  expect(get("Star")?.checked).toBe(false);
  expect(get("Day").checked).toBe(true);
  expect(get("Music")?.onChange).toBeUndefined();
  expect(get("Review changes").disabled).toBe(true);
  change("Star");
  change("Day", "", false);
  click("Review changes");
  expect(draw().text).toContain("Remove Day");
  expect(draw().text).toContain("Add Star");
  click("Cancel");
  expect(get("Star").checked).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
  click("Review changes");
  request.mockResolvedValueOnce({ ...self, revision: 8, own: ["Old", "Junior", "Guest", "Star"] });
  click("Confirm changes");
  await Promise.resolve();
  expect(request.mock.calls[1][1]).toEqual({ action: "roleEdit", op: "self", revision: 7, roles: ["Star"] });
  expect(draw().text).toContain("Saved.");
  expect(get("Review changes").disabled).toBe(true);
});

it("refuses to claim success when the server dropped unrelated roles during a self edit", async () => {
  const { click, change, request, draw } = await open(self, "My roles");
  change("Day", "", false);
  click("Review changes");
  request.mockResolvedValueOnce({ ...self, revision: 8, own: [] });
  click("Confirm changes");
  await Promise.resolve();
  expect(request.mock.calls[1][1]).toMatchObject({ op: "self", roles: [] });
  expect(draw().text).not.toContain("Saved.");
  expect(draw().text).toContain("Refresh");
});

it("switches a single ordered membership in the owner editor, keeping independent options and the channel preview", async () => {
  const { get, click, change, request, draw } = await open(owner, "Members");
  let resolve!: (value: LayoutState) => void;
  request.mockReturnValueOnce(new Promise<LayoutState>((done) => { resolve = done; }));
  click("Edit roles for @user:local");
  expect(get("Membership level")?.value).toBe("Junior");
  expect(draw().text).toMatch(/Senior.*Junior/);
  expect(get("@everyone").checked).toBe(true);
  expect(get("@everyone").disabled).toBe(true);
  change("Membership level", "Senior");
  change("Music");
  change("Star");
  expect(get("Guest").checked).toBe(true);
  expect(get("Day").checked).toBe(true);
  const expected = ["Day", "Old", "Guest", "Senior", "Music", "Star"];
  expect(draw().text).toContain("Checking channel access");
  expect(get("Review changes").disabled).toBe(true);
  expect(get("Cancel").disabled).toBe(false);
  expect(request.mock.calls[1][1]).toEqual({ action: "layoutState" });
  resolve(layout);
  await Promise.resolve();
  expect(draw().text).toContain("Junior / Meeting");
  click("Review changes");
  expect(request).toHaveBeenCalledTimes(2);
  expect(draw().text).toContain("Remove Junior");
  expect(draw().text).toContain("Add Senior");
  expect(draw().text).toMatch(/Lose.*Junior \/ Meeting.*Gain.*Senior \/ Meeting/);
  expect(draw().text).toContain("remove memberships and invitations");
  click("Cancel");
  expect(get("Membership level").value).toBe("Senior");
  expect(draw().text).toContain("Junior / Meeting");
  click("Review changes");
  request.mockResolvedValueOnce({ ...owner, revision: 8, members: [{ ...owner.members[0], roles: expected }] });
  click("Confirm changes");
  await Promise.resolve();
  expect(request.mock.calls[2][1]).toEqual({
    action: "roleEdit", op: "set", account: self.actor, roles: expected, revision: 7,
  });
  expect(draw().text).toContain("Saved.");
});

it.each([
  ["failed", null],
  ["outdated", { ...layout, revision: owner.revision - 1 }],
  ["another actor", { ...layout, actor: self.actor }],
  ["no owner access", { ...layout, owner: false }],
] as const)("blocks owner assignments when the channel preview is unavailable: %s", async (_, response) => {
  const { get, click, change, request, draw } = await open(owner, "Members");
  if (response) request.mockResolvedValueOnce(response);
  else request.mockRejectedValueOnce(Error("Offline"));
  click("Edit roles for @user:local");
  change("Membership level", "");
  await Promise.resolve();
  expect(draw().text).toContain("Channel preview unavailable");
  expect(get("Review changes").disabled).toBe(true);
  expect(get("Confirm changes")).toBeUndefined();
  click("Cancel");
  expect(get("Refresh").disabled).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});

it("ignores a late layout response after cancelling and switching targets", async () => {
  const other = { ...owner.members[0], account: "@other:local" };
  const { get, click, change, request, draw } = await open({ ...owner, members: [...owner.members, other] }, "Members");
  let resolve!: (value: LayoutState) => void;
  request.mockReturnValueOnce(new Promise<LayoutState>((done) => { resolve = done; }));
  click("Edit roles for @user:local");
  click("Cancel");
  expect(request.mock.calls[1][2]?.aborted).toBe(true);
  request.mockResolvedValueOnce({ ...layout, categories: [] });
  click("Edit roles for @other:local");
  change("Membership level", "");
  await Promise.resolve();
  resolve(layout);
  await Promise.resolve();
  expect(get("Review changes").disabled).toBe(false);
  click("Review changes");
  expect(draw().text).toContain("Update @other:local?");
  expect(draw().text).toContain("No change to View permissions.");
  expect(draw().text).not.toContain("Junior / Meeting");
});

it("blocks the final action if the active actor changes during review", async () => {
  const { click, change, request, draw } = await open(owner, "Members");
  request.mockResolvedValueOnce(layout);
  click("Edit roles for @user:local");
  change("Membership level", "");
  await Promise.resolve();
  click("Review changes");
  const changed = draw("@another:local");
  expect(changed.text).not.toContain("Junior / Meeting");
  const confirm = changed.controls.get("Confirm changes")!;
  expect(confirm.disabled).toBe(true);
  confirm.onClick!(); // The submit handler must also reject the mismatched actor.
  expect(request).toHaveBeenCalledTimes(2);
});

it("invalidates a successful impact after a rejected assignment instead of offering a stale retry", async () => {
  const { get, click, change, request, draw } = await open(owner, "Members");
  request.mockResolvedValueOnce(layout);
  click("Edit roles for @user:local");
  change("Membership level", "");
  await Promise.resolve();
  click("Review changes");
  expect(draw().text).toContain("Junior / Meeting");
  request.mockRejectedValueOnce(new api.RegistrationError("Assignment rejected", 400));
  click("Confirm changes");
  await Promise.resolve();
  expect(get("Review changes").disabled).toBe(true);
  expect(draw().text).not.toContain("Junior / Meeting");
  expect(draw().text).toContain("Channel preview unavailable");
  click("Cancel");
  expect(get("Refresh").disabled).toBe(false);
});

it("keeps delegated legacy assignments independent of the owner-only layout", async () => {
  const member = { account: "@other:local", roles: [] as string[], owner: false };
  const delegate: RoleState = { ...self, access: ["directory", "assign"], rank: 0, members: [member] };
  const { get, click, change, request, draw } = await open(delegate, "Members");
  click("Edit roles for @other:local");
  expect(get("Membership level").disabled).toBe(true);
  change("Old");
  click("Review changes");
  expect(draw().text).not.toContain("Channel access");
  request.mockResolvedValueOnce({ ...delegate, revision: 8, members: [{ ...member, roles: ["Old"] }] });
  click("Confirm changes");
  await Promise.resolve();
  expect(request.mock.calls[1][1]).toEqual({
    action: "roleEdit", op: "set", account: member.account, roles: ["Old"], revision: 7,
  });
  expect(draw().text).toContain("Saved.");
});

it("reviews a new self-service badge without auto-granting it or exposing privileged options", async () => {
  const { get, click, change, request, draw } = await open(owner, "Roles");
  click("Create role");
  change("Role name", "Sunrise");
  change("Role type", "vanity");
  expect(get("Create missions")?.disabled ?? true).toBe(true);
  change("Let members choose this role");
  click("Review role");
  expect(draw().text).toContain("Vanity");
  expect(draw().text).toContain("My roles");
  expect(request).toHaveBeenCalledTimes(1);
  click("Cancel");
  expect(get("Let members choose this role").checked).toBe(true);
  click("Review role");
  const badge = role("Sunrise", "vanity", true);
  request.mockResolvedValueOnce({ ...owner, revision: 8, roles: [badge, ...owner.roles] });
  click("Save role");
  await Promise.resolve();
  expect(request.mock.calls[1][1]).toEqual({
    action: "roleEdit", op: "create", revision: 7,
    role: { name: badge.name, kind: "vanity", selfAssignable: true,
      permissions: [], separate: false, color: badge.color, icon: "" },
  });
  expect(draw().text).toContain("Saved.");
});

it("blocks overlapping membership conversion and keeps a reviewed supplementary edit additive", async () => {
  const { get, click, change, request, draw } = await open(owner, "Roles");
  click("View Old");
  click("Edit role");
  change("Role type", "membership");
  expect(get("Review role").disabled).toBe(true);
  expect(draw().text).toContain("already");
  expect(draw().text).toContain(self.actor);
  change("Role type", "supplementary");
  expect(get("Manage roles")?.disabled ?? true).toBe(true);
  change("Create missions");
  expect(get("Let members choose this role").disabled).toBe(true);
  click("Review role");
  expect(request).toHaveBeenCalledTimes(1);
  expect(draw().text).toContain("Legacy → Supplementary");
  expect(draw().text).toContain("Create missions");
  click("Save role");
  expect(request.mock.calls[1][1]).toMatchObject({
    action: "roleEdit", op: "update", revision: 7, id: "Old",
    role: { kind: "supplementary", permissions: ["missions"] },
  });
});

it("prevents privilege conversions of opt-ins and cosmetic conversions of channel roles", async () => {
  const { get, click, change, draw } = await open({
    ...owner, roles: owner.roles.map((r) => r.id === "Old" ? { ...r, channelRules: true } : r),
  }, "Roles");
  click("Edit role");
  expect(get("Let members choose this role")?.checked).toBe(true);
  change("Let members choose this role", "", false);
  change("Role type", "membership");
  expect(get("Review role").disabled).toBe(true);
  expect(draw().text).toContain("self-service");
  click("Cancel");
  click("View Old");
  click("Edit role");
  change("Role type", "vanity");
  expect(get("Review role").disabled).toBe(true);
  expect(get("Let members choose this role").disabled).toBe(true);
  expect(draw().text).toContain("channel rules");
});

it("distinguishes rule references from starter labels and self-picks in the owner picker", async () => {
  const roles = owner.roles.map((r): Role => {
    if (r.id === "Music") return { ...r, channelRules: true };
    if (r.id === "Old") return { ...r, channelRules: true, permissions: ["assign"] };
    if (r.id === "Junior") return { ...r, channelRules: true, permissions: ["roles"] };
    return r;
  });
  const { get, click, request, draw } = await open({ ...owner, roles }, "Members");
  request.mockResolvedValueOnce(layout);
  click("Edit roles for @user:local");
  await Promise.resolve();
  expect(draw().text).toMatch(/Music Used in channel rules/);
  expect(draw().text).toMatch(/Member Starter label only/);
  expect(draw().text).toMatch(/Old Used in channel rules · Assign roles/);
  expect(draw().text).toMatch(/Resulting rank Junior Used in channel rules · Manage roles/);
  expect(draw().text).not.toMatch(/Day Used in channel rules|Star Used in channel rules/);
  expect(get("Music").checked).toBe(false);
  expect(get("Review changes").disabled).toBe(true);
});

it("requires an explicit owner pick and a reviewed channel preview for an older bridge with channel rules", async () => {
  const member = { account: self.actor, roles: ["Member"], owner: false };
  const old: RoleState = {
    ...owner, roleKinds: undefined, enrolled: undefined, members: [member],
    roles: [
      { ...role("Junior"), name: "Member 2", channelRules: true },
      { ...role("Senior"), name: "Organizers", permissions: ["assign"] },
      role("Member"), role("@everyone"),
    ],
  };
  const { get, click, change, request, draw } = await open(old, "Members");
  request.mockResolvedValueOnce(layout);
  click("Edit roles for @user:local");
  expect(get("Member").checked).toBe(true);
  expect(get("Member 2").checked).toBe(false);
  expect(get("Membership level")).toBeUndefined();
  change("Member 2");
  expect(get("Review changes").disabled).toBe(true);
  await Promise.resolve();
  expect(request.mock.calls[1][1]).toEqual({ action: "layoutState" });
  expect(draw().text).toContain("Junior / Meeting");
  click("Review changes");
  expect(draw().text).toContain("Add Member 2");
  expect(draw().text).toContain("Junior / Meeting");
  expect(request).toHaveBeenCalledTimes(2);
  const roles = ["Member", "Junior"];
  request.mockResolvedValueOnce({ ...old, revision: 8, members: [{ ...member, roles }] });
  click("Confirm changes");
  await Promise.resolve();
  expect(request.mock.calls[2][1]).toEqual({
    action: "roleEdit", op: "set", account: self.actor, roles, revision: 7,
  });
  expect(draw().text).toContain("Saved.");
});

it("guides a starter-only community to configure a real role without inventing a preview on a roles-only bridge", async () => {
  const state = {
    ...owner, roleKinds: undefined, roles: [role("Member"), role("@everyone")],
    members: [{ ...owner.members[0], roles: ["Member"] }],
  };
  const { click, get, draw, request } = await open(state, "Members");
  expect(draw().text).not.toContain("membership level");
  click("Edit roles for @user:local");
  expect(draw().text).toContain("Roles → Create role");
  expect(draw().text).toContain("Permissions");
  expect(draw().text).toContain("Channel preview unavailable");
  expect(get("Review changes").disabled).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
});

it("keeps old bridge role payloads untyped and the old additive member picker available", async () => {
  const old: RoleState = { ...owner, roleKinds: undefined, enrolled: undefined,
    roles: owner.roles.map((r) => role(r.id)) };
  const { get, click, change, request } = await open(old, "My roles");
  expect(get("My roles")).toBeUndefined();
  click("Members");
  click("Edit roles for @user:local");
  expect(get("Membership level")).toBeUndefined();
  expect(get("Junior").checked).toBe(true);
  expect(get("Channel access preview")).toBeUndefined();
  click("Cancel");
  click("Roles");
  click("Create role");
  expect(get("Role type")).toBeUndefined();
  change("Role name", "Assistant");
  click("Save role");
  expect(request.mock.calls[1][1]).toEqual({ action: "roleEdit", op: "create", revision: 7,
    role: { name: "Assistant", permissions: [], separate: false, color: "#7DD3FC", icon: "" } });
});

it("reviews movement across membership levels before changing precedence", async () => {
  const { request, click, draw } = await open(owner, "Roles");
  click("Move Junior up");
  expect(request).toHaveBeenCalledTimes(1);
  expect(draw().text).toContain("Senior");
  click("Cancel");
  click("Move Junior up");
  click("Confirm move");
  expect(request.mock.calls[1][1]).toEqual({
    action: "roleEdit", op: "move", id: "Junior", index: 4, revision: 7,
  });
});

it("retains classification on rename, rejecting a save response that silently dropped it", async () => {
  const { request, click, change, draw } = await open(owner, "Roles");
  click("Edit role");
  change("Role name", "Night");
  click("Review role");
  request.mockResolvedValueOnce({ ...owner, revision: 8, roles: [
    { ...role("Star"), name: "Night" }, ...owner.roles.slice(1),
  ] });
  click("Save role");
  await Promise.resolve();
  expect(request.mock.calls[1][1]).toMatchObject({
    action: "roleEdit", op: "update", id: "Star", revision: 7,
    role: { name: "Night", kind: "vanity", selfAssignable: true },
  });
  expect(draw().text).not.toContain("Saved.");
  expect(draw().text).toContain("not confirmed");
});

it("leaves the opt-in page without a draft after reverting a choice and explains empty communities", async () => {
  const { change, get } = await open(self, "My roles");
  change("Star");
  expect(get("Refresh").disabled).toBe(true);
  change("Star", "", false);
  expect(get("Refresh").disabled).toBe(false);
  const empty = await open({ ...self, roles: self.roles.slice(2) }, "My roles");
  expect(empty.draw().text).toContain("No optional roles");
  expect(empty.get("Review changes")).toBeUndefined();
});

it("never silently removes permissions to enable a cosmetic classification", async () => {
  const { change, click, get, draw } = await open({
    ...owner, roles: owner.roles.map((r) => r.id === "Old" ? { ...r, permissions: ["roles"] } : r),
  }, "Roles");
  click("View Old");
  click("Edit role");
  change("Role type", "vanity");
  expect(get("Manage roles").checked).toBe(true);
  expect(get("Review role").disabled).toBe(true);
  change("Manage roles", "", false);
  expect(get("Review role").disabled).toBe(false);
  expect(get("Manage roles")).toBeUndefined();
  click("Review role");
  expect(draw().text).toContain("Remove Manage roles");
});

it("identifies retained privileges rather than suggesting an individual role removal revoked them", async () => {
  const { change, click, draw, request } = await open({
    ...owner, roles: owner.roles.map((r) => ["Old", "Junior"].includes(r.id)
      ? { ...r, permissions: ["missions"] } : r),
  }, "Members");
  request.mockResolvedValueOnce({ ...layout, categories: [] });
  click("Edit roles for @user:local");
  await Promise.resolve();
  change("Membership level", "Senior");
  click("Review changes");
  expect(draw().text).toContain("No change to View permissions.");
  expect(draw().text).toContain("Resulting permissions: Create missions");
  expect(draw().text).toContain("Rank: Junior → Senior");
});
