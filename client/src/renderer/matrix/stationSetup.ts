import type { MatrixClient } from "matrix-js-sdk";
import { Preset } from "matrix-js-sdk";
import { getRoster, OPERATION_EVENT, ROSTER_EVENT } from "./operations";

export interface SeatInput {
  userId: string;
  shipId: string;
  circuitId: string;
  orders: boolean;
}
// Matrix room v12 uses a domainless, unpadded base64url room ID.
const roomId = /^!(?:[\w-]{43}|[^\s/:]+:[^\s/]+)$/;
export async function createCircuit(
  client: MatrixClient,
  name: string,
  others: string[],
) {
  if (!name.trim() || others.includes(client.getUserId() ?? ""))
    throw Error("Invalid circuit");
  const result = await client.createRoom({
    preset: Preset.PrivateChat,
    name: `Radio · ${name.trim()}`,
    invite: [...new Set(others)],
    initial_state: [
      {
        type: "m.room.encryption",
        state_key: "",
        content: { algorithm: "m.megolm.v1.aes-sha2" },
      },
      {
        type: "m.room.history_visibility",
        state_key: "",
        content: { history_visibility: "joined" },
      },
    ],
  });
  return result.room_id;
}

export async function assignStations(
  client: MatrixClient,
  operationId: string,
  organizationId: string,
  rows: SeatInput[],
  ordersId: string,
) {
  const op = client.getRoom(operationId),
    org = client.getRoom(organizationId),
    me = client.getUserId();
  const current = op?.currentState
    .getStateEvents(OPERATION_EVENT as any, "")
    ?.getContent();
  if (
    !me ||
    !op ||
    !org ||
    !current ||
    !roomId.test(organizationId) ||
    operationId === organizationId ||
    current.commanderId !== me ||
    ![org, op].every(
      (room) =>
        (room.getMember(me)?.powerLevel ?? 0) >= 100 &&
        room.getMyMembership() === "join",
    )
  )
    throw Error("Commander access required");
  const previous = getRoster(client, operationId).entries;
  const users = new Set(rows.map((row) => row.userId));
  if (!users.has(me) || users.size !== rows.length)
    throw Error("Assign the commander and each operator once");
  const omitted = previous.filter((entry) => !users.has(entry.userId));
  if (rows.length + omitted.length > 256)
    throw Error("Roster cannot exceed 256 members");
  if (new Set(omitted.map((entry) => entry.userId)).size !== omitted.length)
    throw Error("Duplicate operator in pending roster");
  const command = rows.some((e) => e.orders && e.userId !== me);
  if (
    command &&
    (!roomId.test(ordersId) || [organizationId, operationId].includes(ordersId))
  )
    throw Error("Choose an orders room");
  const entries = rows.map((row) => {
    if (
      ![org, op].every(
        (room) => room.getMember(row.userId)?.membership === "join",
      ) ||
      !row.shipId.trim() ||
      row.shipId.length > 80 ||
      !roomId.test(row.circuitId) ||
      [operationId, organizationId, ordersId].includes(row.circuitId) ||
      rows.some(
        (other) =>
          (other.shipId === row.shipId) !== (other.circuitId === row.circuitId),
      )
    )
      throw Error("Invalid crew assignment");
    return {
      userName: row.userId,
      role: "",
      strikeGroupId: "",
      ...previous.find((e) => e.userId === row.userId),
      ...row,
      status: "assigned",
    };
  });
  for (const entry of omitted) {
    entries.push({
      ...entry,
      status: "pending",
      circuitId: "",
      shipId: "",
      orders: false,
    });
  }
  const send = (
    room: string,
    type: string,
    content: Record<string, unknown>,
    key = "",
  ) => client.sendStateEvent(room, type as any, content, key);
  // Suspend a live deployment before changing its roster. A failed write must not
  // leave a new audience transmitting under the previous operation configuration.
  if (current.state === "active")
    await send(operationId, OPERATION_EVENT, { ...current, state: "planning" });
  await send(
    organizationId,
    "m.space.child",
    { via: [client.getDomain()] },
    operationId,
  );
  await send(operationId, ROSTER_EVENT, { entries });
  await send(operationId, OPERATION_EVENT, {
    ...current,
    organizationId,
    ordersId: command ? ordersId : null,
    state: "active",
    actualStart: current.actualStart ?? new Date().toISOString(),
  });
}
