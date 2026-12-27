import { expect, it, vi, afterEach } from "vitest";
import * as hangar from "@/renderer/matrix/hangar";
afterEach(() => vi.unstubAllGlobals());
it("ranks GAL above substring matches and scopes ships to their maker", () => {
  expect(hangar.models).toBeTypeOf("function");
  expect(hangar.models("GAL")[0].label).toBe("RSI Galaxy");
  expect(hangar.models("gal", "RSI").map((s) => s.label)).toContain(
    "RSI Galaxy",
  );
  expect(hangar.models("gal", "Anvil").map((s) => s.label)).not.toContain(
    "RSI Galaxy",
  );
  const all = hangar.models("");
  expect(all).toHaveLength(275);
  expect(new Set(all.map((m) => m.label)).size).toBe(275);
  for (const model of all)
    expect(hangar.models(model.label).map((m) => m.label)).toContain(
      model.label,
    );
  expect(all.find((m) => m.label === "RSI Galaxy")?.positions).toContain(
    "Gunner Front",
  );
});
const owner = "@vector:demo";
const ship = {
  model: "RSI Galaxy",
  callSign: "Atlas",
  available: true,
  configs: [
    {
      name: "Mining",
      seats: [
        { role: "Engineer", required: true },
        { role: "Gunner", required: false },
      ],
    },
    { name: "Solo", seats: [] },
  ],
};
function store() {
  const values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  return values;
}
it("stores only private ship fields by identity, preserves multiple crews and clears on logout", () => {
  const raw = store();
  expect(hangar.saveHangar).toBeTypeOf("function");
  const saved = hangar.saveHangar(
    owner,
    [],
    [{ ...ship, note: "never store" }],
  );
  expect(saved).toEqual([ship]);
  expect([...raw.values()].join("")).not.toContain("never store");
  expect(hangar.loadHangar(owner)).toEqual([ship]);
  expect(hangar.loadHangar("@vector:other")).toEqual([]);
  expect(() => hangar.saveHangar(owner, [], [])).toThrow();
  hangar.clearHangar(owner);
  expect(raw.size).toBe(0);
});
it("rejects broken storage, duplicate labels and excessive crews without overwriting the library", () => {
  const raw = store();
  const saved = hangar.saveHangar(owner, [], [ship]);
  for (const next of [
    [ship, { ...ship, callSign: "atlas" }],
    [{ ...ship, configs: [] }],
    [{ ...ship, configs: [ship.configs[0], ship.configs[0]] }],
    [
      {
        ...ship,
        configs: [
          { name: "Bad", seats: Array(32).fill(ship.configs[0].seats[0]) },
        ],
      },
    ],
  ])
    expect(() => hangar.saveHangar(owner, saved, next)).toThrow();
  expect(hangar.loadHangar(owner)).toEqual(saved);
  raw.set([...raw.keys()][0], "not json");
  expect(() => hangar.loadHangar(owner)).toThrow();
  expect(() => hangar.saveHangar(owner, [], [])).toThrow();
});
it("offers only a detached snapshot of the selected crew, never private inventory or configuration names", () => {
  const copy = structuredClone(ship);
  expect(hangar.makeOffer).toBeTypeOf("function");
  const offer = hangar.makeOffer(copy, 0);
  expect(offer).toEqual({
    model: ship.model,
    callSign: "Atlas",
    seats: ship.configs[0].seats,
  });
  copy.configs[0].seats[0].role = "Changed";
  expect(offer.seats[0].role).toBe("Engineer");
  expect(() => hangar.makeOffer({ ...ship, available: false }, 0)).toThrow();
  expect(() => hangar.makeOffer(ship, 20)).toThrow();
  expect(
    hangar.readOffer({ ...offer, private: "discard", orders: true }),
  ).toEqual(offer);
  for (const raw of [
    { ...offer, callSign: "\u202erock" },
    { ...offer, seats: [{ role: "Medic", required: "yes" }] },
    { ...offer, seats: Array(32).fill(offer.seats[0]) },
    null,
    {},
  ])
    expect(hangar.readOffer(raw)).toBeUndefined();
});
