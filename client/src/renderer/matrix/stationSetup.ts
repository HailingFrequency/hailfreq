import type { MatrixClient, Room } from "matrix-js-sdk";
import { EventType, Preset } from "matrix-js-sdk";
import { getRoster, OPERATION_EVENT, ROSTER_EVENT } from "./operations";

export interface SeatInput {
  userId: string;
  shipId: string;
  circuitId: string;
  orders: boolean;
}
export class StationSetupError extends Error {}

export function circuitAudiences(rows: SeatInput[], me: string) {
  const own = rows.find((row) => row.userId === me);
  const crew = own?.shipId.trim()
    ? rows.filter((row) => row.shipId === own.shipId)
    : [];
  const listeners = rows.filter((row) => row.userId !== me && row.orders);
  return {
    own,
    crew: crew.map((row) => row.userId),
    orders: listeners.length ? [me, ...listeners.map((row) => row.userId)] : [],
  };
}

// Matrix room v12 uses a domainless, unpadded base64url room ID.
const roomId = /^!(?:[\w-]{43}|[^\s/:]+:[^\s/]+)$/;

function validRoomId(id: string) {
  return typeof id === "string" && id.length <= 255 && roomId.test(id);
}

// Another ship's room is intentionally invisible to the commander. Offer to
// copy a single unambiguous ID, never to guess one or overwrite a filled seat.
export function remoteCrewFills(rows: SeatInput[], myShip: string) {
  const fills = [];
  const ships = new Map<string, SeatInput[]>();
  for (const row of rows) {
    if (!row.shipId.trim() || row.shipId === myShip) continue;
    const seats = ships.get(row.shipId) ?? [];
    seats.push(row);
    ships.set(row.shipId, seats);
  }
  for (const [ship, crew] of ships) {
    const ids = new Set(crew.map((row) => row.circuitId).filter(Boolean));
    const [id] = ids;
    const empty = crew.filter((row) => !row.circuitId).map((row) => row.userId);
    if (empty.length && ids.size === 1 && validRoomId(id))
      fills.push({ ship, id, empty });
  }
  return fills;
}

export function matchesCircuit(room: Room, members: string[]) {
  const state = room.currentState;
  if (
    !validRoomId(room.roomId) ||
    room.isSpaceRoom() ||
    room.getMyMembership() !== "join" ||
    room.getJoinedMemberCount() !== members.length ||
    room.getInvitedMemberCount() !== 0 ||
    state.getStateEvents(EventType.RoomEncryption, "")?.getContent()
      .algorithm !== "m.megolm.v1.aes-sha2" ||
    state.getStateEvents(EventType.RoomJoinRules, "")?.getContent()
      .join_rule !== "invite" ||
    state.getStateEvents(EventType.RoomHistoryVisibility, "")?.getContent()
      .history_visibility !== "joined"
  )
    return false;
  const joined = room.getJoinedMembers();
  const ids = new Set(joined.map((member) => member.userId));
  return (
    room.getMembersWithMembership("invite").length === 0 &&
    ids.size === members.length &&
    members.every((id) => ids.has(id)) &&
    joined.some((member) => member.powerLevel >= 100)
  );
}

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
    !validRoomId(organizationId) ||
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
  const { own, crew, orders } = circuitAudiences(rows, me);
  const command = orders.length > 0;
  if (
    command &&
    (!validRoomId(ordersId) || [organizationId, operationId].includes(ordersId))
  )
    throw new StationSetupError(
      "Choose an orders room for the commander and listeners.",
    );
  const entries = rows.map((row) => {
    if (
      ![org, op].every(
        (room) => room.getMember(row.userId)?.membership === "join",
      ) ||
      !row.shipId.trim() ||
      row.shipId.length > 80 ||
      !validRoomId(row.circuitId) ||
      [operationId, organizationId].includes(row.circuitId) ||
      (command && row.circuitId === ordersId)
    )
      throw new StationSetupError(
        `${row.userId}: check both Space memberships, ship name (1–80 characters) and crew room ID. Use a separate room for orders.`,
      );
    if (
      rows.some(
        (other) =>
          (other.shipId === row.shipId) !== (other.circuitId === row.circuitId),
      )
    )
      throw new StationSetupError(
        `${row.shipId}: use the same crew room for everyone aboard and a different room for each other ship.`,
      );
    return {
      userName: row.userId,
      role: "",
      strikeGroupId: "",
      ...previous.find((e) => e.userId === row.userId),
      ...row,
      status: "assigned",
    };
  });
  // Only the commander's crew and orders are visible locally. Authorization
  // checks the current room state for each operator on the server.
  const myRoom = own && client.getRoom(own.circuitId);
  if (!myRoom || !matchesCircuit(myRoom, crew))
    throw new StationSetupError(
      "Choose a private encrypted crew room with exactly your shipmates and you. Check that all invites are accepted.",
    );
  for (const { shipId, circuitId } of rows) {
    if (shipId === own.shipId) continue;
    const membership = client.getRoom(circuitId)?.getMyMembership();
    if (membership === "join" || membership === "invite")
      throw new StationSetupError(
        `${shipId}: use a separate crew room without you or an invitation for you.`,
      );
  }
  if (command) {
    const ordersRoom = client.getRoom(ordersId);
    if (!ordersRoom || !matchesCircuit(ordersRoom, orders))
      throw new StationSetupError(
        "Choose a private encrypted orders room with only you and the checked listeners. Check that all invites are accepted.",
      );
  }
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
