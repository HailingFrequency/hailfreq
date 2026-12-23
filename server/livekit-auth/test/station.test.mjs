import test from "node:test";
import assert from "node:assert/strict";
import { authorizeStation } from "../dist/station.js";
const captain = "@captain:hf.test",
  pilot = "@pilot:hf.test",
  gunner = "@gunner:hf.test";
const org = "!org:hf.test",
  op = "!op:hf.test",
  crew = "!crew:hf.test",
  orders = "!orders:hf.test";
function fixture() {
  let id = 0;
  function event(type, content, state_key = "") {
    return { type, content, state_key, event_id: `$${++id}`, sender: captain };
  }
  function room(users, space = false) {
    return [
      event("m.room.create", space ? { type: "m.space" } : {}),
      event("m.room.power_levels", { users: { [users[0]]: 100 } }),
      ...users.map((user) =>
        event("m.room.member", { membership: "join" }, user),
      ),
      event("m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }),
      event("m.room.join_rules", { join_rule: "invite" }),
      event("m.room.history_visibility", { history_visibility: "joined" }),
    ];
  }
  const members = [captain, pilot, gunner];
  const entries = members.map((userId) => ({
    userId,
    status: "assigned",
    shipId: userId === captain ? "Idris" : "Hammerhead",
    circuitId: userId === captain ? "!flag:hf.test" : crew,
    role: "Commander",
    orders: userId === pilot,
  }));
  const rooms = {
    [org]: [
      ...room(members, true),
      event("m.space.child", { via: ["hf.test"] }, op),
    ],
    [op]: [
      ...room(members, true),
      event("org.hailfreq.operation", {
        state: "active",
        commanderId: captain,
        organizationId: org,
        ordersId: orders,
      }),
      event("org.hailfreq.roster", { entries }),
    ],
    [crew]: room([pilot, gunner]),
    [orders]: room([captain, pilot]),
    "!flag:hf.test": room([captain]),
  };
  return {
    rooms,
    entries,
    plan: (user) => authorizeStation(user, op, async (id) => rooms[id]),
  };
}
test("room v12 circuit IDs and implicit creator authority", async () => {
  const { rooms, entries, plan } = fixture();
  const id = "!" + "X".repeat(43);
  rooms[id] = rooms[crew];
  rooms[id][0].sender = pilot;
  rooms[id][0].content.room_version = "12";
  rooms[id][1].content.users = {};
  entries[1].circuitId = entries[2].circuitId = id;
  assert.equal((await plan(pilot)).routes[0].authority, pilot);
});
test("roster assigns crew, optional receive-only orders and commander-only transmit, never by role title", async () => {
  const { plan } = fixture();
  const p = await plan(pilot),
    c = await plan(captain),
    g = await plan(gunner);
  assert.deepEqual(
    p.routes.map((x) => [x.kind, x.publish, x.receiveFrom]),
    [
      ["crew", true, [gunner]],
      ["orders", false, [captain]],
    ],
  );
  assert.deepEqual(c.routes[1].audience, [pilot]);
  assert.equal(c.routes[1].publish, true);
  assert.deepEqual(c.routes[1].receiveFrom, []);
  assert.equal(g.routes.length, 1);
  assert.equal(g.routes[0].net, p.routes[0].net);
  assert.notEqual(c.routes[0].net, p.routes[0].net);
  assert.equal(c.routes[1].net, p.routes[1].net);
});
test("orders subscribers hear only the commander, never other listeners", async () => {
  const { rooms, entries, plan } = fixture();
  entries[2].orders = true;
  rooms[orders].push(rooms[crew].find((e) => e.state_key === gunner));
  assert.deepEqual((await plan(pilot)).routes[1].receiveFrom, [captain]);
});
for (const [name, edit] of Object.entries({
  "left organization": ({ rooms }) =>
    (rooms[org].find((e) => e.state_key === pilot).content.membership =
      "leave"),
  "unlinked operation": ({ rooms }) => rooms[org].pop(),
  "forged roster author": ({ rooms }) => (rooms[op].at(-1).sender = pilot),
  "completed operation": ({ rooms }) =>
    (rooms[op].at(-2).content.state = "completed"),
  "pending seat": ({ entries }) => (entries[1].status = "pending"),
  "duplicate seat": ({ entries }) =>
    entries.unshift({ ...entries[1], status: "pending" }),
  "shared circuit": ({ entries }) => (entries[0].circuitId = crew),
  "extra circuit member": ({ rooms }) =>
    rooms[crew].push(rooms[org].find((e) => e.state_key === captain)),
  "public history": ({ rooms }) =>
    (rooms[crew].at(-1).content.history_visibility = "world_readable"),
  "no Megolm": ({ rooms }) =>
    (rooms[orders].find((e) => e.type === "m.room.encryption").content = {}),
}))
  test("denies " + name, async () => {
    const data = fixture();
    edit(data);
    await assert.rejects(data.plan(pilot), { name: "Error" });
  });
test("fresh membership forces a new radio epoch", async () => {
  const { rooms, plan } = fixture();
  const before = await plan(pilot);
  rooms[crew].find((e) => e.state_key === gunner).event_id = "$rejoin";
  const after = await plan(pilot);
  assert.notEqual(before.routes[0].net, after.routes[0].net);
  assert.equal(before.routes[1].net, after.routes[1].net);
});
