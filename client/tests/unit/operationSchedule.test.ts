import { expect, it, vi } from "vitest";
import {
  setOperationStart,
  listOperations,
  getOperation,
  OPERATION_EVENT,
} from "@/renderer/matrix/operations";
import type { MatrixClient } from "matrix-js-sdk";

const commander = "@lead:lab",
  id = "!op:lab",
  initial = "2090-03-03T01:00:00.000Z",
  moved = "2090-03-05T02:00:00.000Z";
const schedule = "org.hailfreq.schedule";
function fixture(
  { sender, override }: { sender: string | undefined; override: boolean } = {
    sender: commander,
    override: true,
  },
) {
  const op = {
    name: "Patrol",
    commanderId: commander,
    description: "Flight",
    state: "planning",
    scheduledStart: initial,
  };
  const event = { start: moved as unknown, sender: commander };
  const room = {
    roomId: id,
    getMyMembership: () => "join",
    currentState: {
      maySendStateEvent: () => true,
      getStateEvents: (type: string, key: string) => {
        if (type === OPERATION_EVENT && !key)
          return { getSender: () => sender, getContent: () => op };
        if (override && type === schedule && key === commander)
          return {
            getSender: () => event.sender,
            getContent: () => ({ scheduledStart: event.start }),
          };
        return null;
      },
    },
  };
  const send = vi.fn().mockResolvedValue({ event_id: "$schedule" });
  const client = {
    getRooms: () => [room],
    getRoom: () => room,
    getUserId: () => commander,
    sendStateEvent: send,
  } as unknown as MatrixClient;
  return { client, room, op, event, send };
}

it.each([
  { sender: "@other:lab", override: false },
  { sender: undefined, override: false },
  { sender: "@other:lab", override: true },
  { sender: undefined, override: true },
])("rejects operation sender $sender on both reads (override: $override)", async (options) => {
  const { client } = fixture(options);
  expect.soft(listOperations(client)).toEqual([]);
  await expect(getOperation(client, id)).rejects.toThrow(/sender/i);
});
it("follows the commander's separate schedule, including explicit removal, on both reads", async () => {
  const { client, event } = fixture();
  expect(listOperations(client)[0].scheduledStart).toBe(moved);
  event.start = null;
  expect((await getOperation(client, id)).scheduledStart).toBeUndefined();
  event.start = moved;
  event.sender = "@other:lab";
  expect(listOperations(client)[0].scheduledStart).toBe(initial);
});
it("ignores departed, invited and malformed rooms without losing the rest", () => {
  const { client, room } = fixture();
  const left = { ...room, getMyMembership: () => "leave" },
    invite = { ...room, getMyMembership: () => "invite" };
  const bad = {
    ...room,
    currentState: {
      getStateEvents: () => ({ getContent: () => ({ state: "unexpected" }) }),
    },
  };
  const rooms = [room, left, invite, bad];
  client.getRooms = () =>
    rooms as unknown as ReturnType<MatrixClient["getRooms"]>;
  expect(listOperations(client).map((o) => o.id)).toEqual([id]);
});
it("sends a timing edit only, never an operation or roster replacement", async () => {
  const { client, send } = fixture();
  const op = await getOperation(client, id);
  await setOperationStart(client, op, initial);
  expect(send.mock.calls).toEqual([
    [id, schedule, { scheduledStart: initial }, commander],
  ]);
});
it.each([
  "wrong user",
  "left",
  "no power",
  "changed start",
  "completed",
  "archived",
  "wrong author",
])("blocks edits after %s", async (reason) => {
  const { client, room, event, op, send } = fixture();
  const draft = await getOperation(client, id);
  if (reason === "wrong user") client.getUserId = () => "@other:lab";
  if (reason === "left") room.getMyMembership = () => "leave";
  if (reason === "no power") room.currentState.maySendStateEvent = () => false;
  if (reason === "changed start") event.start = null;
  if (reason === "wrong author") op.commanderId = "@other:lab";
  if (reason === "archived" || reason === "completed") op.state = reason;
  await expect(setOperationStart(client, draft, null)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it.each([
  "invalid",
  "2030-02-30T12:00:00Z",
  "2001-01-01T00:00:00Z",
  "2090-01-01T10:00",
])("will not publish %s", async (start) => {
  const { client, send } = fixture();
  await expect(
    setOperationStart(client, await getOperation(client, id), start),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
