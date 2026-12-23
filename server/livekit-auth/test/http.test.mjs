import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";

test("reject missing auth or invalid operation before contacting Synapse", async (t) => {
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
      SYNAPSE_URL: "http://127.0.0.1:1",
      LIVEKIT_URL: "ws://127.0.0.1:7880",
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
