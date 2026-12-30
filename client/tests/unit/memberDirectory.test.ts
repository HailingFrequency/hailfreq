import { Children, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CommunityRoles } from "../../src/renderer/components/CommunityRoles";
import { DirectoryList, MemberDirectory } from "../../src/renderer/components/MemberDirectory";
import * as api from "../../src/renderer/matrix/registration";
import type {
  RoleState,
  ServerRoster,
  ServerMember,
} from "../../src/renderer/matrix/communityRoles";

const root = "@captain:hf.test",
  pilot = "@pilot:hf.test",
  returning = "@delta:hf.test";
const owner: RoleState = {
  actor: root,
  initialized: true,
  owner: true,
  canSetup: false,
  rank: -1,
  revision: 8,
  own: [],
  access: ["assign", "directory"],
  audit: [],
  roles: ["Flight", "Recruit", "@everyone"].map((id, i) => ({
    id,
    name: id,
    color: "#aaffff",
    icon: "",
    permissions: [],
    separate: i === 0,
  })),
  members: [
    { account: root, roles: [], owner: true },
    { account: pilot, roles: ["Flight", "Recruit"], owner: false },
  ],
};
const person = (account: string, display: string, rank = "Unranked"): ServerMember => ({
  account,
  display,
  rank,
  order: 2,
  color: "#aabbcc",
  icon: "",
});
const roster: ServerRoster = {
  actor: root,
  scope: "server",
  members: [
    person(root, "Captain", "Community owner"),
    person(pilot, "Ace", "Flight"),
    person(returning, "Ace"),
  ],
};
function draw(state = owner, list: ServerRoster | null = roster, search = "") {
  const add = vi.fn(),
    edit = vi.fn();
  const html = renderToStaticMarkup(
    createElement(DirectoryList, {
      state,
      roster: list,
      search,
      filter: vi.fn(),
      add,
      edit,
      disabled: false,
    }),
  );
  expect(add).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  return html;
}
describe("Member management", () => {
  it("shows all three accounts without enrolling anyone; duplicate display names stay distinct", () => {
    const html = draw();
    expect(html).toContain("3 active accounts");
    expect(html).toContain("Community owner");
    expect(html).toContain(`Add to community: ${returning}`);
    expect(html).toContain(`Edit roles for ${pilot}`);
    expect(html).not.toContain(`Edit roles for ${returning}`);
    expect(html).not.toContain(`Edit roles for ${root}`);
    expect(html).toContain("Unranked");
  });
});

it("distinguishes an enrolled but unranked member from an unenrolled account", () => {
  const html = draw({
    ...owner,
    members: [...owner.members, { account: returning, roles: [], owner: false }],
  });
  expect(html).toContain(`Edit roles for ${returning}`);
  expect(html).not.toContain("Add to community");
  expect(html).toContain("0 not in community");
});
it("lets the owner find enrolled people without channel roles, not outsiders or protected accounts", () => {
  const state: RoleState = {
    ...owner,
    roleKinds: true,
    roles: [
      { ...owner.roles[0], id: "access", name: "Member 2", channelRules: true },
      { ...owner.roles[0], id: "badge", name: "Star", kind: "vanity" },
      { ...owner.roles[1], id: "Member", name: "Member" },
      ...owner.roles,
    ],
    members: [
      ...owner.members,
      { account: "@new:hf.test", owner: false, roles: ["Member", "badge"] },
      { account: "@plain:hf.test", owner: false, roles: [] },
      { account: "@reader:hf.test", owner: false, roles: ["Member", "access"] },
    ],
  };
  const html = draw(state, roster, "no channel role");
  expect(html).toContain("Starter labels don’t grant channel access");
  expect(html).toContain("Edit roles for @new:hf.test");
  expect(html).toContain("Edit roles for @plain:hf.test");
  expect(html).toContain(`Edit roles for ${pilot}`); // non-channel custom role
  expect(html).not.toContain("@reader:hf.test");
  expect(html).not.toContain(returning);
  expect(html).not.toContain(root);
  expect(draw(state, null, "starter")).toContain("@new:hf.test");
  expect(draw({ ...state, owner: false }, null)).not.toContain("No channel role");
});
it("finds full IDs and display name matches and matches secondary roles", () => {
  expect(draw(owner, roster, "AcE")).toContain(`Edit roles for ${pilot}`);
  expect(draw(owner, roster, " AcE ")).toContain(returning);
  expect(draw(owner, roster, "DELTA")).not.toContain(pilot);
  expect(draw(owner, roster, "recr")).toContain(pilot);
  expect(draw(owner, roster, "recr")).not.toContain(returning);
  expect(draw(owner, roster, "captain")).not.toContain(returning);
});
it("keeps a matching server roster private from a directory delegate", () => {
  const html = draw({ ...owner, owner: false, actor: pilot, rank: 0 }, { ...roster, actor: pilot });
  expect(html).toContain(pilot);
  expect(html).not.toContain(returning);
  expect(html).not.toContain("Ace");
  expect(html).not.toContain("Add to community");
});
it("never exposes the owner list to delegates or trusts a mismatched response", () => {
  for (const html of [
    draw({ ...owner, owner: false, actor: pilot }),
    draw(owner, { ...roster, actor: pilot }),
    draw(owner, { ...roster, scope: "community" }),
    draw(owner, null),
  ]) {
    expect(html).not.toContain(returning);
    expect(html).not.toContain("Add to community");
    expect(html).not.toContain("Ace");
  }
});
it("labels a failed roster separately so a partial list cannot appear complete", () => {
  const html = draw(owner, null);
  expect(html).toContain("Active accounts unavailable");
  expect(html).toContain(pilot);
  expect(html).not.toContain("active accounts ·");
});
it("keeps a group name identical to a role name separate from enrollment state", () => {
  const html = draw({
    ...owner,
    roles: owner.roles.map((r, i) => (i ? r : { ...r, name: "Not in community" })),
  });
  expect(html).not.toContain("Not in community · 2");
  expect(html).toContain(`Edit roles for ${pilot}`);
  expect(html).toContain(`Add to community: ${returning}`);
});
it("keeps directory-only people separate from the verified active list", () => {
  const html = draw(owner, {
    ...roster,
    members: roster.members.filter((r) => r.account !== pilot),
  });
  expect(html).toContain("2 active accounts");
  expect(html).toContain("Not on active roster");
  expect(html).toContain(pilot);
  expect(html).not.toContain(`Add to community: ${pilot}`);
});

