import { Children, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Role, RoleState } from "../../src/renderer/matrix/communityRoles";
import type { LayoutState, Rules } from "../../src/renderer/matrix/layoutTypes";
import {
  previewServer, restrictView, previewChanges, replaceRequirements, reviewedCategories, setSync, viewOverrides,
} from "../../src/renderer/matrix/layoutEdit";
import { validLayout } from "../../src/renderer/matrix/layoutApi";
import { exportLayout, parseLayout } from "../../src/renderer/matrix/layoutImport";
import { ViewRequirements } from "../../src/renderer/components/ViewRequirements";
import { LayoutEditor } from "../../src/renderer/components/LayoutEditor";

const actor = "@owner:hf.test";
const account = "@rook:hf.test";
const role = (id: string, kind?: Role["kind"], selfAssignable = false): Role => ({
  id, name: id, permissions: [], icon: "", separate: false, color: "#123456", kind, selfAssignable,
});
const roles = [
  role("Lead", "membership"), role("Old"), role("Pilot", "supplementary"),
  role("Core", "membership"), role("New", "membership"), role("Medic", "supplementary"),
  role("Blue", "vanity"), role("OptIn", "supplementary", true), role("@everyone"),
];
const directory: RoleState = {
  actor, owner: true, revision: 1, rank: -1, canSetup: false, initialized: true,
  own: [], access: [], audit: [], roleKinds: true, roles,
  members: [{ account, owner: false, roles: ["Old", "Lead", "Medic"] },
    { account: actor, owner: true, roles: [] }],
};
const gate: Rules = { "!hf.minimum:Core": { view: true } };
const state: LayoutState = {
  actor, owner: true, revision: 1,
  channelAccess: { published: ["!net", "!call", "!text"], archived: [] },
  categories: [{ id: "!net", name: "Net", rules: gate, channels: [
    { id: "!text", name: "Text", kind: "text", synced: true, rules: {} },
    { id: "!call", name: "Call", kind: "voice", synced: false, rules: {
      "!hf.all:Pilot": { view: true }, "!hf.all:Medic": { view: true },
      Old: { view: true }, [account]: { view: true },
    } },
  ] }],
};

it("matches promotion, parent gating, ANY/ALL, synced and archived policy without mutating ACLs", () => {
  const saved = structuredClone(state);
  const preview = (...ids: string[]) => previewServer(saved, {
    ...directory, members: [{ account, owner: false, roles: ids }],
  }, account)!;
  expect(preview("New", "Old", "Medic", "Pilot").map(r => r.visible)).toEqual([false, false, false]);
  expect(preview("New")[1].reasons.view).toBe("Minimum membership: Core");
  expect(preview("Core", "Medic", "Pilot").every(r => r.visible)).toBe(true);
  expect(preview("Lead", "Medic")[2].reasons.view).toBe("Requires ALL: Pilot, Medic");
  expect(previewServer(saved, directory, actor)!.every(r => r.visible)).toBe(true);
  expect(saved).toEqual(state);
  const parent = saved.categories[0];
  parent.channels[1].rules = { "!hf.any:Medic": { view: true }, "!hf.any:Pilot": { view: true } };
  expect(preview("Lead", "Medic")[2].visible).toBe(true);
  expect(preview("Lead")[2].visible).toBe(false);
  parent.rules["@everyone"] = { view: false };
  expect(preview("Lead", "Pilot").every(r => !r.visible)).toBe(true);
  parent.rules.Old = { view: true };
  saved.channelAccess = { published: ["!net", "!text"], archived: ["!call"] };
  expect(preview("Lead", "Pilot", "Old")[2]).toMatchObject({
    archived: true, visible: false, rights: { view: true }, discovery: "Hidden",
  });
});

it("never grants via self-service, cosmetic or unknown subjects", () => {
  for (const id of ["Blue", "OptIn"]) {
    expect(previewServer(state, directory, id)).toBeNull();
    expect(restrictView(gate, directory, id)).toBe(gate);
  }
  for (const key of ["!hf.minimum:Old", "!hf.any:OptIn", "!hf.any:Blue", "!hf.all:Absent"]) {
    const saved = structuredClone(state);
    saved.categories[0].rules = { [key]: { view: true } };
    expect(previewServer(saved, directory, account)?.[0].visible).toBe(false);
  }
  expect(previewServer(state, { ...directory, roleKinds: undefined }, account)?.[0].visible).toBe(false);
});
it("rejects malformed constraints and leaked metadata before rendering owner or member snapshots", () => {
  expect(validLayout(state)).toBe(true);
  const snapshot = (rules: unknown) => ({ ...state, channelAccess: undefined, categories: [{ ...state.categories[0], rules, channels: [] }] });
  expect(validLayout(snapshot(gate))).toBe(true);
  for (const rules of [
    { ...gate, "!hf.minimum:Lead": { view: true } },
    { "!hf.any:Medic": { view: true }, "!hf.all:Pilot": { view: true } },
    { "!hf.all:Medic": { view: true, invite: false } },
    { "!hf.unknown:Lead": { view: true } }, { "!hf.minimum:": { view: true } },
    { "!hf.any:Medic": {} }, { "!hf.any:Medic": { view: false } },
    { "!hf.any:Medic": { view: 1 } }, { "!hf.any:Medic": null },
  ]) expect(validLayout(snapshot(rules))).toBe(false);
  expect(validLayout({ ...snapshot(gate), owner: false, channelAccess: undefined })).toBe(false);
});

