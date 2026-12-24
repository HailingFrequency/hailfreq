import test from "node:test";
import assert from "node:assert/strict";
import { StationGuard } from "../dist/guard.js";
import { fixture, pilot, gunner, crew } from "./fixture.mjs";

function radio(station, options) {
  const removed = [];
  const livekit = {
    listRooms: async () => station.routes.map(route => ({ name: route.net })),
    listParticipants: async () => [{ identity: station.identity }],
    removeParticipant: async (...args) => { removed.push(args); },
  };
  return { livekit, removed, guard: new StationGuard(livekit, options) };
}

test("a changed crew epoch evicts replays repeatedly without disconnecting orders", async () => {
  const { rooms, plan } = fixture();
  const station = await plan(pilot);
  const { guard, removed } = radio(station);
  guard.track(station, () => plan(pilot));
  rooms[crew].find(e => e.state_key === gunner).event_id = "$rejoined";
  await guard.revalidate();
  await guard.sweep();
  await guard.revalidate();
  await guard.sweep(); // the same identity rejoined with a still-valid JWT
  assert.deepEqual(removed, Array(2).fill([station.routes[0].net, pilot]));
});
test("a different whoami on the same crew net cannot renew this identity", async () => {
  const { plan } = fixture();
  const station = await plan(gunner);
  const { guard, removed } = radio(station);
  guard.track(station, () => plan(pilot));
  await guard.revalidate();
  await guard.sweep();
  assert.deepEqual(removed, [[station.routes[0].net, gunner]]);
});
test("temporary failures do not extend the lease or reuse credentials after 60s", async () => {
  let now = 0, checks = 0;
  const station = await fixture().plan(gunner);
  const { guard, removed } = radio(station, { now: () => now });
  guard.track(station, async () => { checks++; throw Error("offline"); });
  now = 59_999;
  await guard.revalidate();
  await guard.sweep();
  assert.deepEqual(removed, []);
  now = 60_000;
  await guard.revalidate();
  await guard.sweep();
  assert.deepEqual(removed, [[station.routes[0].net, gunner]]);
  assert.equal(checks, 1);
});
test("at capacity fail closed on new leases, allow refresh and reclaim expired slots", async () => {
  let now = 0;
  const { plan } = fixture();
  const station = await plan(gunner), other = await plan(pilot);
  const { guard, removed } = radio(station, { now: () => now, limit: 1 });
  guard.track(station, () => plan(gunner));
  now = 20_000;
  guard.track(station, () => plan(gunner));
  now = 60_000;
  assert.throws(() => guard.track(other, () => plan(pilot)), /capacity/);
  await guard.revalidate();
  await guard.sweep();
  assert.deepEqual(removed, []);
  now = 80_000;
  guard.track(other, () => plan(pilot));
});
test("a slow denial for an older Matrix session cannot revoke a fresh lease", async () => {
  const data = fixture();
  const station = await data.plan(pilot);
  const { guard, removed } = radio(station);
  const old = fixture();
  old.entries[1].status = "pending";
  guard.track(station, () => old.plan(pilot));
  const pending = guard.revalidate();
  guard.track(station, () => data.plan(pilot));
  await pending;
  await guard.sweep();
  assert.deepEqual(removed, []);
});
test("LiveKit failures do not block other rooms, and unknown sessions are retried after restart", async () => {
  const station = await fixture().plan(pilot);
  const { livekit, guard, removed } = radio(station);
  const [a, b] = station.routes.map(r => r.net);
  const listed = [];
  livekit.listRooms = async () => [a, b, "ordinary", a + "-other"].map(name => ({ name }));
  livekit.listParticipants = async name => {
    listed.push(name);
    if (name === a) throw Error("gone");
    return [{ identity: pilot }, { identity: gunner }];
  };
  livekit.removeParticipant = async (name, identity) => {
    if (identity === pilot) throw Error("unavailable");
    removed.push([name, identity]);
  };
  assert.equal(await guard.sweep(), 2);
  assert.equal(await guard.sweep(), 2);
  assert.deepEqual(listed, [a, b, a, b]);
  assert.deepEqual(removed, [[b, gunner], [b, gunner]]);
});
test("non-overlapping sweeps bound Matrix work even while requests are stalled", async () => {
  const station = await fixture().plan(gunner);
  const { guard, livekit } = radio(station);
  let scans = 0, active = 0, peak = 0, checks = 0;
  livekit.listRooms = async () => { scans++; return []; };
  for (let n = 0; n < 20; n++) {
    const other = { ...station, operationId: `!${n}:hf.test` };
    guard.track(other, async () => {
      checks++;
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return other;
    });
  }
  await Promise.all([guard.revalidate(), guard.revalidate(), guard.sweep(), guard.sweep()]);
  assert.equal(scans, 1);
  assert.equal(checks, 20);
  assert.equal(peak, 8);
});
test("a stalled Matrix check cannot prevent eviction of an expired lease", async () => {
  let now = 0, release;
  const station = await fixture().plan(gunner);
  const { guard, removed } = radio(station, { now: () => now });
  const stalled = new Promise(resolve => { release = resolve; });
  guard.track(station, () => stalled);
  const pending = guard.revalidate();
  now = 60_000;
  await guard.revalidate();
  await guard.sweep();
  assert.deepEqual(removed, [[station.routes[0].net, gunner]]);
  release(station);
  await pending;
});