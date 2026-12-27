import { describe, expect, it } from "vitest";
import { compileFleet, type Fleet } from "../../src/renderer/voice/fleet";

const fleet: Fleet = {
  scope: "nightfall",
  ships: [
    { id: "idris", crew: ["captain", "engineer"] },
    { id: "hammerhead", crew: ["pilot", "gunner"] },
    { id: "polaris", crew: ["other"] },
  ],
  broadcasts: [{ id: "orders", ship: "idris", speaker: "captain", recipients: ["pilot"] }],
};

describe("Ship radio", () => {
  it.each([
    [
      "same ship ID",
      (f: Fleet) => {
        f.ships[1].id = "idris";
      },
    ],
    [
      "same person on two ships",
      (f: Fleet) => {
        f.ships[1].crew.push("captain");
      },
    ],
    [
      "wrong captain",
      (f: Fleet) => {
        f.broadcasts[0].speaker = "other";
      },
    ],
    [
      "unknown recipient",
      (f: Fleet) => {
        f.broadcasts[0].recipients.push("operator");
      },
    ],
    [
      "duplicate audience",
      (f: Fleet) => {
        f.broadcasts[0].recipients.push("pilot");
      },
    ],
    [
      "duplicate broadcast",
      (f: Fleet) => {
        f.broadcasts.push(f.broadcasts[0]);
      },
    ],
    [
      "self subscription",
      (f: Fleet) => {
        f.broadcasts[0].recipients.push("captain");
      },
    ],
    [
      "ambiguous scope",
      (f: Fleet) => {
        f.scope = "joint/cast/x";
      },
    ],
  ] as const)("rejects %s", (_, edit) => {
    const copy = structuredClone(fleet);
    edit(copy);
    expect(() => compileFleet(copy)).toThrow(/Invalid fleet/);
  });
  it("monitors a captain without connecting either intercom to the other", () => {
    const plans = compileFleet(fleet);
    const pilot = plans.get("pilot")!;
    expect(pilot.primary).toBe("nightfall/crew/hammerhead");
    expect(pilot.routes.map((r) => [r.net, r.publish, r.receiveFrom])).toEqual([
      ["nightfall/crew/hammerhead", true, ["gunner"]],
      ["nightfall/cast/orders", false, ["captain"]],
    ]);
    expect(plans.get("captain")!.routes[1]).toEqual({
      net: "nightfall/cast/orders",
      publish: true,
      receiveFrom: [],
      audience: ["pilot"],
    });
    for (const seat of ["gunner", "engineer", "other"]) expect(plans.get(seat)!.routes).toHaveLength(1);
    expect(plans.get("gunner")!.routes[0].receiveFrom).toEqual(["pilot"]);
    expect(plans.has("operator")).toBe(false);
  });
});
