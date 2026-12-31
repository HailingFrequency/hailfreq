import { Children, createElement, isValidElement, type ReactNode, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi } from "vitest";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import type { Category, LayoutState, Rules } from "../../src/renderer/matrix/layoutTypes";
import { ViewAccess } from "../../src/renderer/components/ViewAccess";
import { LayoutEditor, Order } from "../../src/renderer/components/LayoutEditor";

const roles: RoleState = {
  actor: "@owner:test",
  revision: 14,
  owner: true,
  initialized: true,
  canSetup: false,
  access: [],
  own: [],
  rank: 0,
  audit: [],
  roles: ["@everyone", "Member", "Council", "Leader", "Scout"].map((name) => ({
    id: name,
    name,
    permissions: [],
    color: "#9075ff",
    separate: false,
    icon: "",
  })),
  members: [
    { account: "@pat:test", roles: ["Council"], owner: false },
    { account: "@sam:test", roles: ["Member"], owner: false },
  ],
};
const restriction: Rules = {
  "@everyone": { view: false },
  Council: { view: true },
  Leader: { view: true },
  Scout: { send: false },
};
const category: Category = { id: "!leaders", name: "Leadership", rules: restriction, channels: [] };
const state: LayoutState = {
  owner: true,
  actor: roles.actor,
  revision: 14,
  categories: [category],
  channelAccess: { published: [], archived: [] },
};
function render(snapshot = state) {
  return renderToStaticMarkup(
    createElement(LayoutEditor, {
      state: snapshot,
      roles,
      roleSidebar: true,
      inspect: vi.fn(),
      save: vi.fn(),
      dirty: vi.fn(),
    }),
  );
}
function summary(html: string) {
  const parts = html.split("<summary>Advanced permissions</summary>");
  expect(parts.length).toBe(2);
  return parts[0].split('aria-label="Who can view"')[1];
}
it("shows Leadership's two actual View allows before the inspector, without treating a Send rule as access", () => {
  const html = render();
  const panel = summary(html);
  expect(panel).toContain("Private category");
  expect(panel).toContain("Invite-only");
  expect(panel).toContain("Council");
  expect(panel).toContain("Leader");
  expect(panel).not.toContain("Scout");
  expect(panel).toContain("@everyone");
  expect(panel).toContain("Add role or member");
  expect(panel).not.toContain("Role or member</");
  expect(html).not.toMatch(/<details[^>]*open[^>]*><summary>Advanced/);
});

function card(rules: Rules, child?: Rules | "synced", archived = false) {
  const channel = child && {
    id: "!child",
    name: "Planning",
    kind: "text" as const,
    synced: child === "synced",
    rules: child === "synced" ? {} : child,
  };
  return renderToStaticMarkup(
    createElement(ViewAccess, {
      state: {
        ...state,
        channelAccess: {
          published: ["!leaders", "!child"],
          archived: archived ? ["!leaders"] : [],
        },
      },
      roles,
      category: { ...category, rules },
      channel,
      locked: false,
      draft: false,
      copy: vi.fn(),
      change: vi.fn(),
    }),
  );
}
it("shows public access as @everyone plus exceptions, not all the unrelated roles", () => {
  const html = card({ Scout: { view: false }, "@pat:test": { view: false } });
  expect(html).toContain("Public category");
  expect(html).toContain("Listed");
  expect(html).toContain("@everyone");
  expect(html).not.toContain("Council");
  expect(html).toContain("Scout");
  expect(html).toContain("@pat:test");
  expect(html).toContain("Make private");
});
it("uses the intersection of independent and parent access, not just one ACL", () => {
  const html = card(restriction, {
    "@everyone": { view: false },
    Leader: { view: true },
    Scout: { view: true },
  });
  expect(html).toContain("Private channel");
  expect(html).toContain("Leader");
  expect(html).toContain("Category blocks");
  expect(html).toContain("Scout");
  expect(html).toContain("Channel blocks");
  expect(html).toContain("Council");
  expect(card(restriction, {})).toContain("From category");
});
it("shows synced rules without editing siblings and keeps archived rooms distinct", () => {
  const inherited = card(restriction, "synced");
  expect(inherited).toContain("Council");
  expect(inherited.match(/Make independent copy/g)).toHaveLength(1);
  expect(inherited).not.toContain("Add role or member");
  const html = card(restriction, "synced", true);
  expect(html).toContain("Archived");
  expect(html.match(/Make independent copy/g)).toHaveLength(1);
  expect(html).not.toContain("Roles with access");
});

