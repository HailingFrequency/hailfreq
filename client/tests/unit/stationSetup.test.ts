import { expect, test, vi } from "vitest";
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
function setup(previousIds: string[] = [], state = "planning") {
  const entries = previousIds.map((userId) => ({ userId, status: "pending" }));
  const room = {
    getMyMembership: () => "join",
    getMember: () => ({ membership: "join", powerLevel: 100 }),
    currentState: {
      getStateEvents: (type: string) => ({
        getContent: () =>
          type === "org.hailfreq.roster"
            ? { entries }
            : { commanderId: me, name: "Rescue", state },
      }),
    },
  };
  return {
    getUserId: () => me,
    getRoom: () => room,
    getDomain: () => "test",
    createRoom: vi.fn(async () => ({ room_id: "!new:test" })),
    sendStateEvent: vi.fn(),
  };
}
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
