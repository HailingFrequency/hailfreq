import { it, expect } from "vitest";
import * as time from "@/renderer/matrix/operationTime";

it("accepts an explicit offset but never assumes local time on receive", () => {
  expect(
    time.startInstant("2028-03-01T00:30:00+02:00", true)?.toISOString(),
  ).toBe("2028-02-29T22:30:00.000Z");
  for (const bad of [
    0,
    {},
    "2028-02-29T17:00",
    "2028-02-30T00:30Z",
    "2028-03-01T24:00Z",
  ])
    expect(time.startInstant(bad, true)).toBeUndefined();
});
it("aligns Monday weeks across leap years and the December boundary", () => {
  expect(time.monthGrid("2024-02").slice(0, 4)).toEqual([
    null,
    null,
    null,
    "2024-02-01",
  ]);
  expect(time.monthGrid("2024-02").at(-1)).toBe("2024-02-29");
  expect(time.monthGrid("2025-02").at(-1)).toBe("2025-02-28");
  expect(time.shiftMonth("2026-12", 1)).toBe("2027-01");
  expect(time.shiftMonth("2027-01", -1)).toBe("2026-12");
});
it("keeps offset conversion within four-digit calendar bounds", () => {
  expect(time.startInstant("9999-12-31T23:30:00-05:00", true)).toBeUndefined();
});