it("counts neither a member deny nor an allow blocked by the parent as access", () => {
  const html = card(restriction, {
    "@everyone": { view: false },
    "@sam:test": { view: true },
    Council: { view: true },
    "@pat:test": { view: false },
  });
  expect(html).toContain("Check member access");
  expect(html).toContain("@pat:test");
  expect(html).toContain("@sam:test");
  expect(html).toContain("0 of 2");
});
it("names individual exceptions separately from roles, including blocked members", () => {
  const html = card({ ...restriction, "@pat:test": { view: false }, "@sam:test": { view: true } });
  expect(html).toContain("Member exceptions");
  expect(html).toContain("1 of 2");
  expect(html).toContain("Reset View for @pat:test");
  expect(html).toContain("Reset View for @sam:test");
});

it("counts a member combining distinct roles at the parent and channel even if neither role alone is sufficient", () => {
  const both = {
    ...roles,
    members: [{ account: "@mixed:test", owner: false, roles: ["Leader", "Scout"] }],
  };
  const channel = {
    id: "!voice",
    name: "Meeting",
    kind: "voice" as const,
    synced: false,
    rules: { "@everyone": { view: false }, Scout: { view: true } },
  };
  const html = renderToStaticMarkup(
    createElement(ViewAccess, {
      state,
      roles: both,
      channel,
      category,
      locked: false,
      draft: false,
      copy: vi.fn(),
      change: vi.fn(),
    }),
  );
  expect(html).toContain("1 of 1");
  expect(html).toContain("No single role");
});

