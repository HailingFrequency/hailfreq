import { expect, it } from "vitest";
import { parseLayout } from "../../src/renderer/matrix/layoutImport";
import {
  layoutSaveBytes,
  layoutSaveLimit,
} from "../../src/renderer/matrix/layoutSize";
import type {
  Category,
  LayoutState,
} from "../../src/renderer/matrix/layoutTypes";

const state: LayoutState = {
  actor: "@owner:t",
  owner: true,
  revision: 8,
  categories: [],
};
const bytes = (body: unknown) =>
  new TextEncoder().encode(JSON.stringify(body)).length;
const role = (i: number) => ({
  id: `r${i}`,
  name: `Role ${i}`,
  icon: "",
  color: "#123456",
  separate: false,
  permissions: [],
});
const target: Category = {
  id: "!general:t",
  name: "General",
  rules: {},
  channels: [],
};
const empty = {
  adopt: [],
  kept: new Set<string>(),
  keepRoles: new Map<string, string>(),
  targets: new Map<string, Category>(),
};

it("bounds a valid synced template that grows beyond 1 MiB when merged into an existing net", () => {
  const roles = Array.from({ length: 64 }, (_, i) => role(i + 1));
  const deny = {
    view: false,
    send: false,
    invite: false,
    connect: false,
    speak: false,
    listen: false,
  };
  const source = {
    version: 1,
    name: "Fleet",
    roles,
    categories: [
      {
        id: "c1",
        name: target.name,
        rules: Object.fromEntries(roles.map(({ id }) => [id, deny])),
        channels: Array.from({ length: 200 }, (_, i) => ({
          id: `h${i + 1}`,
          name: `chat-${i}`,
          kind: "text",
          synced: true,
          rules: {},
        })),
      },
    ],
  };
  const { layout } = parseLayout(JSON.stringify(source));
  const cat = layout.categories[0];
  // planImport snapshots the template parent's rules only on new merged children.
  const channels = cat.channels.map((ch) => ({
    ...ch,
    synced: false,
    rules: cat.rules,
  }));
  const rules = Object.fromEntries(
    roles.map((_, i) => [i.toString(16).padStart(24, "0"), deny]),
  );
  const actual = bytes({
    action: "layoutSave",
    revision: state.revision + roles.length,
    categories: [
      {
        ...target,
        channels: channels.map((ch, i) => ({
          ...ch,
          id: `!${String(i).padStart(252, "a")}:t`,
          rules,
        })),
      },
    ],
  });
  expect(layoutSaveLimit).toBe(1048576);
  expect(bytes(source)).toBeLessThan(layoutSaveLimit);
  expect(actual).toBeGreaterThan(layoutSaveLimit);
  expect(layoutSaveBytes(state, { ...empty, layout })).toBeLessThan(
    layoutSaveLimit,
  );
  const bound = layoutSaveBytes(
    { ...state, categories: [target] },
    {
      ...empty,
      targets: new Map([[cat.id, target]]),
      layout: { ...layout, categories: [{ ...cat, channels }] },
    },
  );
  expect(bound).toBe(actual);
});

it("counts the UTF-8 envelope, adopted net and recovered child, without duplicating kept rooms", () => {
  const existing = { ...target, id: "!fleet:t", name: '艦隊 "A"' };
  const kept = {
    id: "!chat:t",
    name: "Chat",
    kind: "text" as const,
    synced: true,
    rules: {},
  };
  const adopted = { ...target, channels: [kept] };
  const linked = { id: '!linked"voice:t' };
  const recovered = {
    id: "h2",
    name: "🛸",
    kind: "voice" as const,
    synced: false,
    rules: {
      "@everyone": { view: false },
      r1: { send: false },
      r2: { speak: false },
    },
  };
  const bound = layoutSaveBytes(
    { ...state, categories: [existing] },
    {
      adopt: [adopted],
      targets: new Map([["c1", adopted]]),
      kept: new Set(["h1"]),
      recover: new Map([["h2", linked]]),
      keepRoles: new Map([["r1", "prior"]]),
      layout: {
        version: 1,
        name: "Fleet",
        roles: [role(1), role(2)],
        categories: [
          { ...target, id: "c1", channels: [{ ...kept, id: "h1" }, recovered] },
        ],
      },
    },
  );
  const saved = {
    ...recovered,
    id: linked.id,
    rules: {
      "@everyone": { view: false },
      prior: { send: false },
      ["b".repeat(24)]: { speak: false },
    },
  };
  expect(bound).toBe(
    bytes({
      action: "layoutSave",
      revision: 10, // adoption and one new role
      categories: [existing, { ...adopted, channels: [kept, saved] }],
    }),
  );
  expect(adopted.channels).toEqual([kept]);
});

it("does not budget a nonexistent layoutSave for a roles-only import", () => {
  const bound = layoutSaveBytes(
    { ...state, categories: [target] },
    {
      ...empty,
      layout: { version: 1, name: "Fleet", roles: [role(1)], categories: [] },
    },
  );
  expect(bound).toBe(0);
});
