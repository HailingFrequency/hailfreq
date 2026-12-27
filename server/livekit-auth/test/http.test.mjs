import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";

import { createServer as httpServer } from "node:http";
import { fixture, pilot, gunner, op } from "./fixture.mjs";
const guardFixture = randomBytes(32).toString('hex');

async function start(t, upstream = "http://127.0.0.1:1", publicUrl = upstream.replace("http:", "ws:"), registration = "") {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  listener.close();
  await once(listener, "close");
  const child = spawn(process.execPath, ["dist/index.js"], {
    env: {
      ...process.env,
      HAILFREQ_REGISTRATION: registration,
      HAIL_VOICE_GUARD: guardFixture,
      PORT: String(port),
      BIND_ADDRESS: "127.0.0.1",
      SYNAPSE_URL: upstream,
      LIVEKIT_URL: publicUrl,
      LIVEKIT_API_URL: upstream,
      LIVEKIT_API_KEY: randomBytes(8).toString("hex"),
      LIVEKIT_API_SECRET: randomBytes(32).toString("hex"),
    },
  });
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(base + "/health").catch(() => false)) break;
    await delay(50);
  }
  return { base, child };
}

test("reject missing auth or invalid operation before contacting Synapse", async (t) => {
  const { base } = await start(t);
  for (const [path, body] of [
    ["station", {}],
    ["station", { matrixAccessToken: "x", operationId: "not a room" }],
    [
      "token",
      { matrixAccessToken: "x", matrixRoomId: "!hf/station/example:test" },
    ],
  ]) {
    const response = await fetch(`${base}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 400);
  }
});
test("evicts a silent station after Matrix join loss, not its crewmate", async (t) => {
  const { rooms, plan } = fixture();
  const pilotPlan = await plan(pilot);
  const [crew, orders] = pilotPlan.routes.map(r => r.net);
  const removed = [];
  let left = false;
  const upstream = httpServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const reply = value => res.end(JSON.stringify(value));
    if (req.url.startsWith("/_matrix/client/v3/")) {
      const id = req.headers.authorization === "Bearer pilot-session" ? pilot : gunner;
      if (req.url.endsWith("/whoami")) return reply({ user_id: id });
      if (req.url.endsWith("/joined_rooms")) {
        return reply({ joined_rooms: left && id === pilot ? [] : Object.keys(rooms) });
      }
      return reply(rooms[decodeURIComponent(req.url.split("/").at(-2))]);
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { room, identity } = JSON.parse(body);
    switch (req.url) {
      case "/twirp/livekit.RoomService/ListRooms":
        return reply({ rooms: left ? [crew, orders, "ordinary"].map(name => ({ name })) : [] });
      case "/twirp/livekit.RoomService/ListParticipants":
        return reply({ participants: (room === crew ? [pilot, gunner] : [pilot]).map(identity => ({ identity })) });
      case "/twirp/livekit.RoomService/RemoveParticipant":
        removed.push([room, identity]);
        return reply({});
      default:
        res.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => upstream.close());
  const url = `http://127.0.0.1:${upstream.address().port}`;
  const publicUrl = "wss://radio.invalid/livekit";
  const { base, child } = await start(t, url, publicUrl);
  let logs = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => logs += data);
  for (const matrixAccessToken of ["pilot-session", "gunner-session"]) {
    const response = await fetch(base + "/station", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operationId: op, matrixAccessToken }),
    });
    assert.equal(response.status, 200);
    const { url: ws, routes, ...station } = await response.json();
    assert.equal(ws, publicUrl);
    assert.deepEqual({ ...station, routes: routes.map(({ token, ...route }) => {
      assert.equal(typeof token, "string");
      return route;
    }) }, await plan(matrixAccessToken === "pilot-session" ? pilot : gunner));
  }
  left = true; // No more requests from the client; /state remains readable.
  for (let i = 0; i < 240 && removed.length < 2; i++) await delay(50);
  assert.deepEqual(removed.sort(), [[crew, pilot], [orders, pilot]].sort());
  assert.doesNotMatch(logs, /pilot-session|gunner-session/);
});
test("malformed JSON never echoes Matrix credentials into service logs", async (t) => {
  const { base, child } = await start(t);
  let logs = "";
  child.stderr.on("data", data => logs += data);
  const response = await fetch(base + "/station", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"matrixAccessToken":abc123}',
  });
  assert.equal(response.status, 400);
  const body = await response.text();
  await delay(50);
  assert.doesNotMatch(logs + body, /abc123/);
});
test("service logs omit upstream URL credentials and raw request failures", async (t) => {
  const { base, child } = await start(t, "http://user:synthetic-url@127.0.0.1:1");
  let logs = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => logs += data);
  for (const path of ["token", "kick"]) {
    const response = await fetch(`${base}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ matrixAccessToken: "test-only", matrixRoomId: op, targetUserId: pilot }),
    });
    assert.equal(response.status, 500);
  }
  await delay(50);
  assert.doesNotMatch(logs, /synthetic-url|test-only/);
});

async function voiceFixture(t, registration = "approval") {
  const state = {
    calls: [], actor: pilot, joined: [op], power: 100,
    access: { managed: true, connect: true, speak: false, listen: true },
    rooms: [], participants: [], removed: [],
  };
  const upstream = httpServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw && JSON.parse(raw);
    state.calls.push([req.method, req.url, req.headers.authorization, body]);
    res.setHeader("Content-Type", "application/json");
    const reply = (value, status = 200) => res.writeHead(status).end(JSON.stringify(value));
    if (req.url.endsWith("/whoami")) return reply({ user_id: state.actor }, state.authStatus);
    if (req.url.endsWith("/joined_rooms")) return reply({ joined_rooms: state.joined });
    // Former members may still read a historical snapshot.
    if (req.url.includes("/m.room.member/")) return reply({ membership: "join" });
    if (req.url.endsWith("/m.room.power_levels/")) return reply({ users: { [state.actor]: state.power } });
    switch (req.url) {
      case "/_hailfreq/registration": return reply(body.action==='voiceKick'?{...state.access,allowed:state.allowed}:state.access, state.status);
      case "/_hailfreq/voice-check": return reply(state.check, state.checkStatus);
      case "/twirp/livekit.RoomService/ListRooms": return reply({ rooms: state.rooms });
      case "/twirp/livekit.RoomService/ListParticipants": return reply({ participants: state.participants });
      case "/twirp/livekit.RoomService/RemoveParticipant":
        state.removed.push([body.room, body.identity]);
        return reply({});
      default: return reply({}, 404);
    }
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => upstream.close());
  const url = `http://127.0.0.1:${upstream.address().port}`;
  const { base } = await start(t, url, "wss://media.invalid", registration);
  state.post = (path = "token", matrixRoomId = op) => fetch(`${base}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ matrixRoomId, matrixAccessToken: "pilot-session", targetUserId: gunner,
      actor: gunner, speak: true, listen: true, managed: false }),
  });
  state.claims = async (roomId) => {
    const response = await state.post("token", roomId);
    assert.equal(response.status, 200);
    const { token } = await response.json();
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
  };
  return state;
}

test("approval: joined Matrix actor gets only the upstream's independent voice grants", async t => {
  const f = await voiceFixture(t);
  const { sub, video } = await f.claims();
  assert.deepEqual(f.calls, [
    ["GET", "/_matrix/client/v3/account/whoami", "Bearer pilot-session", ""],
    ["GET", "/_matrix/client/v3/joined_rooms", "Bearer pilot-session", ""],
    ["POST", "/_hailfreq/registration", "Bearer pilot-session", { action: "voiceAccess", roomId: op }],
  ]);
  assert.equal(sub, pilot);
  assert.equal(video.roomJoin, true);
  assert.equal(video.canPublish, false);
  assert.equal(video.canSubscribe, true);
  assert.equal(video.canPublishData, false);
  assert.match(video.room, /^hf\/voice\//);
  f.access = { ...f.access, speak: true, listen: false };
  const talk = (await f.claims()).video;
  assert.equal(talk.room, video.room);
  assert.equal(talk.canPublish, true);
  assert.equal(talk.canSubscribe, false);
  assert.equal(talk.canPublishData, false);
  f.joined = ["!op:other.test"];
  assert.notEqual((await f.claims(f.joined[0])).video.room, video.room);
});

test("approval: deny stale membership and invalid sessions before policy; never fall back on errors", async t => {
  const f = await voiceFixture(t);
  f.authStatus = 401;
  assert.equal((await f.post()).status, 401);
  f.authStatus = 200;
  f.actor = "not-an-mxid";
  assert.equal((await f.post()).status, 401);
  f.actor = pilot;
  f.joined = [];
  assert.equal((await f.post()).status, 403);
  assert.equal(f.calls.some(([, path]) => path.startsWith("/_hailfreq/")), false);
  f.joined = [op];
  f.access.connect = false;
  assert.equal((await f.post()).status, 403);
  f.access.connect = true;
  f.status = 404;
  assert.equal((await f.post()).status, 503);
  f.status = 200;
  const full = f.access;
  for (const key of Object.keys(full)) {
    f.access = { ...full, [key]: "false" };
    assert.equal((await f.post()).status, 503);
  }
  f.access = { ...full, managed: false, speak: true };
  const { video } = await f.claims();
  assert.equal(video.canPublish, true);
  assert.equal(video.canSubscribe, true);
  assert.equal(video.canPublishData, false);
  assert.doesNotMatch(video.room, /^hf\/(voice|station)\//);
});

test("legacy voice uses Matrix only and keeps existing room names", async t => {
  const f = await voiceFixture(t, "closed");
  const { video } = await f.claims();
  assert.equal(video.room, "op");
  assert.equal(video.canPublish, true);
  assert.equal(video.canSubscribe, true);
  assert.equal(video.canPublishData, false);
  assert.equal(f.calls.some(([, path]) => path.startsWith("/_hailfreq/")), false);
});

test("approval: only a currently joined Matrix admin can kick in the exact voice net", async t => {
  const f = await voiceFixture(t);
  const { video } = await f.claims();
  f.calls.length = 0;
  f.joined = [];
  assert.equal((await f.post("kick")).status, 403);
  f.joined = [op];
  for (const level of [0, 99, "bad"]) {
    f.power = level;
    assert.equal((await f.post("kick")).status, 403);
  }
  assert.deepEqual(f.removed, []);
  assert.equal(f.calls.some(([, path]) => path.startsWith("/_hailfreq/")), false);
  f.power = 100;
  f.access.connect = false;
  f.allowed=false;
  assert.equal((await f.post('kick')).status,403);
  assert.deepEqual(f.removed,[]);
  assert.deepEqual(f.calls.at(-1)[3],{action:'voiceKick',roomId:op,target:gunner});
  f.allowed=true;
  assert.equal((await f.post("kick")).status, 200);
  assert.deepEqual(f.removed, [[video.room, gunner]]);
});

test("approval: sweep pre-existing managed joins without a client token and evict excessive grants", async t => {
  const f = await voiceFixture(t);
  const roomId = "!" + "X".repeat(43); // v12, without a server suffix
  const name = `hf/voice/${Buffer.from(roomId).toString("base64url")}`;
  f.rooms = [{ name }, { name: "ordinary" }, { name: "hf/open/abc" }];
  f.participants = [
    { identity: pilot, permission: { canSubscribe: true, canPublish: true } },
    { identity: gunner, permission: { canSubscribe: true } },
  ];
  f.check = f.access;
  // No /token request: auth may have restarted after the participants joined.
  for (let i = 0; i < 150 && !f.removed.length; i++) await delay(50);
  assert.deepEqual(f.removed, [[name, pilot]]);
  const checks = f.calls.filter(([, path]) => path.startsWith("/_hailfreq/"));
  assert.deepEqual(checks.sort((a, b) => a[3].actor.localeCompare(b[3].actor)),
    [gunner, pilot].map(actor => ["POST", "/_hailfreq/voice-check", 'Bearer '+guardFixture, { actor, roomId }]));
  assert.deepEqual(f.calls.filter(([, path]) => path.endsWith("/ListParticipants")).map(c => c[3]), [{ room: name }]);
});
