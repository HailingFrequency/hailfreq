import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { StationSetup } from "../../src/renderer/components/StationSetup";
import {
  createCircuit,
  assignStations,
} from "../../src/renderer/matrix/stationSetup";
const me = "@lead:test",
  pilot = "@helm:test",
  org = "!org:test",
  op = "!op:test";
const rows = [
  { userId: me, shipId: "Flagship", circuitId: "!flag:test", orders: false },
  { userId: pilot, shipId: "Escort", circuitId: "!escort:test", orders: true },
];
function circuit(
  roomId: string,
  users = [me],
  overrides: Record<string, object> = {},
) {
  const events: Record<string, object> = {
    "m.room.create": { room_version: "11" },
    "m.room.encryption": { algorithm: "m.megolm.v1.aes-sha2" },
    "m.room.join_rules": { join_rule: "invite" },
    "m.room.history_visibility": { history_visibility: "joined" },
    ...overrides,
  };
  return {
    roomId,
    name: "Bridge",
    isSpaceRoom: () => false,
    getMember: () => ({ powerLevel: 0 }),
    getMyMembership: () => "join",
    getJoinedMembers: () =>
      users.map((userId) => ({ userId, powerLevel: 100 })),
    getJoinedMemberCount: () => users.length,
    getInvitedMemberCount: () => 0,
    getMembersWithMembership: (_membership: string): { userId: string }[] => [],
    currentState: {
      getStateEvents: (type: string) =>
        events[type] && { event: { content: events[type] }, getContent: () => events[type] },
    },
  };
}
function setup(
  previousIds: string[] = [],
  state = "planning",
  rooms = [circuit(rows[0].circuitId), circuit("!command:test", [pilot, me])],
) {
  const entries = previousIds.map((userId) => ({ userId, status: "pending" }));
  const room = {
    isSpaceRoom: () => true,
    getJoinedMembers: () =>
      [me, pilot, "@gunner:test"].map((userId) => ({ userId })),
    getMyMembership: () => "join",
    getMember: () => ({ membership: "join", powerLevel: 100 }),
    currentState: {
      getStateEvents: (type: string) => ({
        getSender: () => me,
        getContent: () =>
          type === "org.hailfreq.roster"
            ? { entries }
            : { commanderId: me, name: "Rescue", state },
      }),
    },
  };
  const organization = { ...room };
  return {
    getUserId: () => me,
    getRooms: () => rooms,
    getRoom: (id: string) =>
      id === org
        ? organization
        : [op, "!" + "Z".repeat(43)].includes(id)
          ? room
          : (rooms.find((r) => r.roomId === id) ?? null),
    entries,
    getDomain: () => "test",
    createRoom: vi.fn(async () => ({ room_id: "!new:test" })),
    sendStateEvent: vi.fn(),
  };
}
function view(rooms: ReturnType<typeof circuit>[], roster = rows) {
  const client = setup([], "planning", rooms);
  client.entries.push(...roster.map((row) => ({ ...row, status: "assigned" })));
  return renderToStaticMarkup(
    createElement(StationSetup, {
      client: client as any,
      operation: { id: op, commanderId: me } as any,
    }),
  );
}
test("crew and orders choices distinguish same-name rooms by full ID without auto-selecting", () => {
  const modern = "!" + "A".repeat(43);
  const html = view(
    [
      circuit(modern),
      circuit("!two:test"),
      circuit("!orders:test", [pilot, me]),
    ],
    rows.map((row) => ({ ...row, circuitId: "" })),
  );
  expect(html).toContain('aria-label="Choose crew room"');
  expect(html).toContain('aria-label="Choose orders room"');
  for (const id of [modern, "!two:test", "!orders:test"]) {
    expect(html).toContain(`<option value="${id}">Bridge · ${id}</option>`);
  }
  expect(html).toContain(`aria-label="Circuit for ${pilot}"`);
  expect(html).toContain('placeholder="Orders room ID (optional)"');
});
function direct(roomId: string) {
  return circuit(roomId, [me, pilot], {
    "m.room.create": {
      room_version: "11", type: "org.hailfreq.direct", "m.federate": false,
      "org.hailfreq.direct": { version: 1, recipient: pilot },
    },
  });
}
test("neither crew nor orders offers an accepted DM with the exact audience", () => {
  const html = view(
    [direct("!dm:test"), circuit("!radio:test", [me, pilot]),
      circuit("!unsynced:test", [me, pilot], { "m.room.create": {} })],
    [rows[0], { ...rows[1], shipId: rows[0].shipId }].map((s) => ({ ...s, circuitId: "" })),
  );
  expect(html.match(/<option value="!radio:test"/g)).toHaveLength(2);
  expect(html).not.toContain("!dm:test");
  expect(html).not.toContain("!unsynced:test");
});
test.each(["crew", "orders"])("typed %s DM IDs fail preflight and activation before any publish", async (kind) => {
  const client = setup([], "active");
  const id = "!dm:test";
  client.getRooms().push(direct(id));
  const seats = kind === "crew" ? rows.map((s) => ({ ...s, shipId: "Flagship", circuitId: id })) : rows;
  const orders = kind === "orders" ? id : "!command:test";
  const error = new RegExp(`${kind} room`, "i");
  expect(radioSetup.fleetPreflight(client as any, op, org, seats, orders).blocked).toMatch(error);
  await expect(assignStations(client as any, op, org, seats, orders)).rejects.toThrow(error);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("a known former DM cannot be copied or assigned as another ship's room", async () => {
  const client = setup();
  client.getRooms().push({ ...direct(rows[1].circuitId), getMyMembership: () => "leave" });
  const seats = [...rows, { ...rows[1], userId: "@gunner:test", circuitId: "", orders: false }];
  expect(view(client.getRooms(), seats)).not.toContain("Use !escort:test for remaining");
  await expect(assignStations(client as any, op, org, rows, "!command:test")).rejects.toThrow(/Escort/);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("a remote ID resolving to a DM during the organization link never reaches the roster", async () => {
  const client = setup();
  client.sendStateEvent.mockImplementationOnce(async () => { client.getRooms().push(direct(rows[1].circuitId)); });
  await expect(assignStations(client as any, op, org, rows, "!command:test")).rejects.toThrow(/Escort/);
  expect(client.sendStateEvent).toHaveBeenCalledTimes(1);
});
test("recheck orders after the roster write before publishing the active operation", async () => {
  const client = setup();
  client.sendStateEvent.mockImplementation(async (_, type) => {
    if (type === "org.hailfreq.roster") client.getRooms()[1] = direct("!command:test");
  });
  await expect(assignStations(client as any, op, org, rows, "!command:test")).rejects.toThrow(/orders room/i);
  expect(client.sendStateEvent).toHaveBeenCalledTimes(2);
});
test("suspending an old assignment does not republish a previous DM as orders", async () => {
  const client = setup([], "active");
  client.getRooms().push(direct("!dm:test"));
  const space = client.getRoom(op)! as any;
  const lookup = space.currentState.getStateEvents;
  space.currentState.getStateEvents = (type: string) => type === "org.hailfreq.operation"
    ? { ...lookup(type), getContent: () => ({ ...lookup(type).getContent(), ordersId: "!dm:test" }) }
    : lookup(type);
  await assignStations(client as any, op, org, rows, "!command:test");
  expect(JSON.stringify(client.sendStateEvent.mock.calls)).not.toContain("!dm:test");
});
test("choices require exactly the assigned people, all joined and no outstanding invites", () => {
  const html = view([
    circuit("!solo:test"),
    circuit("!both:test", [pilot, me]),
    circuit("!wrong:test", [me, "@stranger:test"]),
    circuit("!extra:test", [pilot, me, "@stranger:test"]),
    circuit("!duplicate:test", [me, me]),
    { ...circuit("!pending:test"), getInvitedMemberCount: () => 1 },
    { ...circuit("!partial:test"), getJoinedMemberCount: () => 2 },
  ]);
  const options = (kind: string) =>
    html
      .split(`aria-label="Choose ${kind} room"`)[1]
      .split("</select>")[0]
      .match(/![a-z]+:test(?=")/g);
  expect(options("crew")).toEqual(["!solo:test"]);
  expect(options("orders")).toEqual(["!both:test"]);
});
test("offer only joined private Megolm rooms with joined history and a key lead", () => {
  const html = view([
    circuit("!eligible:test"),
    { ...circuit("!space:test"), isSpaceRoom: () => true },
    { ...circuit("!left:test"), getMyMembership: () => "leave" },
    { ...circuit("!invite:test"), getMyMembership: () => "invite" },
    {
      ...circuit("!noadmin:test"),
      getJoinedMembers: () => [{ userId: me, powerLevel: 0 }],
    },
    circuit("!plain:test", [me], { "m.room.encryption": {} }),
    circuit("!public:test", [me], {
      "m.room.join_rules": { join_rule: "public" },
    }),
    circuit("!shared:test", [me], {
      "m.room.history_visibility": { history_visibility: "shared" },
    }),
    circuit("invalid"),
  ]);
  expect(html.match(/<option value="![^"]+"/g)).toEqual([
    '<option value="!eligible:test"',
  ]);
});
test.each([
  [
    "crew",
    [circuit("!flag:test", [me, pilot]), circuit("!command:test", [me, pilot])],
  ],
  [
    "orders",
    [circuit("!flag:test"), circuit("!command:test", [me, "@other:test"])],
  ],
  ["crew", [circuit("!command:test", [me, pilot])]],
  ["orders", [circuit("!flag:test")]],
] as const)(
  "recheck %s membership before suspending the active roster, even for typed IDs",
  async (kind, rooms) => {
    const client = setup([], "active", [...rooms]);
    await expect(
      assignStations(client as any, op, org, rows, "!command:test"),
    ).rejects.toThrow(new RegExp(`${kind} room`, "i"));
    expect(client.sendStateEvent).not.toHaveBeenCalled();
  },
);
test("accept a remote crew ID but reject an extra commander on that circuit", async () => {
  const client = setup();
  const remote = "!" + "B".repeat(43);
  const roster = [rows[0], { ...rows[1], circuitId: remote }];
  await assignStations(client as any, op, org, roster, "!command:test");
  expect(client.sendStateEvent.mock.calls[1][2].entries[1].circuitId).toBe(
    remote,
  );
  client.sendStateEvent.mockClear();
  client.getRooms().push(circuit(remote, [pilot, me]));
  await expect(
    assignStations(client as any, op, org, roster, "!command:test"),
  ).rejects.toThrow(/Escort/);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("with the same audience, orders require a separate choice from the crew room", () => {
  const html = view(
    [circuit("!flag:test", [me, pilot])],
    [rows[0], { ...rows[0], userId: pilot, orders: true }],
  );
  expect(html.match(/<option value="!flag:test"/g)).toHaveLength(1);
  expect(html).toContain(`Crew · ${me}, ${pilot}`);
  expect(html).toContain(`Orders · ${me}, ${pilot}`);
  expect(html).toContain("No matching orders room");
  expect(html).toContain("accept");
});
test("a partial crew assignment needs an explicit choice to apply to everyone", () => {
  const html = view(
    [circuit("!flag:test", [me, pilot])],
    [rows[0], { ...rows[0], userId: pilot, circuitId: "" }],
  );
  expect(html).toContain('<option value="!flag:test">');
  expect(html).toContain("Choose a room to update everyone on this ship");
});
test("offer to reuse a pasted ID for blank seats on the same remote ship only", () => {
  const gunner = {
    ...rows[1],
    userId: "@gunner:test",
    circuitId: "",
    orders: false,
  };
  const label = "Use !escort:test for remaining Escort crew";
  expect(view([], [...rows, gunner])).toContain(label);
  expect(view([], [...rows, { ...gunner, shipId: "Rescue" }])).not.toContain(
    label,
  );
  expect(
    view([], [...rows, { ...gunner, circuitId: "!other:test" }]),
  ).not.toContain(label);
});
test("unused orders ID does not reserve a crew room when there are no listeners", async () => {
  const client = setup();
  await assignStations(client as any, op, org, [rows[0]], rows[0].circuitId);
  expect(client.sendStateEvent.mock.calls[2][2].ordersId).toBeNull();
});
test.each(["", "!bad", "!" + "x".repeat(255) + ":test"])(
  "identify the operator who needs a valid crew ID (%#)",
  async (circuitId) => {
    const client = setup();
    await expect(
      assignStations(
        client as any,
        op,
        org,
        [rows[0], { ...rows[1], circuitId }],
        "!command:test",
      ),
    ).rejects.toThrow(/@helm:test.*crew room ID/);
    expect(client.sendStateEvent).not.toHaveBeenCalled();
  },
);
test("a stale crew ID stays visible but is not presented as a match", () => {
  const html = view([circuit("!replacement:test")]);
  expect(html).toContain('value="!flag:test"');
  expect(html).toContain("This crew room ID does not match");
  expect(html).toContain("Clear crew selection");
  expect(html).toContain('<option value="!replacement:test">');
});
test("reject a pending invite even if the cached invite count is stale", async () => {
  const client = setup();
  client.getRooms()[0].getMembersWithMembership = (membership) =>
    membership === "invite" ? [{ userId: pilot }] : [];
  await expect(
    assignStations(client as any, op, org, rows, "!command:test"),
  ).rejects.toThrow(/crew room/i);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("explain a conflicting ship assignment before any state writes", async () => {
  const client = setup();
  await expect(
    assignStations(
      client as any,
      op,
      org,
      [rows[0], { ...rows[1], shipId: rows[0].shipId }],
      "!command:test",
    ),
  ).rejects.toThrow(/Flagship.*same crew room/i);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("malformed roster values do not break onboarding or preselect a room", () => {
  const html = view(
    [circuit("!flag:test")],
    [{ ...rows[0], shipId: 123 as any, circuitId: {} as any }],
  );
  expect(html).toContain(`aria-label="Ship for ${me}" value=""`);
  expect(html).toContain(`aria-label="Circuit for ${me}" value=""`);
  expect(html).not.toContain('aria-label="Choose crew room"');
});
const pendingIds = Array.from({ length: 255 }, (_, i) => `@pending${i}:test`);
test("reject merged roster overflow before suspending an active operation", async () => {
  const client = setup([me, ...pendingIds], "active");
  await expect(
    assignStations(client as any, op, org, rows, "!command:test"),
  ).rejects.toThrow(/256/);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("publish exactly 256 unique members including omitted pending operators", async () => {
  const omitted = pendingIds.slice(0, 254);
  const client = setup([me, pilot, ...omitted], "active");
  await assignStations(client as any, op, org, rows, "!command:test");
  const roster = client.sendStateEvent.mock.calls.find(
    ([, type]) => type === "org.hailfreq.roster",
  )![2];
  expect(roster.entries).toMatchObject([
    { userId: me, status: "assigned" },
    { userId: pilot, status: "assigned" },
    ...omitted.map((userId) => ({ userId, status: "pending" })),
  ]);
});
test("reject duplicate omitted IDs before any state write", async () => {
  const client = setup([pendingIds[0], pendingIds[0]], "active");
  await expect(
    assignStations(client as any, op, org, rows, "!command:test"),
  ).rejects.toThrow(/once|duplicate/i);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("accept v12 organization IDs without a homeserver suffix", async () => {
  const client = setup();
  await assignStations(
    client as any,
    op,
    "!" + "Z".repeat(43),
    rows,
    "!command:test",
  );
  expect(client.sendStateEvent).toHaveBeenCalledTimes(3);
});
test("circuit invites are explicit and history starts on join", async () => {
  const client = setup();
  expect(await createCircuit(client as any, "Escort", [pilot])).toBe(
    "!new:test",
  );
  expect(client.createRoom).toHaveBeenCalledWith(
    expect.objectContaining({
      invite: [pilot],
      preset: "private_chat",
      initial_state: expect.arrayContaining([
        expect.objectContaining({
          type: "m.room.encryption",
          content: { algorithm: "m.megolm.v1.aes-sha2" },
        }),
        expect.objectContaining({
          type: "m.room.history_visibility",
          content: { history_visibility: "joined" },
        }),
      ]),
    }),
  );
});
test("publish active assignment only after organization link and roster; reject duplicate crew circuits", async () => {
  const client = setup();
  await assignStations(client as any, op, org, rows, "!command:test");
  expect(
    client.sendStateEvent.mock.calls.map((args: any[]) => args[1]),
  ).toEqual(["m.space.child", "org.hailfreq.roster", "org.hailfreq.operation"]);
  expect(client.sendStateEvent).toHaveBeenLastCalledWith(
    op,
    "org.hailfreq.operation",
    expect.objectContaining({
      organizationId: org,
      state: "active",
      ordersId: "!command:test",
      name: "Rescue",
    }),
    "",
  );
  await expect(
    assignStations(
      client as any,
      op,
      org,
      [rows[0], { ...rows[1], circuitId: rows[0].circuitId }],
      "!command:test",
    ),
  ).rejects.toThrow();
  expect(client.sendStateEvent).toHaveBeenCalledTimes(3);
});
test("assign crew includes the visual fleet editor and explicit, non-authorizing leadership choices", () => {
  const html = view([], rows);
  for (const label of [
    "New ship name",
    "Move @helm:test",
    "Role for @helm:test",
    "Orders for @helm:test",
    "Room for Escort",
  ])
    expect(html).toContain(`aria-label="${label}"`);
  expect(html).toContain("Ship lead");
  expect(html).toContain("Squad lead");
  expect(html).not.toContain(`aria-label="Orders for ${me}"`);
});
test("invalid role labels are rejected before writes; standby clears roles", async () => {
  const client = setup(["@old:test"]);
  Object.assign(client.entries[0], { role: "Ship lead" });
  await expect(
    assignStations(
      client as any,
      op,
      org,
      [rows[0], { ...rows[1], role: "x".repeat(81) }],
      "!command:test",
    ),
  ).rejects.toThrow(/role/i);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
  await assignStations(
    client as any,
    op,
    org,
    [rows[0], { ...rows[1], role: "Squad lead", orders: false }],
    "",
  );
  const saved = client.sendStateEvent.mock.calls[1][2].entries;
  expect(saved[1]).toMatchObject({ role: "Squad lead", orders: false });
  expect(saved[2]).toMatchObject({
    role: "",
    orders: false,
    status: "pending",
  });
});
import * as radioSetup from "../../src/renderer/matrix/stationSetup";
test("preflight is read-only, reports remote checks separately and catches a late invite", async () => {
  const client = setup();
  const check = () =>
    radioSetup.fleetPreflight(client as any, op, org, rows, "!command:test");
  expect(check()).toMatchObject({
    blocked: "",
    remote: ["Escort"],
    assigned: 2,
  });
  client.getRooms()[1].getMembersWithMembership = () => [
    { userId: "@other:test" },
  ];
  expect(check().blocked).toMatch(/orders room/i);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
  expect(client.createRoom).not.toHaveBeenCalled();
});
test.each(["completed", "archived"])(
  "cannot reactivate a %s operation from an old draft",
  async (state) => {
    const client = setup([], state);
    await expect(
      assignStations(client as any, op, org, rows, "!command:test"),
    ).rejects.toThrow(/planning or active/i);
    expect(client.sendStateEvent).not.toHaveBeenCalled();
  },
);
test.each(["crew", "orders"] as const)(
  "proposes only the exact %s audience and creates nothing until explicitly confirmed",
  async (kind) => {
    const client = setup();
    const team = [...rows, { ...rows[0], userId: "@gunner:test" }];
    const plan = radioSetup.roomProposal(team, me, kind)!;
    expect(plan.members).toEqual(
      kind === "orders" ? [me, pilot] : [me, "@gunner:test"],
    );
    expect(client.createRoom).not.toHaveBeenCalled();
    await radioSetup.createPlannedRoom(client as any, op, org, team, plan);
    expect(client.createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        invite: plan.members.slice(1),
        preset: "private_chat",
      }),
    );
    expect(client.sendStateEvent).not.toHaveBeenCalled();
  },
);
test.each([
  "stale",
  "left",
  "wrong sender",
  "not admin",
  "non-space",
  "duplicate",
  "closed",
  "self only",
  "changed account",
])("reject %s before making a room or inviting anyone", async (reason) => {
  const client = setup();
  const draft = rows.map((r) => ({ ...r }));
  const plan = radioSetup.roomProposal(draft, me, "orders")!;
  const room = client.getRoom(op)! as any;
  if (reason === "stale") draft[1].orders = false;
  if (reason === "left")
    room.getMember = (id: string) => ({
      membership: id === pilot ? "leave" : "join",
      powerLevel: 100,
    });
  if (reason === "wrong sender")
    room.currentState.getStateEvents = () => ({
      getContent: () => ({ state: "planning", commanderId: me }),
      getSender: () => pilot,
    });
  if (reason === "not admin")
    room.getMember = () => ({ membership: "join", powerLevel: 0 });
  if (reason === "non-space") room.isSpaceRoom = () => false;
  if (reason === "duplicate") draft.push(rows[1]);
  if (reason === "closed")
    room.currentState.getStateEvents = () => ({
      getContent: () => ({ state: "completed", commanderId: me }),
      getSender: () => me,
    });
  if (reason === "self only") plan.members = [me];
  if (reason === "changed account") client.getUserId = () => pilot;
  await expect(
    radioSetup.createPlannedRoom(client as any, op, org, draft, plan),
  ).rejects.toThrow();
  expect(client.createRoom).not.toHaveBeenCalled();
});
test("planner guides a commander without treating pasted IDs as verified", () => {
  const html = view([], rows);
  expect(html).toContain('aria-label="Fleet preflight"');
  expect(html).toContain("Choose an organization above the fleet.");
  expect(html).toContain("Verified by the server at assignment check");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Activate roster/);
});
test("never invite a vanished checkbox recipient from the manual crew form", async () => {
  const client = setup();
  const space = client.getRoom(op) as any;
  space.getMember = (id: string) => ({
    membership: id === pilot ? "leave" : "join",
  });
  await expect(
    createCircuit(client as any, "Escort", [pilot], op),
  ).rejects.toThrow(/member/i);
  expect(client.createRoom).not.toHaveBeenCalled();
});
test("preflight explains what to do before the first room is created", () => {
  const client = setup();
  const draft = rows.map((r) => ({ ...r, circuitId: "", orders: false }));
  expect(
    radioSetup.fleetPreflight(client as any, op, org, draft, "").blocked,
  ).toContain("Review crew room");
  draft[0].circuitId = rows[0].circuitId;
  expect(
    radioSetup.fleetPreflight(client as any, op, org, draft, "").blocked,
  ).toContain("Escort");
});
test("the organization and the operation must both be spaces with a trusted commander before activation", async () => {
  const client = setup();
  const space = client.getRoom(op) as any;
  space.currentState.getStateEvents = () => ({
    getContent: () => ({ state: "active", commanderId: me }),
    getSender: () => pilot,
  });
  await expect(
    assignStations(client as any, op, org, rows, "!command:test"),
  ).rejects.toThrow(/Commander/);
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test.each(["x".repeat(81), "Polaris\nFake"])(
  "an invalid ship never points to an unavailable Review button",
  async (shipId) => {
    const client = setup();
    const bad = [{ ...rows[0], shipId, circuitId: "" }];
    expect(
      radioSetup.fleetPreflight(client as any, op, org, bad, "").blocked,
    ).toMatch(/ship name/i);
    expect(radioSetup.roomProposal(bad, me, "crew")).toBeUndefined();
    await expect(
      assignStations(client as any, op, org, [{ ...rows[0], shipId }], ""),
    ).rejects.toThrow(/ship name/i);
    expect(client.sendStateEvent).not.toHaveBeenCalled();
  },
);
test("a late departure from only the organization blocks activation and invitations", async () => {
  const client = setup();
  const space = client.getRoom(org)! as any;
  expect(space).not.toBe(client.getRoom(op));
  const check = () =>
    radioSetup.fleetPreflight(client as any, op, org, rows, "!command:test");
  const seen = radioSetup.roomProposal(rows, me, "orders")!;
  expect(check().blocked).toBe("");
  space.getMember = (id: string) => ({
    membership: id === pilot ? "leave" : "join",
    powerLevel: 100,
  });
  expect(client.getRoom(op)?.getMember()).toMatchObject({ membership: "join" });
  expect(check().blocked).toContain(pilot);
  await expect(
    radioSetup.createPlannedRoom(client as any, op, org, rows, seen),
  ).rejects.toThrow();
  await expect(
    assignStations(client as any, op, org, rows, "!command:test"),
  ).rejects.toThrow();
  expect(client.createRoom).not.toHaveBeenCalled();
  expect(client.sendStateEvent).not.toHaveBeenCalled();
});
test("activation and the reason it is locked belong in the same preflight panel", () => {
  const html = view([], rows)
    .split('aria-label="Fleet preflight"')[1]
    .split("</section>")[0];
  expect(html).toContain("Before you can activate");
  expect(html).toContain("Activate roster");
  expect(html).not.toContain("Paste the room ID");
  expect(html).toContain("Room ID supplied");
});
