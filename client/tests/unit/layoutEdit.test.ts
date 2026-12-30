import { Children, createElement, isValidElement, useState, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LayoutEditor, Order, ServerPreview } from "../../src/renderer/components/LayoutEditor";
import { ChannelOrganizer } from "../../src/renderer/components/ChannelOrganizer";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import { channelRights } from "../../src/renderer/matrix/layoutTypes";
import { describe, expect, it, vi } from "vitest";
import type { Category } from "../../src/renderer/matrix/layoutTypes";
import {
  moveItem,
  previewChanges,
  previewServer,
  isStale,
  restrictView,
  setRule,
  setSync,
  baseline,
} from "../../src/renderer/matrix/layoutEdit";

// Exercise the actual handlers with React state, without a browser or Matrix.
type Control = {
  children?: ReactNode;
  "aria-label"?: string;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  choose?: (id: string) => void;
};
function find(tree: ReactNode, name: string): Control | undefined {
  for (const node of Children.toArray(tree)) {
    if (!isValidElement<Control>(node)) continue;
    if (node.type === Order && name === "order") return node.props;
    if (node.props["aria-label"] === name ||
        (node.type === "button" && node.props.children === name)) return node.props;
    const child = find(node.props.children, name);
    if (child) return child;
  }
}

const saved: Category[] = [
  {
    id: "c",
    name: "Crew",
    rules: { "@everyone": { send: false }, former: { invite: true } },
    channels: [
      { id: "a", name: "Briefing", kind: "text", synced: true, rules: {} },
      { id: "b", name: "Orders", kind: "voice", synced: false, rules: { R: { view: true } } },
    ],
  },
  {
    id: "d",
    name: "Desk",
    rules: {},
    channels: [{ id: "e", name: "Crew", kind: "text", synced: true, rules: {} }],
  },
];

