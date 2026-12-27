import { it, expect } from "vitest";
import {
  roomRoutes,
  currentEvent,
  preference,
  routeLabel,
  canUseRoute,
} from "../../src/renderer/components/communityModel";
const voice = (id: string, owner: string) => ({
  type: "voice" as const,
  name: "Main",
  id,
  netId: owner,
  children: [],
});
const a = {
  type: "net" as const,
  id: "!a",
  name: "General",
  children: [
    voice("!old", "!a"),
    { ...voice("!new", "!a"), name: "Bravo", voiceRoomId: "!new" },
  ],
};
const b = { ...a, id: "!b", children: [voice("!voice", "!b")] };
it("disambiguates names and maps each child to its real call", () => {
  const r = roomRoutes([a, b]);
  expect(r.map((x) => x.id)).toEqual(["!a", "!new", "!b"]);
  expect(routeLabel(r, "!a")).toContain("!a");
  expect(routeLabel(r, "!b")).toContain("!b");
  expect(routeLabel(r, "!new")).toContain("Bravo");
});
it("drops access when parent or independent call was left", () => {
  const rooms = roomRoutes([a]);
  const joined = new Set(["!a", "!new"]);
  const can = (id: string) => canUseRoute(rooms, id, (r) => joined.has(r));
  expect(can("!new")).toBe(true);
  joined.delete("!new");
  expect(can("!new")).toBe(false);
  expect(can("!a")).toBe(true);
  joined.add("!new");
  joined.delete("!a");
  expect(can("!new")).toBe(false);
  expect(can("!unknown")).toBe(false);
});
it("keeps the selected active event, not a completed one", () => {
  const event = (id: string, state: string) => ({ id, state, name: id }) as any;
  const ops = [
    event("past", "completed"),
    event("a", "planning"),
    event("b", "active"),
  ];
  expect(currentEvent(ops, "a")?.id).toBe("a");
  expect(currentEvent(ops, "past")?.id).toBe("b");
  expect(currentEvent([], null)).toBeNull();
});
it("scopes appearance to server and identity", () => {
  expect(preference("one", "@rock:a")).not.toBe(preference("two", "@rock:a"));
  expect(preference("one", "@rock:a")).not.toBe(preference("one", "@rock:b"));
});
