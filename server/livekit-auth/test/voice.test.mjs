import test from "node:test";
import assert from "node:assert/strict";
import { VoiceGuard, voiceRoom } from "../dist/voice.js";
import { fixture, pilot, gunner, crew } from "./fixture.mjs";

const full = { managed: true, connect: true, speak: true, listen: true };
const name = voiceRoom(crew, full);
const permission = { canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: [] };

function fixtureGuard(t) {
  const f = {
    rooms: [name], participants: [{ identity: pilot, permission }],
    checked: [], removed: [], listed: [], scans: 0,
    policy: async () => Response.json(full),
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    f.checked.push([url.href, init.method, init.redirect, init.headers.get("Authorization") === 'Bearer '+fixtureKey, JSON.parse(init.body)]);
    return f.policy();
  });
  const fixtureKey='a'.repeat(64);
  f.guard = new VoiceGuard({
    listRooms: async () => {
      f.scans++;
      return f.rooms.map(name => ({ name }));
    },
    listParticipants: async room => {
      f.listed.push(room);
      return f.participants;
    },
    removeParticipant: async (room, identity) => { f.removed.push([room, identity]); },
  }, "http://synapse.invalid",fixtureKey);
  return f;
}

test("a membership loss or permission reduction evicts replays without stored session credentials", async t => {
  const f = fixtureGuard(t);
  f.participants[0].name = gunner;
  f.participants[0].metadata = JSON.stringify({ actor: gunner, roomId: "!fake:hf.test" });
  await f.guard.sweep();
  assert.deepEqual(f.checked, [["http://synapse.invalid/_hailfreq/voice-check", "POST", "error", true,
    { actor: pilot, roomId: crew }]]);
  assert.deepEqual(f.removed, []);
  for (const right of ["speak", "listen", "connect", "managed"]) {
    f.policy = async () => Response.json({ ...full, [right]: false });
    await f.guard.sweep();
    await f.guard.sweep(); // same participant rejoined between scans
    assert.deepEqual(f.removed.splice(0), [[name, pilot], [name, pilot]]);
  }
});

test("a malformed policy, upstream error or missing LiveKit permission fails closed", async t => {
  const f = fixtureGuard(t);
  for (f.policy of [
    async () => Response.json({ ...full, speak: "false" }),
    async () => Response.json(full, { status: 503 }),
    async () => { throw Error("offline"); },
    async () => new Response("{bad"),
  ]) {
    assert.equal(await f.guard.sweep(), 1);
    assert.deepEqual(f.removed.splice(0), [[name, pilot]]);
  }
  f.policy = async () => Response.json(full);
  f.participants = [
    { identity: pilot }, { identity: "invalid", permission },
    { identity: gunner, permission: { ...permission, canPublishData: true } },
  ];
  await f.guard.sweep();
  assert.deepEqual(f.removed.sort(), [[name, pilot], [name, "invalid"], [name, gunner]].sort());
  assert.equal(f.checked.some(c => c[4].actor === "invalid"), false);
});

test("channel adoption drains old open sessions, not legacy or tactical calls", async t => {
  const f = fixtureGuard(t);
  const station = await fixture().plan(pilot);
  f.rooms.push(...station.routes.map(r => r.net), voiceRoom(crew), voiceRoom(crew, { ...full, managed: false }),
    name + "=", name + "/", "hf/voice/bogus", "hf/voice/" + Buffer.from("!hf/station/example:hf.test").toString("base64url"));
  await f.guard.sweep();
  const open=voiceRoom(crew,{...full,managed:false});
  assert.deepEqual(f.listed, [name,open]);
  assert.deepEqual(f.removed,[[open,pilot]]);
  f.rooms=[open]; f.removed=[]; f.policy=async()=>Response.json({...full,managed:false});
  await f.guard.sweep(); assert.deepEqual(f.removed,[]);
  f.policy=async()=>Response.json({...full,managed:false,connect:false});
  await f.guard.sweep(); assert.deepEqual(f.removed,[[open,pilot]]);
});

test("nonoverlapping sweeps bound policy requests and cover every participant", async t => {
  const f = fixtureGuard(t);
  f.participants = Array.from({ length: 20 }, (_, i) => ({ identity: `@p${i}:hf.test`, permission }));
  let active = 0, peak = 0;
  f.policy = async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return Response.json(full);
  };
  await Promise.all([f.guard.sweep(), f.guard.sweep()]);
  assert.equal(peak, 8);
  assert.equal(f.scans, 1);
  assert.equal(f.checked.length, f.participants.length);
  assert.deepEqual(f.removed, []);
});

test("a publish-source grant cannot bypass speak denial, but a true listener stays", async t => {
  const f = fixtureGuard(t);
  f.policy = async () => Response.json({ ...full, speak: false });
  const listen = { canPublish: false, canSubscribe: true, canPublishData: false };
  f.participants = [
    { identity: pilot, permission: listen },
    { identity: gunner, permission: { ...listen, canPublishSources: [2] } },
  ];
  await f.guard.sweep();
  assert.deepEqual(f.removed, [[name, gunner]]);
});