it("refuses native transfer rather than discarding requirements or role classification", () => {
  const input = { version: 1 as const, name: "Crew", categories: state.categories, roles };
  expect(() => exportLayout(input)).toThrow(/requirements/i);
  expect(() => exportLayout({ ...input, categories: [] })).toThrow(/role kinds/i);
  const portable = { version: 1, name: "Crew", roles: [], categories: [
    { id: "c1", name: "Net", rules: gate, channels: [] },
  ] };
  expect(() => parseLayout(JSON.stringify(portable))).toThrow(/requirements/i);
});
it("keeps grants, denies and special rules separate through review, copy and resync", () => {
  const original: Rules = { "@everyone": { view: false, send: true }, [account]: { view: true } };
  const rules = replaceRequirements(original, { minimum: "Core", mode: "any", extras: ["Pilot", "Medic"] });
  expect(rules).toEqual({ ...original, ...gate, "!hf.any:Pilot": { view: true }, "!hf.any:Medic": { view: true } });
  expect(replaceRequirements(rules, { minimum: "", mode: "all", extras: [] })).toEqual(original);
  expect(viewOverrides(rules)).toContain("ANY");
  expect(viewOverrides(rules)).not.toContain("!hf.");
  const saved = state.categories;
  const draft = structuredClone(saved);
  const group = draft[0];
  group.rules = rules;
  const [text, call] = group.channels;
  const copy = setSync(group, text, false);
  expect(copy.rules).toEqual(rules);
  expect(copy.rules).not.toBe(rules);
  const changes = previewChanges(saved, draft).join("\n");
  expect(changes).toMatch(/ANY.*Pilot.*Medic/);
  expect(changes).toContain("Independent channels: Call");
  expect(changes).not.toContain("!hf.");
  group.channels[1] = setSync(group, call, true);
  const review = previewChanges(saved, draft).join("\n");
  expect(review).toMatch(/Call.*ALL.*ANY/);
  expect(reviewedCategories(saved, draft)[0].channels[1]).toMatchObject({
    synced: true, rules: {}, requirementsReviewed: true,
  });
  expect(group.channels[1]).not.toHaveProperty("requirementsReviewed");
  expect(reviewedCategories(saved, saved)).toEqual(saved);
});
it("keeps the default ACL toggle independent of requirements and excludes ineligible roles", () => {
  const render = (snapshot: LayoutState, roles: RoleState) => renderToStaticMarkup(createElement(LayoutEditor, {
    state: snapshot, roles, roleSidebar: true, dirty: vi.fn(), save: vi.fn(), inspect: vi.fn(),
  }));
  const saved = structuredClone(state);
  const html = render(saved, directory);
  expect(html).toContain("Minimum membership");
  expect(html).toContain("Supplementary roles");
  expect(html).toContain("Make private");
  expect(html).toContain("1 of 1 allowed");
  expect(html).not.toMatch(/!hf\.|Blue|OptIn|Allow @everyone/);
  saved.categories[0].rules["@everyone"] = { view: false };
  const denied = render(saved, directory);
  expect(denied).toContain("Allow @everyone");
  expect(denied).toContain("@everyone is denied View");
  expect(denied).toContain("0 of 1 allowed");
  saved.categories[0].rules = {};
  expect(render(saved, { ...directory, roleKinds: undefined })).not.toContain("Minimum membership");
});
it("does not confuse supplementary creation privileges with channel moderation", () => {
  const saved = structuredClone(state);
  const d = structuredClone(directory);
  d.roles.find(r => r.id === "Pilot")!.permissions.push("missions");
  saved.categories[0].rules = { Pilot: { kick: true } };
  expect(previewServer(saved, d, "Pilot")![0].rights.kick).toBe(false);
});
it("locks incompatible snapshots rather than resyncing away unsupported gates", () => {
  const html = renderToStaticMarkup(createElement(LayoutEditor, {
    state, roles: { ...directory, roleKinds: undefined }, dirty: vi.fn(), save: vi.fn(), inspect: vi.fn(),
  }));
  expect(html).toContain("Cannot verify View requirements");
  expect(html).not.toContain("Make private");
});

it("stages a minimum and two supplementary roles in the real controls without touching denies", () => {
  const original = { "@everyone": { view: false }, Old: { send: false } };
  let rules: Rules = original;
  type Control = {
    children?: ReactNode; disabled?: boolean;
    onChange?: (event: { target: { value: string; checked: boolean } }) => void;
  };
  function controls(readOnly = false) {
    const result: Control[] = [];
    function visit(tree: ReactNode) {
      for (const node of Children.toArray(tree)) {
        if (!isValidElement<Control>(node)) continue;
        if (node.props.onChange) result.push(node.props);
        visit(node.props.children);
      }
    }
    visit(ViewRequirements({ roles: directory, rules, readOnly, change: r => { rules = r; } }));
    return result;
  }
  const choose = (index: number, value: string, checked = true) => {
    const input = controls()[index];
    expect(input.disabled).not.toBe(true);
    input.onChange!({ target: { value, checked } });
  };
  expect(controls(true)).toEqual([]);
  expect(controls()).toHaveLength(4);
  choose(0, "Core");
  choose(2, "");
  choose(3, "");
  choose(1, "all");
  expect(rules).toEqual({ ...original, ...gate, "!hf.all:Pilot": { view: true }, "!hf.all:Medic": { view: true } });
  choose(2, "", false);
  choose(3, "", false);
  choose(0, "");
  expect(rules).toEqual(original);
});
