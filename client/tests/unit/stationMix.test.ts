import { afterEach, expect, test, vi } from "vitest";
import {
  clearMix,
  loadMix,
  saveMix,
  speakerMix,
} from "../../src/renderer/audio/stationMix";

const alice = "@alice:a.test",
  bob = "@bob:a.test";
const memory = new Map<string, string>();
function store() {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => memory.get(k),
    setItem: (k: string, v: string) => memory.set(k, v),
    removeItem: (k: string) => memory.delete(k),
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  memory.clear();
});

test("local mixes persist by listener and full speaker ID, not by roster or short name", () => {
  store();
  const mix = loadMix(alice);
  expect(mix).toMatchObject({
    master: 100,
    crew: 100,
    orders: 100,
    crewPan: 0,
    ordersPan: 0,
    priority: true,
    reduction: 60,
  });
  mix.crew = 44;
  mix.ordersPan = 37;
  mix.priority = false;
  mix.speakers.set(bob, { level: 33, muted: true });
  expect(saveMix(alice, mix)).toBe(true);
  expect(loadMix(alice)).toEqual(mix);
  expect(speakerMix(loadMix(alice), "@bob:b.test")).toEqual({
    level: 100,
    muted: false,
  });
  expect(loadMix(bob).crew).toBe(100);
  clearMix(alice);
  expect(memory.size).toBe(0);
});
test("malformed or unavailable local storage cannot overdrive or block the radio", () => {
  vi.stubGlobal("localStorage", undefined);
  expect(loadMix(alice).master).toBe(100);
  expect(saveMix(alice, loadMix(alice))).toBe(false);
  store();
  saveMix(alice, loadMix(alice));
  const [key] = memory.keys();
  memory.set(key, "{");
  expect(loadMix(alice).crew).toBe(100);
  memory.set(
    key,
    JSON.stringify({
      master: -2,
      crew: 555,
      orders: "no",
      ordersPan: -145,
      crewPan: 0.1,
      priority: 0,
      unexpected: true,
      speakers: [null, [bob, { level: 500, muted: true }], ["other", false]],
    }),
  );
  const mix = loadMix(alice);
  expect(mix).toMatchObject({
    master: 0,
    crew: 100,
    orders: 100,
    ordersPan: -100,
    crewPan: 0,
    priority: true,
  });
  expect(mix).not.toHaveProperty("unexpected");
  expect(mix.speakers).toEqual(new Map([[bob, { level: 100, muted: true }]]));
});