type Control = {
  choose?: (id: string) => void;
  children?: ReactNode;
  "aria-label"?: string;
  disabled?: boolean;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
};
function control(tree: ReactNode, name: string): Control | undefined {
  for (const n of Children.toArray(tree)) {
    if (!isValidElement<Control>(n)) continue;
    if (n.type === Order && name === "order") return n.props;
    if (n.type === ViewAccess && name === "access") return n.props;
    if (n.props["aria-label"] === name || n.props.children === name) return n.props;
    const hit = control(n.props.children, name);
    if (hit) return hit;
  }
}
it.each(["Leader", "@sam:test"])(
  "adding %s preserves Council, other rights and private defaults",
  (who) => {
    const before = {
      "@everyone": { view: false },
      Council: { view: true },
      Leader: { send: false },
      "@sam:test": { speak: false },
    };
    const change = vi.fn();
    function Probe() {
      const [step, advance] = useState(0);
      const tree = ViewAccess({
        category: { ...category, rules: before },
        roles,
        state,
        change,
        copy: vi.fn(),
        locked: false,
        draft: false,
      });
      if (step === 0) {
        control(tree, "Add role or member")!.onClick!();
        advance(1);
      }
      if (step === 1) {
        expect(control(tree, "Allow View for Council")?.disabled).toBe(true);
        expect(control(tree, "Allow View for Member")).toBeUndefined();
        control(tree, `Allow View for ${who}`)!.onClick!();
        advance(2);
      }
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    expect(change).toHaveBeenCalledExactlyOnceWith({
      ...before,
      [who]: { ...before[who as keyof typeof before], view: true },
    });
  },
);

it("can copy and review independent rules before restoring an archived synced channel", () => {
  const child = { id: "!child", name: "Planning", kind: "text" as const, synced: true, rules: {} };
  const snapshot = {
    ...state,
    categories: [{ ...category, channels: [child] }],
    channelAccess: { published: [], archived: [child.id] },
  };
  const save = vi.fn();
  function Probe() {
    const [step, advance] = useState(0);
    const tree = LayoutEditor({ state: snapshot, roles, dirty: vi.fn(), inspect: vi.fn(), save });
    const panel = ViewAccess(control(tree, "access") as Parameters<typeof ViewAccess>[0]);
    if (step === 0) control(tree, "order")!.choose!(child.id);
    if (step === 1) {
      const copy = control(panel, "Make independent copy");
      expect(copy).toBeDefined();
      copy!.onClick!();
    }
    if (step === 2) control(tree, "Role or member")!.onChange!({ target: { value: "Scout" } });
    if (step === 3) control(tree, "Restrict View to role")!.onClick!();
    if (step === 4) control(tree, "Preview changes")!.onClick!();
    if (step === 5) return tree;
    advance(step + 1);
    return null;
  }
  const html = renderToStaticMarkup(createElement(Probe));
  expect(summary(html)).toContain("Archived");
  expect(html).not.toContain("Make independent copy");
  expect(html).toContain("Planning (!child) · Synced → Independent");
  expect(html).toContain("Planning (!child) · Scout · View: Inherit → Allow");
  expect(snapshot.channelAccess.archived).toEqual([child.id]);
  expect(save).not.toHaveBeenCalled();
});

const next = { id: "next", name: "General", rules: {}, channels: [] };
const snapshot = { ...state, categories: [category, next] };

it("keeps the initially selected room and inspected role when reordering the draft", () => {
  function Probe() {
    const [step, advance] = useState(0);
    const tree = LayoutEditor({ state: snapshot, roles, dirty: vi.fn(), inspect: vi.fn(), save: vi.fn() });
    const order = Order(control(tree, "order") as Parameters<typeof Order>[0]);
    if (step === 0) control(tree, "Role or member")!.onChange!({ target: { value: "Scout" } });
    if (step === 1) control(order, "Move Leadership down")!.onClick!();
    if (step === 2) return tree;
    advance(step + 1);
    return null;
  }
  const html = renderToStaticMarkup(createElement(Probe));
  expect(html.indexOf('data-room="next"')).toBeLessThan(html.indexOf('data-room="!leaders"'));
  expect(html).toContain('data-room="!leaders" data-current="true"');
  expect(html).toContain("Overrides · <bdi>Scout</bdi>");
  expect(html).toContain("Unsaved changes");
});

it("resets the inspected role when refresh removes the selected room", () => {
  function Probe() {
    const [step, advance] = useState(0);
    const current = step < 2 ? snapshot : { ...state, revision: 15 };
    const tree = LayoutEditor({
      state: current, roles: { ...roles, revision: current.revision },
      dirty: vi.fn(), inspect: vi.fn(), save: vi.fn(),
    });
    if (step === 0) control(tree, "order")!.choose!(next.id);
    if (step === 1) control(tree, "Role or member")!.onChange!({ target: { value: "Scout" } });
    if (step === 2) return tree;
    advance(step + 1);
    return null;
  }
  const html = renderToStaticMarkup(createElement(Probe));
  expect(html).toContain('data-room="!leaders" data-current="true"');
  expect(html).toContain("Overrides · <bdi>@everyone</bdi>");
});

it("scopes the draft badge to the edited category, not the next unrelated room", () => {
  function Probe() {
    const [step, advance] = useState(0);
    const tree = LayoutEditor({
      state: snapshot,
      roles,
      roleSidebar: true,
      dirty: vi.fn(),
      inspect: vi.fn(),
      save: vi.fn(),
    });
    if (step === 0) control(tree, "Role or member")!.onChange!({ target: { value: "Scout" } });
    if (step === 1) control(tree, "Restrict View to role")!.onClick!();
    if (step === 2) control(tree, "order")!.choose!("next");
    if (step === 3) return tree;
    advance(step + 1);
    return null;
  }
  const html = renderToStaticMarkup(createElement(Probe));
  expect(summary(html)).toContain("Public category");
  expect(summary(html)).not.toContain(">Draft<");
  expect(html).toContain("Unsaved changes");
});
