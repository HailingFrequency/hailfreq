import { afterEach, expect, test, vi } from "vitest";
import {
  snapshot,
  restore,
  loadTemplates,
  saveTemplates,
  clearTemplates,
} from "../../src/renderer/matrix/fleetTemplates";
const seats = ["@pilot:one", "@gunner:one", "@unassigned:one"].map(
  (userId, i) => ({
    userId,
    shipId: i === 2 ? "" : "Galaxy",
    role: i === 0 ? "Ship lead" : "",
    orders: i === 0,
    circuitId: "!private:one",
  }),
);
test("empty hulls and roles survive but no rooms or grants; exact current identities only", () => {
  const saved = snapshot("  Patrol  ", ["Galaxy", "Polaris"], seats);
  expect(saved).toEqual({
    name: "Patrol",
    ships: ["Galaxy", "Polaris"],
    crew: [
      { userId: "@pilot:one", shipId: "Galaxy", role: "Ship lead" },
      { userId: "@gunner:one", shipId: "Galaxy", role: "" },
    ],
  });
  const current = [seats[0], { ...seats[1], userId: "@gunner:two" }];
  expect(restore(saved, current)).toEqual([
    { ...seats[0], orders: false, circuitId: "" },
    {
      userId: "@gunner:two",
      shipId: "",
      role: "",
      orders: false,
      circuitId: "",
    },
  ]);
  expect(current[0].orders).toBe(true);
});
const me = "@one:test",
  org = "!alpha:test",
  other = "!other:test";
const patrol = snapshot("Patrol", ["Galaxy"], seats);
const memory = new Map<string, string>();
function start() {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => memory.set(k, v),
    removeItem: (k: string) => memory.delete(k),
    key: (i: number) => [...memory.keys()][i],
    get length() {
      return memory.size;
    },
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  memory.clear();
});
test("separate by commander and organization, clear only this user on logout", () => {
  start();
  saveTemplates(me, org, [], [patrol]);
  expect(loadTemplates(me, org)).toEqual([patrol]);
  expect(loadTemplates(me, other)).toEqual([]);
  expect(loadTemplates("@two:test", org)).toEqual([]);
  saveTemplates(me, other, [], [patrol]);
  saveTemplates("@two:test", org, [], [patrol]);
  clearTemplates(me);
  expect(memory.size).toBe(1);
  expect(loadTemplates("@two:test", org)).toEqual([patrol]);
});
test("reject duplicates, missing ships, invalid roles, stale edits, corrupt storage and quota failures without losing the original", () => {
  start();
  saveTemplates(me, org, [], [patrol]);
  expect(() => saveTemplates(me, org, [], [])).toThrow();
  for (const bad of [
    [patrol, { ...patrol, name: "patrol" }],
    [{ ...patrol, ships: ["Other"] }],
    [{ ...patrol, crew: [...patrol.crew, ...patrol.crew] }],
    [{ ...patrol, crew: [{ ...patrol.crew[0], role: "x".repeat(81) }] }],
  ])
    expect(() => saveTemplates(me, org, [patrol], bad)).toThrow();
  const [key] = memory.keys();
  expect(loadTemplates(me, org)).toEqual([patrol]);
  memory.set(key, "{");
  expect(() => loadTemplates(me, org)).toThrow();
  expect(() => saveTemplates(me, org, [], [patrol])).toThrow();
  expect(memory.get(key)).toBe("{");
  memory.set(key, "[]");
  localStorage.setItem = () => {
    throw new Error("quota");
  };
  expect(() => saveTemplates(me, org, [], [patrol])).toThrow();
  expect(memory.get(key)).toBe("[]");
});
