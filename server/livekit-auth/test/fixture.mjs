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
export { fixture, captain, pilot, gunner, org, op, crew, orders };
