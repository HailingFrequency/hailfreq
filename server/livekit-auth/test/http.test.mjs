import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";

import { createServer as httpServer } from "node:http";
import { fixture, pilot, gunner, op } from "./fixture.mjs";

async function start(t, upstream = "http://127.0.0.1:1") {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  listener.close();
  await once(listener, "close");
  const child = spawn(process.execPath, ["dist/index.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      BIND_ADDRESS: "127.0.0.1",
      SYNAPSE_URL: upstream,
      LIVEKIT_URL: upstream.replace("http:", "ws:"),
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
  const { base, child } = await start(t, url);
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
    assert.equal(ws, url.replace("http:", "ws:"));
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
