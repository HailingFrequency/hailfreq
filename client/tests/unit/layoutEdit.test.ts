import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LayoutEditor } from "../../src/renderer/components/LayoutEditor";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import { channelRights } from "../../src/renderer/matrix/layoutTypes";
import { describe, expect, it } from "vitest";
import type { Category } from "../../src/renderer/matrix/layoutTypes";
import {
  moveItem,
  previewChanges,
  previewServer,
  isStale,
  setRule,
  setSync,
  baseline,
} from "../../src/renderer/matrix/layoutEdit";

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
    next[0].rules = setRule(saved[0].rules, "@everyone", "view", false);
    const changes = previewChanges(saved, next).join("\n");
    expect(changes).toMatch(/Crew.*@everyone.*View.*Inherit → Deny/);
    expect(changes).toContain("Briefing");
    expect(changes).not.toContain("Orders");
    const b = next[0].channels[1];
    next[0].channels[1] = setSync(next[0], b, true);
    expect(previewChanges(saved, next).join("\n")).toMatch(/Orders.*Independent → Synced/);
    expect(previewChanges(saved, next).join("\n")).toMatch(/Orders.*R.*View.*Allow → Inherit/);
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
  it("handles an empty layout without offering a write", () => {
    expect(render([])).toContain("No categories");
    expect(render([])).not.toContain("Save changes");
  });
});
