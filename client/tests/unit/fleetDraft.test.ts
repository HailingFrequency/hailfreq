import { expect, test } from "vitest";
import { assignStandby, moveSeat } from "../../src/renderer/matrix/fleetDraft";
const seat = (userId: string, shipId: string) => ({
  userId,
  shipId,
  circuitId: shipId ? "!" + shipId + ":test" : "",
  role: "Ship lead",
  orders: true,
});
const fleet = [
  seat("a", "Flag"),
  seat("b", "Flag"),
  seat("c", "Escort"),
  seat("d", "Rescue"),
];
test("transfer invalidates both changed circuit audiences, not other ships or orders", () => {
  const next = moveSeat(fleet, "b", "Escort");
  expect(next.map((e) => e.shipId)).toEqual([
    "Flag",
    "Escort",
    "Escort",
    "Rescue",
  ]);
  expect(next.map((e) => e.circuitId)).toEqual(["", "", "", "!Rescue:test"]);
  expect(next[1]).toMatchObject({ orders: true, role: "" });
  expect(fleet[1]).toEqual(seat("b", "Flag"));
  expect(moveSeat(fleet, "a", "Flag")).toBe(fleet);
  expect(moveSeat(fleet, "unknown", "Flag")).toBe(fleet);
  expect(moveSeat(fleet, "a", "")[0]).toEqual({
    userId: "a",
    shipId: "",
    role: "",
    orders: false,
    circuitId: "",
  });
});

test("add several standby players atomically, resetting the affected room but never granting orders", () => {
  const before = [...fleet, seat("e", ""), seat("f", "")];
  const next = assignStandby(before, "Flag", [
    { id: "e", role: " Pilot " },
    { id: "f", role: "Ship lead" },
  ])!;
  expect(next.slice(0, 2)).toEqual(
    before.slice(0, 2).map((row) => ({ ...row, circuitId: "" })),
  );
  expect(next.slice(2, 4)).toEqual(before.slice(2, 4));
  expect(next.slice(4)).toEqual(
    ["e", "f"].map((userId, i) => ({
      userId,
      shipId: "Flag",
      role: i ? "Ship lead" : "Pilot",
      orders: false,
      circuitId: "",
    })),
  );
  expect(before[4].shipId).toBe("");
});
test.each([
  "left",
  "already seated",
  "duplicate",
  "empty",
  "bad role",
  "missing ship",
  "duplicate member",
])("reject entire standby batch: %s", (reason) => {
  const before = [...fleet, seat("e", ""), seat("f", "")];
  const picks = [
    { id: "e", role: "Pilot" },
    { id: "f", role: "" },
  ];
  if (reason === "left") before.pop();
  if (reason === "already seated") before[5] = seat("f", "Escort");
  if (reason === "duplicate") picks.push(picks[0]);
  if (reason === "empty") picks.length = 0;
  if (reason === "bad role") picks[1].role = "x".repeat(81);
  if (reason === "duplicate member") before.push(seat("e", ""));
  expect(
    assignStandby(before, reason === "missing ship" ? " " : "Flag", picks),
  ).toBeUndefined();
  expect(before[4].shipId).toBe("");
});