// Drive the dialog and its directory in Node, retaining state across renders.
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

it("locks manual entry during refresh but allows cancelling a blocked add", async ({ onTestFinished }) => {
  const server = { url: "https://hf.test" };
  const request = vi.spyOn(api, "registration")
    .mockRejectedValue(Error("Unexpected request"))
    .mockResolvedValueOnce(owner)
    .mockRejectedValueOnce(Error("Roster unavailable"))
    .mockResolvedValueOnce({ ...owner })
    .mockRejectedValueOnce(Error("Roster unavailable"))
    .mockRejectedValueOnce(Error("Save failed"));
  onTestFinished(() => request.mockRestore());
  hooks.slots = [];
  type Control = {
    children?: ReactNode;
    "aria-label"?: string;
    disabled?: boolean;
    onClick?: () => void;
    onChange?: (event: { target: { value: string } }) => void;
    onSubmit?: (event: { preventDefault: () => void }) => void;
  };
  function find(tree: ReactNode, name: string, locked = false): Control | undefined {
    for (const child of Children.toArray(tree)) {
      if (!isValidElement<Control>(child)) continue;
      const { type, props } = child;
      if (type === MemberDirectory)
        return find(MemberDirectory(props as Parameters<typeof MemberDirectory>[0]), name);
      if (props["aria-label"] === name || props.children === name || type === name)
        return { ...props, disabled: locked || !!props.disabled };
      const nested = find(props.children, name, locked || (type === "fieldset" && !!props.disabled));
      if (nested) return nested;
    }
  }
  function control(name: string) {
    hooks.index = 0;
    hooks.effects = [];
    return find(CommunityRoles({ server, start: "Members", actor: root, close: vi.fn() }), name)!;
  }
  async function failRoster() {
    control("Local account");
    hooks.effects[1]();
    await Promise.resolve();
    expect(control("Local account").disabled).toBe(false);
  }
  control("Refresh");
  hooks.effects[0](); // load role state
  await Promise.resolve();
  await failRoster();
  control("Refresh").onClick!();
  expect(control("Local account").disabled).toBe(true);
  await Promise.resolve();
  await failRoster();
  control("Local account").onChange!({ target: { value: "delta" } });
  control("form").onSubmit!({ preventDefault: vi.fn() });
  control("Confirm member").onClick!();
  await Promise.resolve();
  expect(control("Add member").disabled).toBe(true);
  expect(control("Cancel").disabled).toBe(false);
  control("Cancel").onClick!();
  expect(control("Refresh").disabled).toBe(false);
});