describe("layout order", () => {
  it("moves only siblings, carrying categories with their channels", () => {
    const moved = moveItem(saved, "c", "d");
    expect(moved).toEqual([saved[1], saved[0]]);
    expect(moveItem(moved, "b", "a")[1].channels).toEqual([...saved[0].channels].reverse());
    expect(saved[0].channels[0].id).toBe("a");
    for (const target of ["b", "e", "c", "gone"]) {
      expect(moveItem(saved, "b", target)).toBe(saved);
    }
    expect(moveItem(saved, "c", "b")).toBe(saved);
  });
});
describe("channel rules", () => {
  it("distinguishes the baseline from explicit decisions", () => {
    expect(
      Object.keys(baseline)
        .filter((k) => baseline[k as keyof typeof baseline])
        .sort(),
    ).toEqual(["connect", "listen", "send", "speak", "view"]);
    expect(baseline.manage).toBe(false);
  });

  it("makes @everyone private without erasing unknown subjects or permission keys", () => {
    const extra = { send: true, future: false };
    const rules = { ...saved[0].rules, "@everyone": extra };
    const next = setRule(rules, "@everyone", "view", false);
    expect(next).toEqual({ ...rules, "@everyone": { ...extra, view: false } });
    expect(setRule(next, "@everyone", "view", undefined)).toEqual(rules);
    expect(rules["@everyone"]).not.toHaveProperty("view");
  });

  it("removes only the last inherited entry for an exact subject", () => {
    const original = saved[0].rules;
    for (const who of ["R", "@crew:server", "__proto__"]) {
      const next = setRule(original, who, "invite", true);
      expect(next[who]).toEqual({ invite: true });
      expect(setRule(next, who, "invite", undefined)).toEqual(original);
    }
  });

  it("takes a full snapshot once; syncing clears independent rules", () => {
    const category = saved[0];
    const [a, b] = category.channels;
    const copy = setSync(category, a, false);
    expect(copy).toEqual({ ...a, synced: false, rules: category.rules });
    expect(copy.rules.former).not.toBe(category.rules.former);
    expect(setSync(category, b, false)).toBe(b);
    expect(setSync(category, b, true)).toEqual({ ...b, synced: true, rules: {} });
    expect(a.rules).toEqual({});
    expect(b.rules).toEqual({ R: { view: true } });
  });
});
describe("draft review", () => {
  it("shows old and new positions and does not mark an undo dirty", () => {
    const next = moveItem(moveItem(saved, "a", "b"), "c", "d");
    const changes = previewChanges(saved, next);
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Crew.*1 → 2/),
        expect.stringMatching(/Orders.*2 → 1/),
      ]),
    );
    expect(previewChanges(saved, moveItem(moveItem(next, "a", "b"), "c", "d"))).toEqual([]);
  });

  it("lists decisions, the synced audience and removals when re-syncing", () => {
    const next = structuredClone(saved);
    next[0].rules = setRule(saved[0].rules, "@everyone", "send", true);
    expect(previewChanges(saved, next).join()).not.toContain("Orders");
    next[0].rules = setRule(saved[0].rules, "@everyone", "view", false);
    const changes = previewChanges(saved, next).join("\n");
    expect(changes).toMatch(/Crew.*@everyone.*View.*Inherit → Deny/);
    expect(changes).toContain("Briefing");
    expect(changes).toContain("Crew (c) · Category View change · Independent channels: Orders (voice, b)");
    const b = next[0].channels[1];
    next[0].channels[1] = setSync(next[0], b, true);
    expect(previewChanges(saved, next).join()).not.toContain("Independent channels:");
    expect(previewChanges(saved, next).join("\n")).toMatch(/Orders.*Independent → Synced/);
    expect(previewChanges(saved, next).join("\n")).toMatch(/Orders.*R.*View.*Allow → Inherit/);
  });

  it("names unchanged View exceptions on review even after switching rooms", () => {
    const base = structuredClone(saved);
    base[0].rules.A = { view: true };
    base[0].rules["@pilot:server"] = { view: false };
    const draft = structuredClone(base);
    draft[0].rules["@everyone"].view = false;
    draft[0].rules.R = { view: true };
    const lines = previewChanges(base, draft, new Map([["A", "Aces (A)"]]));
    expect(lines).toContain(
      "Crew (c) · Other View overrides kept: Aces (A): Allow; @pilot:server: Deny",
    );
    expect(previewChanges(base, moveItem(base, "c", "d")).join()).not.toContain("overrides kept");
  });

  it("preserves unknown rule names in the removal review", () => {
    const base = structuredClone(saved);
    const extra = { manage: false, archive: true };
    base[0].channels[1].rules.legacy = extra;
    const next = structuredClone(base);
    next[0].channels[1] = setSync(next[0], next[0].channels[1], true);
    expect(previewChanges(base, next).join("\n")).toMatch(/legacy.*archive.*Allow → Inherit/);
  });

  it("rejects a draft if layout, role directory or owner changed", () => {
    const base = { actor: "@owner:server", owner: true, revision: 8, categories: saved };
    const roles = { actor: base.actor, owner: true, revision: 2 };
    expect(isStale(base, roles, { ...base }, { ...roles })).toBe(false);
    expect(isStale(base, roles, { ...base, revision: 9 }, roles)).toBe(true);
    expect(isStale(base, roles, base, { ...roles, revision: 3 })).toBe(true);
    expect(isStale(base, roles, { ...base, actor: "@other:server" }, roles)).toBe(true);
    expect(isStale(base, roles, base, { ...roles, owner: false })).toBe(true);
  });
});
describe("owner layout controls", () => {
  const state = { actor: "@owner:server", owner: true, revision: 1, categories: saved };
  const roles: RoleState = {
    actor: state.actor,
    owner: true,
    rank: 0,
    revision: 1,
    canSetup: false,
    initialized: true,
    own: [],
    access: [],
    audit: [],
    roles: ["@everyone", "R"].map((id) => ({
      id,
      name: id === "R" ? "Pilots" : id,
      icon: "",
      color: "",
      separate: false,
      permissions: [],
    })),
    members: [{ account: "@pilot:server", roles: ["R"], owner: false }],
  };
  it("drafts only two View decisions for a real role and preserves other exceptions", () => {
    const directory = structuredClone(roles);
    for (const id of ["Member", "Recruit", "Guest", "A"]) {
      directory.roles.push({ ...roles.roles[1], id, name: id });
    }
    const rules = {
      "@everyone": { send: false, view: true },
      R: { view: false, connect: false }, A: { view: true },
      "@pilot:server": { view: false }, former: { view: true, future: true },
    };
    const before = structuredClone(rules);
    const next = restrictView(rules, directory, "R");
    expect(next).toEqual({
      ...before, "@everyone": { send: false, view: false }, R: { view: true, connect: false },
    });
    expect(rules).toEqual(before);
    expect(restrictView(next, directory, "R")).toBe(next);
    for (const id of ["Member", "Recruit", "Guest", "@everyone", "@pilot:server", "former", "Pilots"]) {
      expect(restrictView(rules, directory, id)).toBe(rules);
    }
    expect(restrictView(rules, { ...directory, owner: false }, "R")).toBe(rules);
  });

  it("lists rooms in saved order and hides independent channels under hidden categories", () => {
    const categories = structuredClone(saved);
    categories[0].rules = { "@everyone": { view: false }, R: { view: true } };
    const snapshot = { ...state, categories };
    const before = structuredClone(snapshot);
    const rows = previewServer(snapshot, roles, "@everyone")!;
    expect(rows.map((row) => [row.id, row.visible])).toEqual([
      ["c", false],
      ["a", false],
      ["b", false],
      ["d", true],
      ["e", true],
    ]);
    expect(rows[1].source).toContain("Inherited from Crew");
    expect(rows[1].reasons.view).toBe("@everyone");
    expect(rows[2].source).toContain("Independent");
    expect(rows[2].rights.view).toBe(true);
    expect(rows[2].reasons.view).toBe("Default");
    expect(rows[2].hiddenBy).toBe("Crew");
    expect(previewServer(snapshot, roles, "R")!.every((row) => row.visible)).toBe(true);
    expect(snapshot).toEqual(before);
  });

  it("separates discovery from View for a role and the actual member, including legacy servers", () => {
    const categories = structuredClone(saved);
    categories[0].rules = { "@everyone": { view: false }, R: { view: true } };
    categories[0].channels[1].rules["@pilot:server"] = { view: false };
    const snapshot = {
      ...state, categories, channelAccess: { published: ["c", "b"], archived: ["e"] },
    };
    const discovery = (subject: string) =>
      previewServer(snapshot, roles, subject)!.map((r) => r.discovery);
    expect(discovery("R")).toEqual([
      "Discoverable", "Invite-only", "Discoverable", "Invite-only", "Hidden",
    ]);
    expect(discovery("@pilot:server")[2]).toBe("Hidden");
    expect(discovery("@everyone").slice(0, 3)).toEqual(["Hidden", "Hidden", "Hidden"]);
    expect(previewServer(state, roles, "R")![1].discovery).toBe("Listing unavailable");
  });

  it("hides archived rooms without rewriting saved View decisions or hiding siblings", () => {
    const snapshot = { ...state, channelAccess: { archived: ["b", "e"], published: [] } };
    const rows = previewServer(snapshot, roles, "R")!;
    expect(rows.filter(row => row.visible).map(row => row.id)).toEqual(["c", "a", "d"]);
    expect(rows[2]).toMatchObject({
      archived: true, visible: false, rights: { view: true }, reasons: { view: "Role: Pilots" },
    });
    expect(rows[4]).toMatchObject({ archived: true, rights: { view: true }, source: "Inherited from Desk" });
    expect(previewServer(state, roles, "R")!.every(row => row.visible)).toBe(true);
  });

  it("explains discovery, invitation and View denial in the read-only server preview", () => {
    const categories = structuredClone(saved);
    categories[0].channels[1].rules["@pilot:server"] = { view: false };
    const snapshot = {
      ...state, categories, channelAccess: { published: ["c", "b"], archived: [] },
    };
    const rows = previewServer(snapshot, roles, "@pilot:server")!;
    const html = renderToStaticMarkup(createElement(ServerPreview, {
      rows, subject: "@pilot:server", revision: state.revision, close() {},
    }));
    expect(html).toContain("1 discoverable · 3 invite-only · 1 hidden");
    expect(html).toMatch(/data-discovery="Discoverable"[^>]*>.*?Discoverable.*?Crew/);
    expect(html).toMatch(/data-discovery="Invite-only"[^>]*>.*?Invite-only.*?Briefing/);
    expect(html).toMatch(/data-discovery="Hidden"[^>]*>.*?Orders.*?View: Deny.*?Member: @pilot:server/);
    expect(html).toContain("not listed");
    expect(html).toContain("Matrix membership");
  });

  it("labels archived items and counts them and children of hidden categories as hidden", () => {
    const snapshot = { ...state, channelAccess: { archived: ["a", "d"], published: [] } };
    const rows = previewServer(snapshot, roles, "@everyone")!;
    const html = renderToStaticMarkup(createElement(ServerPreview, {
      rows, subject: "@everyone", revision: state.revision, close() {},
    }));
    expect(html).toContain("2 visible · 3 hidden");
    expect(html).toContain('data-visible="false">Hidden · Archived</strong> Text · <bdi>Briefing</bdi>');
    expect(html).toContain('data-visible="false">Hidden · Archived</strong> Category · <bdi>Desk</bdi>');
    expect(html).toContain("Not listed under hidden category: <bdi>Desk</bdi>");
    expect(html).toContain("Inherited from Crew</bdi> · View: Allow");
  });

  it("traces conflicts in order: @everyone, role denies, role allows, member", () => {
    const directory = structuredClone(roles);
    directory.roles.push(
      { ...roles.roles[1], id: "A", name: "Aces" },
      { ...roles.roles[1], id: "G", name: "Guests" },
    );
    const pilot = "@pilot:server";
    directory.members[0].roles = ["A", "G", "R"];
    const categories = structuredClone(saved);
    categories[0].rules = {
      "@everyone": { view: false, invite: true },
      R: { view: true, send: true, invite: false },
      A: { view: true },
      G: { view: false, send: false },
      [pilot]: { send: false },
      "@unrelated:server": { invite: true },
    };
    const snapshot = { ...state, categories };
    const room = previewServer(snapshot, directory, pilot)![1];
    expect(room.visible).toBe(true);
    expect(room.reasons).toMatchObject({
      view: "Role: Aces",
      send: `Member: ${pilot}`,
      invite: "Role: Pilots",
    });
    expect(room.rights).toMatchObject({ view: true, send: false, invite: false });
    expect(room.conflicts).toEqual({
      view: { deny: ["@everyone", "Role: Guests"], allow: ["Role: Pilots", "Role: Aces"] },
      send: { deny: ["Role: Guests", `Member: ${pilot}`], allow: ["Role: Pilots"] },
      invite: { allow: ["@everyone"], deny: ["Role: Pilots"] },
    });
    const role = previewServer(snapshot, directory, "R")![1];
    expect(role.conflicts.view).toEqual({ deny: ["@everyone"], allow: ["Role: Pilots"] });
    expect(role.conflicts.send).toBeUndefined();
    expect(role.rights.send).toBe(true);
  });

  it("ignores unprotected elevated grants, not denies, and bypasses ACLs for the owner", () => {
    const directory = structuredClone(roles);
    directory.members.push({ account: state.actor, roles: ["R"], owner: true });
    directory.roles.push({ ...roles.roles[1], id: "P", name: "Lead", permissions: ["audit"] });
    const categories = structuredClone(saved);
    const pilot = "@pilot:server";
    categories[0].rules = {
      "@everyone": { moderate: true, kick: true, move: true, manage: false, view: false },
      R: { ban: true, mute: true, deafen: true, manage: true, invite: true, kick: false },
      P: { manage: true },
      [pilot]: { manage: true },
      [state.actor]: { view: false },
    };
    const snapshot = { ...state, categories };
    const role = previewServer(snapshot, directory, "R")![0];
    expect(role.rights).toEqual({ ...baseline, view: false, invite: true });
    expect(role.reasons.kick).toBe("Role: Pilots");
    expect(role.conflicts).toEqual({});
    expect(previewServer(snapshot, directory, "P")![0].rights.manage).toBe(true);
    expect(previewServer(snapshot, directory, pilot)![0].rights.manage).toBe(true);
    for (const room of previewServer(snapshot, directory, state.actor)!) {
      expect(room.visible).toBe(true);
      expect(room.conflicts).toEqual({});
      for (const key of channelRights) {
        expect(room.rights[key]).toBe(true);
        expect(room.reasons[key]).toBe("Community owner");
      }
    }
  });

  it("never previews starter labels as custom roles or uses their overrides for members", () => {
    const directory = structuredClone(roles);
    directory.roles.push({ ...roles.roles[1], id: "Member", name: "Member" });
    directory.members[0].roles = ["Member"];
    const categories = structuredClone(saved);
    categories[0].rules = { "@everyone": { view: false }, Member: { view: true } };
    const snapshot = { ...state, categories, channelAccess: { published: ["c"], archived: [] } };
    expect(previewServer(snapshot, directory, "Member")).toBeNull();
    expect(previewServer(snapshot, directory, "@pilot:server")![0].discovery).toBe("Hidden");
  });

  it("rejects missing subjects and mismatched owners or revisions", () => {
    expect(previewServer(state, roles, "former")).toBeNull();
    expect(previewServer(state, { ...roles, revision: 2 }, "R")).toBeNull();
    expect(previewServer(state, { ...roles, actor: "@other:server" }, "R")).toBeNull();
    expect(previewServer({ ...state, owner: false }, roles, "R")).toBeNull();
    expect(previewServer(state, { ...roles, owner: false }, "R")).toBeNull();
  });

  const render = (categories: Category[]) =>
    renderToStaticMarkup(
      createElement(LayoutEditor, {
        state: { ...state, categories },
        roles,
        dirty() {},
        async save() {
          throw new Error("unexpected save");
        },
        async inspect() {
          throw new Error("unexpected inspection");
        },
      }),
    );

  const warning = "members may keep chat or voice access in independent channels";
  const enforced = "Independent channels require both category and channel View, even for existing members";
  it.each([undefined, false, true])("explains independent access in the editor and both previews (roleSidebar: %s)", (roleSidebar) => {
    const categories = structuredClone(saved);
    categories[0].rules = { "@everyone": { view: false } };
    const snapshot = { ...state, categories, channelAccess: { published: ["c", "b"], archived: [] } };
    const editor = renderToStaticMarkup(createElement(LayoutEditor, {
      state: snapshot, roles, roleSidebar, dirty: vi.fn(), inspect: vi.fn(), save: vi.fn(),
    }));
    const rows = previewServer(snapshot, roles, "@everyone")!;
    const previews = [false, true].map(draft => renderToStaticMarkup(createElement(ServerPreview, {
      rows, draft, roleSidebar, subject: "@everyone", revision: state.revision, close() {},
    })));
    for (const html of [editor, ...previews]) {
      expect(html.includes(warning)).toBe(roleSidebar !== true);
      expect(html.includes(enforced)).toBe(roleSidebar === true);
      if (!roleSidebar) expect(html).toContain("Deny View on each independent channel");
    }
    for (const html of previews) expect(html).toContain("Hidden refers to discovery");
  });

  it("stages role View on the category and independent channel, then saves only after review", () => {
    const save = vi.fn(async () => {});
    const dirty = vi.fn();
    const channelAccess = { published: ["c", "a"], archived: [] };
    const snapshot = { ...state, channelAccess };
    const initial = structuredClone(snapshot);
    function Probe() {
      const [step, advance] = useState(0);
      const tree = LayoutEditor({
        state: snapshot, roles, dirty, save, inspect: async () => { throw Error("unexpected"); },
      });
      const preset = find(tree, "Restrict View to role");
      const choose = find(tree, "order")!.choose!;
      if (step === 0) {
        expect(preset?.disabled).toBe(true);
        find(tree, "Role or member")!.onChange!({ target: { value: "R" } });
      }
      if (step === 1) {
        expect(preset?.disabled).toBe(false);
        preset!.onClick!();
      }
      if (step === 2) {
        expect(preset?.disabled).toBe(true);
        expect(dirty).toHaveBeenCalledWith(true);
        choose("a");
      }
      if (step === 3) {
        expect(preset).toBeUndefined();
        choose("b");
      }
      if (step === 4) {
        // Room navigation resets the inspection target, never reuses Pilots.
        expect(preset?.disabled).toBe(true);
        find(tree, "Role or member")!.onChange!({ target: { value: "R" } });
      }
      if (step === 5) preset!.onClick!();
      if (step === 6) {
        expect(find(tree, "Save changes")).toBeUndefined();
        find(tree, "Preview changes")!.onClick!();
      }
      if (step === 8) return tree;
      expect(save).not.toHaveBeenCalled();
      if (step === 7) find(tree, "Save changes")!.onClick!();
      advance(step + 1);
      return null;
    }
    const html = renderToStaticMarkup(createElement(Probe));
    const review = html.split("</section>")[0];
    expect(review).toContain(warning);
    expect(review).toContain("Independent channels: Orders (voice, b)");
    expect(html).toContain("Applies to synced channels: Briefing");
    expect(html).toContain("Crew / Orders (b) · @everyone · View: Inherit → Deny");
    expect(html).toContain("Crew (c) · Pilots (R) · View: Inherit → Allow");
    expect(save).toHaveBeenCalledOnce();
    const expected = structuredClone(saved);
    expected[0].rules["@everyone"].view = false;
    expected[0].rules.R = { view: true };
    expected[0].channels[1].rules["@everyone"] = { view: false };
    expect(save).toHaveBeenCalledWith(expected);
    expect(snapshot).toEqual(initial);
  });

  it("shows the draft category gate above an allowed independent room without changing saved access", () => {
    const snapshot = { ...state, channelAccess: { published: ["c", "b"], archived: [] } };
    const save = vi.fn();
    function Probe() {
      const [step, advance] = useState(0);
      const tree = LayoutEditor({ state: snapshot, roles, dirty() {}, save, inspect: vi.fn() });
      if (step === 0) find(tree, "Role or member")!.onChange!({ target: { value: "R" } });
      if (step === 1) find(tree, "Restrict View to role")!.onClick!();
      if (step === 2) {
        find(tree, "order")!.choose!("b");
        find(tree, "Role or member")!.onChange!({ target: { value: "@everyone" } });
      }
      if (step === 3) return tree;
      advance(step + 1);
      return null;
    }
    const html = renderToStaticMarkup(createElement(Probe));
    expect(html).toContain('data-discovery="Hidden"');
    expect(html).toContain("Draft · Hidden from discovery");
    expect(html).toContain(warning);
    expect(html).toMatch(/Draft.*?Category View: Deny.*?@everyone.*?Channel View: Allow.*?Default/);
    expect(html).toContain("Preview draft as");
    expect(html).toContain("Inspect saved access");
    expect(html).toContain("View overrides: <bdi>Pilots (R): Allow");
    expect(save).not.toHaveBeenCalled();
  });

  it("offers exact role and member IDs, all rights and a separate saved inspector", () => {
    const html = render(saved);
    expect(html.match(/<option value="@everyone"/g)).toHaveLength(1);
    expect(html).toContain('value="R"');
    expect(html).toContain('value="@pilot:server"');
    expect(html).toContain("former");
    expect(html).toMatch(/data-right="manage"[^]*?<option disabled="">Allow/);
    expect(html).toMatch(/data-right="invite"[^]*?<option>Allow/);
    expect(html).toContain("Inspect saved access");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Preview server as .*@everyone/);
    expect(html).not.toContain('aria-label="Server preview"');
    expect(html).toContain("Preview changes");
    expect(html).not.toContain("Save changes");
    for (const right of channelRights) expect(html).toContain(`data-right="${right}"`);
  });
  it("explains optional listing and the difference between role and member simulations", () => {
    const stateWithListings = { ...state, channelAccess: { published: [], archived: [] } };
    const html = renderToStaticMarkup(createElement(LayoutEditor, {
      state: stateWithListings, roles, save: vi.fn(), inspect: vi.fn(), dirty: vi.fn(),
    }));
    expect(html).toContain("Channels → List by permissions");
    expect(html).toContain("Choose a member to include all their roles and overrides");
    expect(html).toContain('data-discovery="Invite-only"');
    expect(html).not.toContain("List all in category");
  });

  it("teaches custom role setup without treating starter labels as roles or offering legacy listings", () => {
    const starters = ["@everyone", "Guest", "Member", "Recruit"].map((id) => ({
      ...roles.roles[0], id, name: id,
    }));
    const html = renderToStaticMarkup(createElement(LayoutEditor, {
      state, roles: { ...roles, roles: starters }, save: vi.fn(), inspect: vi.fn(), dirty: vi.fn(),
    }));
    expect(html).toContain("Community roles → Create role");
    expect(html).toContain("Leave Community permissions unchecked");
    expect(html).toContain("Role assignments");
    expect(html).toContain("Guest, Member and Recruit");
    expect(html).not.toMatch(/<option value="(Guest|Member|Recruit)"/);
    expect(html).toContain("server update");
    expect(html).not.toContain("List by permissions");
  });

  it("reviews saved category and independent View rules before publishing only the checked room and parent", () => {
    const saveAccess = vi.fn(async () => {});
    const saveOrder = vi.fn();
    const categories = structuredClone(saved);
    categories[0].rules = { "@everyone": { view: false }, R: { view: true } };
    categories[0].channels[1].rules["@pilot:server"] = { view: false };
    const snapshot = { ...state, categories, channelAccess: { published: [], archived: [] } };
    function Probe() {
      const [step, advance] = useState(0);
      const tree = ChannelOrganizer({ state: snapshot, busy: false, dirty() {}, saveOrder, saveAccess });
      if (step === 0) find(tree, "List channel Orders")!.onChange!({ target: { value: "on" } });
      if (step === 1) {
        expect(find(tree, "Save changes")).toBeUndefined();
        find(tree, "Preview changes")!.onClick!();
      }
      if (step === 2) {
        expect(saveAccess).not.toHaveBeenCalled();
        find(tree, "Save changes")!.onClick!();
        return tree;
      }
      advance(step + 1);
      return null;
    }
    const html = renderToStaticMarkup(createElement(Probe));
    expect(html).toContain("List by permissions · Crew / Orders (b)");
    expect(html).toContain(warning);
    expect(html).toContain("Category View · @everyone: Deny · R: Allow");
    expect(html).toContain("Independent View · @everyone: Allow (default) · R: Allow; @pilot:server: Deny");
    expect(html).not.toContain("Briefing");
    expect(saveAccess).toHaveBeenCalledExactlyOnceWith({ published: ["c", "b"], archived: [] });
    expect(saveOrder).not.toHaveBeenCalled();
    expect(snapshot.channelAccess.published).toEqual([]);
  });

  it("handles an empty layout without offering a write", () => {
    expect(render([])).toContain("No categories");
    expect(render([])).not.toContain("Save changes");
  });
});
