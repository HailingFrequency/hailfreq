import { expect, it } from "vitest";
import type { RoleState } from "../../src/renderer/matrix/communityRoles";
import { parseLayout } from "../../src/renderer/matrix/layoutImport";
import { planImport } from "../../src/renderer/matrix/layoutMerge";

function rolePlan(name: string, existing: string) {
  const role = {
    name,
    id: "r1",
    color: "#cddddd",
    permissions: [],
    icon: "",
    separate: false,
  };
  const state = {
    actor: "@a:example.test",
    revision: 4,
    owner: true,
    categories: [],
  };
  const roles = {
    ...state,
    roles: [{ ...role, name: existing, id: "existing-id", color: "#998877" }],
  } as unknown as RoleState;
  return planImport(
    { version: 1, name: "Imported", roles: [role], categories: [] },
    state,
    roles,
    [],
    "merge",
  );
}

it("does not reuse a distinct dotless-i role for PILOT grants", () => {
  const plan = rolePlan("PILOT", "PıLOT");
  expect(plan.keepRoles.size).toBe(0);
  expect(plan.newRoles.map((r) => r.name)).toEqual(["PILOT"]);
});
it("displays the actual role identity instead of a case variant of the template name", () => {
  const plan = rolePlan("surveyor", "Surveyor");
  expect(plan.keepRoles.get("r1")).toBe("existing-id");
  expect(plan.layout.roles[0]).toMatchObject({
    name: "Surveyor",
    id: "r1",
    color: "#998877",
  });
});
it.each([
  ["WEISS", "WEIẞ"],
  ["ΣΟΣ", "σοσ"],
  ["ﬂight", "FLIGHT"],
  ["Ꭰ", "ꭰ"],
  ["Straße", "STRASSE"],
])("matches folded names %s and %s", (source, actual) => {
  const plan = rolePlan(source, actual);
  expect(plan.keepRoles.get("r1")).toBe("existing-id");
  expect(plan.layout.roles[0].name).toBe(actual);
});
it("keeps two dotless-i and ASCII roles independent on Discord preview", () => {
  const { layout } = parseLayout(
    JSON.stringify({
      serialized_source_guild: {
        name: "Test",
        channels: [],
        roles: ["@everyone", "PıLOT", "PILOT"].map((name, id) => ({
          name,
          id,
          permissions: "0",
        })),
      },
    }),
  );
  expect(layout.roles.map((r) => r.name)).toEqual(["PILOT", "PıLOT"]);
});
