import { it, expect, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk";
import { createOperation, OPERATION_EVENT } from "@/renderer/matrix/operations";
const op = "!flight:demo",
  org = "!fleet:demo",
  commander = "@rock:demo",
  pilot = "@pilot:demo",
  gunner = "@gunner:demo",
  crew = "!escort:demo";
const request = "org.hailfreq.lead.request",
  reply = "org.hailfreq.lead.reply";
it.each([false, true])(
  "opts into lead duties independently of attendance: %s",
  async (attendance) => {
    const rules = {
      state_default: 50,
      events: { "m.room.encryption": 100 },
      invite: 100,
    };
    const createRoom = vi.fn().mockResolvedValue({ room_id: op }),
      sendStateEvent = vi.fn();
    const client = {
      getUserId: () => commander,
      createRoom,
      getStateEvent: async () => rules,
      sendStateEvent,
    } as unknown as MatrixClient;
    await createOperation(
      client,
      "Flight",
      "Patrol",
      undefined,
      attendance,
      true,
    );
    expect(createRoom.mock.calls[0][0].initial_state[1].content.leadSetup).toBe(
      true,
    );
    expect(sendStateEvent.mock.calls).toEqual([
      [
        op,
        "m.room.power_levels",
        {
          ...rules,
          events: {
            ...rules.events,
            [request]: 100,
            [reply]: 0,
            ...(attendance ? { "org.hailfreq.attendance": 0 } : {}),
          },
        },
        "",
      ],
    ]);
  },
);
import * as duties from "@/renderer/matrix/unitLeads";
import type { SeatInput } from "@/renderer/matrix/stationSetup";
const ship = "Escort";
const seats: SeatInput[] = [commander, pilot, gunner].map((userId, i) => ({
  userId,
  shipId: i ? ship : "Flag",
  role: "Scout",
  orders: i === 1,
  circuitId: "",
}));
function fixture() {
  const events = new Map();
  let n = 0,
    me = commander;
  const ids = [commander, pilot, gunner];
  const put = (
    room: string,
    type: string,
    key: string,
    content: object,
    author = commander,
    id = `$ev${++n}`,
    replaces_state?: string,
  ) => {
    events.set([room, type, key].join("|"), {
      getContent: () => content,
      getUnsigned: () => ({ replaces_state }),
      getStateKey: () => key,
      getSender: () => author,
      getId: () => id,
    });
    return id;
  };
  const rooms = new Map();
  function room(id: string, who: string[], creator: string) {
    const members = who.map((userId) => ({
      userId,
      membership: "join",
      powerLevel: userId === creator ? 100 : 0,
    }));
    for (const member of members)
      put(
        id,
        "m.room.member",
        member.userId,
        { membership: "join" },
        member.userId,
      );
    const value = {
      roomId: id,
      isSpaceRoom: () => id !== crew,
      getCreator: () => creator,
      getMember: (key: string) => members.find((m) => m.userId === key),
      getJoinedMembers: () => members,
      getMyMembership: () =>
        members.some((m) => m.userId === me) ? "join" : "leave",
      getJoinedMemberCount: () => members.length,
      getInvitedMemberCount: () => 0,
      getMembersWithMembership: () => [],
      currentState: {
        maySendStateEvent: () => true,
        getStateEvents: (t: string, k?: string) =>
          k === undefined
            ? [...events.entries()]
                .filter(([key]) => key.startsWith(id + "|" + t + "|"))
                .map(([, e]) => e)
            : events.get([id, t, k].join("|")),
      },
    };
    rooms.set(id, value);
    return value;
  }
  const meta = { leadSetup: true, commanderId: commander, state: "planning" };
  function addOperation(id: string) {
    const operation = room(id, ids, commander);
    put(id, OPERATION_EVENT, "", meta);
    put(id, "m.room.power_levels", "", {
      events: { [request]: 100, [reply]: 0 },
    });
    return operation;
  }
  const operation = addOperation(op),
    group = room(org, ids, commander);
  const send = vi.fn(
    async (id: string, t: string, body: object, k: string) => ({
      event_id: put(id, t, k, body, me),
    }),
  );
  const createRoom = vi.fn(
    async (config: { initial_state: { type: string; content: object }[] }) => {
      room(crew, [pilot, gunner], pilot);
      put(crew, "m.room.create", "", { room_version: "11" }, pilot);
      for (const item of config.initial_state)
        put(crew, item.type, "", item.content, pilot);
      put(crew, "m.room.join_rules", "", { join_rule: "invite" }, pilot);
      return { room_id: crew };
    },
  );
  const client = {
    getUserId: () => me,
    getRoom: (id: string) => rooms.get(id),
    getRooms: () => [...rooms.values()],
    sendStateEvent: send,
    createRoom,
  } as unknown as MatrixClient;
  const draft = () =>
    duties.planDuty(client, op, org, seats, ship, pilot, "Captain")!;
  return {
    client,
    send,
    createRoom,
    as: (id: string) => {
      me = id;
    },
    put,
    group,
    operation,
    addOperation,
    draft,
    meta,
    rooms,
  };
}
it("only the commander explicitly delegates one separate unit without sending orders, circuits or admin rights", async () => {
  const { client, draft, send, as } = fixture();
  expect(duties.planDuty).toBeTypeOf("function");
  const plan = draft();
  expect(plan.members).toEqual([gunner, pilot]);
  await duties.dispatchDuty(client, op, seats, plan);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]).toEqual([
    op,
    request,
    expect.objectContaining({
      lead: pilot,
      ship,
      kind: "Captain",
      members: [gunner, pilot],
    }),
    "unit:Escort",
  ]);
  expect(JSON.stringify(send.mock.calls)).not.toMatch(
    /orders|circuitId|Scout|power_levels/,
  );
  as(gunner);
  expect(duties.myDuties(client, op)).toHaveLength(0);
  as(pilot);
  expect(duties.myDuties(client, op)[0]).toMatchObject({ lead: pilot, ship });
  await expect(duties.dispatchDuty(client, op, seats, plan)).rejects.toThrow();
});
async function delegated() {
  const ctx = fixture();
  const { client, as, draft } = ctx;
  await duties.dispatchDuty(client, op, seats, draft());
  as(pilot);
  const duty = duties.myDuties(client, op)[0];
  return { ...ctx, duty };
}
it("lets only the designated lead create a marked private room, then report after exact acceptance", async () => {
  const { client, as, createRoom, send, duty } = await delegated();
  expect(duties.openUnit).toBeTypeOf("function");
  as(gunner);
  await expect(duties.openUnit(client, op, duty)).rejects.toThrow();
  expect(createRoom).not.toHaveBeenCalled();
  as(pilot);
  await duties.openUnit(client, op, duty);
  expect(createRoom.mock.calls[0][0]).toMatchObject({
    invite: [gunner],
    preset: "private_chat",
    power_level_content_override: { invite: 100 },
  });
  expect(duties.unitRoom(client, op, duty)?.roomId).toBe(crew);
  await expect(duties.openUnit(client, op, duty)).rejects.toThrow();
  await duties.reportUnit(client, op, duty, crew, ["Gunner", "Pilot"]);
  expect(send.mock.calls[1]).toEqual([
    op,
    reply,
    { requestId: duty.id, roomId: crew, roles: ["Gunner", "Pilot"] },
    pilot,
  ]);
  as(commander);
  expect(duties.unitRoom(client, op, duty)).toBeUndefined();
  const proposal = duties.proposal(client, op, org, seats, duty)!;
  expect(proposal.roomId).toBe(crew);
  const updated = duties.adoptUnit(client, op, org, seats, duty, proposal);
  expect(updated[0]).toEqual(seats[0]);
  expect(updated[1]).toMatchObject({
    role: "Pilot",
    circuitId: crew,
    orders: true,
  });
  expect(updated[2]).toMatchObject({
    role: "Gunner",
    circuitId: crew,
    orders: false,
  });
  expect(seats[1].circuitId).toBe("");
  expect(send).toHaveBeenCalledTimes(2);
});
it("revokes one request and rejects delayed screen actions without touching the live roster", async () => {
  const { client, duty, as, send } = await delegated();
  expect(duties.cancelDuty).toBeTypeOf("function");
  await expect(duties.cancelDuty(client, op, duty)).rejects.toThrow();
  as(commander);
  await duties.cancelDuty(client, op, duty);
  expect(send.mock.calls[1]).toEqual([op, request, {}, "unit:Escort"]);
  as(pilot);
  expect(duties.myDuties(client, op)).toEqual([]);
  await expect(duties.openUnit(client, op, duty)).rejects.toThrow();
});
it.each([
  "membership",
  "org",
  "admin",
  "new operation",
  "opt out",
  "forged request",
  "cancelled",
  "bad rule",
  "untrusted commander",
  "new request",
])("rechecks authority and audience after %s", async (reason) => {
  const { client, duty, put, group, meta, createRoom } = await delegated();
  if (reason === "membership")
    put(op, "m.room.member", gunner, { membership: "join" }, gunner);
  if (reason === "org")
    put(org, "m.room.member", gunner, { membership: "leave" }, gunner);
  if (reason === "admin") group.getMember(commander)!.powerLevel = 0;
  if (reason === "new operation") put(op, OPERATION_EVENT, "", meta);
  if (reason === "opt out")
    put(op, OPERATION_EVENT, "", { ...meta, leadSetup: false });
  if (reason === "forged request")
    put(op, request, "unit:Escort", duty, gunner);
  if (reason === "cancelled") put(op, request, "unit:Escort", {});
  if (reason === "bad rule")
    put(op, "m.room.power_levels", "", {
      events: { [request]: 0, [reply]: 0 },
    });
  if (reason === "untrusted commander")
    put(op, OPERATION_EVENT, "", meta, pilot);
  if (reason === "new request") put(op, request, "unit:Escort", duty);
  await expect(duties.openUnit(client, op, duty)).rejects.toThrow();
  expect(createRoom).not.toHaveBeenCalled();
});
it("a lead marker cannot turn a DM into a crew room or a proposal", async () => {
  const { client, duty, send, put, as } = await delegated();
  await duties.openUnit(client, op, duty);
  put(crew, "m.room.create", "", { room_version: "11", type: "org.hailfreq.direct" }, pilot);
  expect(duties.unitRoom(client, op, duty)).toBeUndefined();
  await expect(duties.reportUnit(client, op, duty, crew, ["Gunner", "Pilot"])).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  as(commander);
  put(op, reply, pilot, { requestId: duty.id, roomId: crew, roles: ["Gunner", "Pilot"] }, pilot);
  expect(duties.proposal(client, op, org, seats, duty)).toBeUndefined();
});
it.each(["pending", "extra", "changed marker", "forged role", "no permission"])(
  "no ready report after %s",
  async (reason) => {
    const { client, duty, rooms, send, put, operation } = await delegated();
    await duties.openUnit(client, op, duty);
    if (reason === "pending") rooms.get(crew).getInvitedMemberCount = () => 1;
    if (reason === "extra") rooms.get(crew).getJoinedMemberCount = () => 3;
    if (reason === "changed marker")
      put(crew, "org.hailfreq.lead.room", "", { requestId: duty.id }, gunner);
    if (reason === "no permission")
      operation.currentState.maySendStateEvent = () => false;
    await expect(
      duties.reportUnit(client, op, duty, crew, [
        reason === "forged role" ? "Commander" : "Pilot",
        "",
      ]),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  },
);
it.each([
  "forged",
  "malformed role",
  "old",
  "moved",
  "filled",
  "other room",
  "changed proposal",
  "organization",
])("rejects a changed handoff: %s", async (reason) => {
  const { client, duty, as, put } = await delegated();
  await duties.openUnit(client, op, duty);
  await duties.reportUnit(client, op, duty, crew, ["Gunner", "Pilot"]);
  as(commander);
  const review = duties.proposal(client, op, org, seats, duty)!;
  expect(review).toBeDefined();
  const draft = seats.map((s) => ({ ...s }));
  if (reason === "forged") put(op, reply, pilot, review, gunner);
  if (reason === "malformed role")
    put(op, reply, pilot, { ...review, roles: [{}, "Pilot"] }, pilot);
  if (reason === "old")
    put(op, reply, pilot, { ...review, requestId: "$old" }, pilot);
  if (reason === "moved") draft[2].shipId = "Flag";
  if (reason === "filled") draft[1].circuitId = "!else:demo";
  if (reason === "other room") draft[0].circuitId = crew;
  if (reason === "changed proposal")
    put(op, reply, pilot, { ...review, roles: ["Medic", "Pilot"] }, pilot);
  expect(() =>
    duties.adoptUnit(
      client,
      op,
      reason === "organization" ? "!else:demo" : org,
      draft,
      duty,
      review,
    ),
  ).toThrow();
});
it("requires cancellation before reusing a player in a new request", async () => {
  const { client, as } = await delegated();
  as(commander);
  const next = seats.map((s) =>
    s.shipId === ship ? { ...s, shipId: "Other" } : s,
  );
  const plan = duties.planDuty(
    client,
    op,
    org,
    next,
    "Other",
    pilot,
    "Squad lead",
  )!;
  await expect(
    duties.dispatchDuty(client, op, next, plan),
  ).rejects.toBeInstanceOf(duties.DutyConflict);
});
function solo(client: MatrixClient, userId: string, shipId: string, id = op) {
  const next = [{ ...seats[1], userId, shipId }];
  const plan = duties.planDuty(client, id, org, next, shipId, userId, "Captain")!;
  return duties.dispatchDuty(client, id, next, plan);
}
function delaySend(send: ReturnType<typeof fixture>["send"]) {
  let acknowledge!: (result: { event_id: string }) => void;
  const response = new Promise<{ event_id: string }>((resolve) => {
    acknowledge = resolve;
  });
  send.mockImplementationOnce(() => response);
  return acknowledge;
}
it("reserves the original crew across desk remounts before and after acknowledgement", async () => {
  const { client, draft, send } = fixture();
  const acknowledge = delaySend(send);
  const first = duties.dispatchDuty(client, op, seats, draft());
  expect(duties.myDuties(client, op)).toEqual([]);
  await expect(solo(client, gunner, "Other")).rejects.toBeInstanceOf(
    duties.DutyConflict,
  );
  acknowledge({ event_id: "$expected" });
  await expect(first).resolves.toEqual({ event_id: "$expected" });
  expect(duties.myDuties(client, op)).toEqual([]);
  await expect(solo(client, pilot, "Other")).rejects.toBeInstanceOf(
    duties.DutyConflict,
  );
  expect(send).toHaveBeenCalledTimes(1);
});
it("keeps the ship through older events until a direct replacement syncs", async () => {
  const { client, send, put } = fixture();
  send.mockResolvedValueOnce({ event_id: "$expected" });
  await solo(client, pilot, ship);
  put(op, request, "unit:Escort", send.mock.calls[0][2], commander, "$older");
  expect(duties.myDuties(client, op)[0].id).toBe("$older");
  put(op, request, "unit:Escort", {}, commander, "$old", "$older");
  put(op, request, "unit:Other", {}, commander, "$wrongKey", "$expected");
  await expect(solo(client, gunner, ship)).rejects.toThrow(duties.DutyConflict);
  expect(send).toHaveBeenCalledTimes(1);
  put(op, request, "unit:Escort", {}, commander, "$withdrawn", "$expected");
  await solo(client, gunner, ship);
  expect(send).toHaveBeenCalledTimes(2);
});
it.each(["HTTP first", "sync first", "withdraw before HTTP"])(
  "hands the reservation to synced state and permits reuse after withdrawal: %s",
  async (order) => {
    const { client, send, put, draft } = fixture();
    const acknowledge = delaySend(send);
    const plan = draft();
    const first = duties.dispatchDuty(client, op, seats, plan);
    const finish = async () => {
      acknowledge({ event_id: "$expected" });
      await first;
    };
    if (order === "HTTP first") await finish();
    put(op, request, "unit:Escort", plan, commander, "$expected");
    if (order === "sync first") await finish();
    const duty = duties.myDuties(client, op)[0];
    await expect(solo(client, gunner, "Other")).rejects.toThrow(
      duties.DutyConflict,
    );
    await duties.cancelDuty(client, op, duty);
    if (order === "withdraw before HTTP") await finish();
    await solo(client, gunner, "Other");
    expect(send).toHaveBeenCalledTimes(3);
  },
);
it.each(["operation join", "organization leave", "operation epoch"])(
  "drops a reservation invalidated by a changed %s, even before its response",
  async (change) => {
    const { client, draft, send, put, meta } = fixture();
    const acknowledge = delaySend(send);
    const first = duties.dispatchDuty(client, op, seats, draft());
    if (change === "operation epoch") put(op, OPERATION_EVENT, "", meta);
    else if (change === "operation join")
      put(op, "m.room.member", gunner, { membership: "join" }, gunner);
    else put(org, "m.room.member", gunner, { membership: "leave" }, gunner);
    send.mockResolvedValueOnce({ event_id: "$new" });
    await solo(client, pilot, ship);
    acknowledge({ event_id: "$old" });
    await first;
    await expect(solo(client, pilot, ship)).rejects.toThrow(duties.DutyConflict);
    put(op, request, "unit:Escort", {}, commander, "$withdrawn", "$new");
    await solo(client, pilot, ship);
    expect(send).toHaveBeenCalledTimes(3);
  },
);
it("isolates disjoint crews, operations and clients and frees only the failed send", async () => {
  const { client, addOperation, send } = fixture();
  const other = "!other:demo";
  addOperation(other);
  send.mockResolvedValueOnce({ event_id: "$pilot" });
  await solo(client, pilot, ship);
  send.mockRejectedValueOnce(Error("offline"));
  await expect(solo(client, gunner, "Other")).rejects.toThrow("offline");
  await solo(client, gunner, "Other");
  await solo(client, pilot, ship, other);
  await solo(fixture().client, pilot, ship);
  await expect(solo(client, pilot, ship)).rejects.toThrow(duties.DutyConflict);
  expect(send).toHaveBeenCalledTimes(4);
});
it("does not create duplicate rooms on a remount before the room syncs", async () => {
  const { client, duty, createRoom } = await delegated();
  createRoom.mockResolvedValue({ room_id: crew });
  const first = duties.openUnit(client, op, duty);
  const second = duties.openUnit(client, op, duty);
  await expect(first).resolves.toBe(crew);
  await expect(second).rejects.toThrow();
  await expect(duties.openUnit(client, op, duty)).rejects.toThrow();
  expect(createRoom).toHaveBeenCalledTimes(1);
});
it("permits a retry if opening the room failed", async () => {
  const { client, duty, createRoom } = await delegated();
  createRoom.mockRejectedValueOnce(Error("offline"));
  await expect(duties.openUnit(client, op, duty)).rejects.toThrow();
  await expect(duties.openUnit(client, op, duty)).resolves.toBe(crew);
});
