import type { MatrixClient, Room } from "matrix-js-sdk";
import { EventType, Preset } from "matrix-js-sdk";
import { getRoster, OPERATION_EVENT, ROSTER_EVENT } from "./operations";

export interface SeatInput {
  userId: string;
  shipId: string;
  circuitId: string;
  orders: boolean;
  role?: string;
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

export function validRoomId(id: string) {
  return typeof id === "string" && id.length <= 255 && roomId.test(id);
}

// Both legacy channels and dedicated radio rooms are created without a room
// type. Require the immutable creation state, not an absence of invite flags:
// accepting a DM replaces m.room.member but keeps its direct room type.
export function hasCircuitCreation(room: Room) {
  const create = room.currentState.getStateEvents(EventType.RoomCreate, "");
  const content = create?.event?.content ?? create?.getContent?.();
  return (
    !!content &&
    !create?.isRedacted?.() &&
    (typeof content.room_version === "string" || typeof content.creator === "string") &&
    content.type === undefined &&
    !Object.hasOwn(content, "org.hailfreq.direct")
  );
}

// Another ship normally has no local room. Never treat a known direct room
// as an unseen crew just because the commander left it.
export function possibleRemoteCrew(client: MatrixClient, id: string) {
  const room = client.getRoom(id);
  if (!room) return true;
  const membership = room.getMyMembership();
  return membership !== "join" && membership !== "invite" && hasCircuitCreation(room);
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
    !hasCircuitCreation(room) ||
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
  operationId?: string,
  dutyId?: string,
) {
  if (operationId !== undefined) {
    const room = client.getRoom(operationId);
    if (
      !room ||
      room.getMyMembership() !== "join" ||
      others.some(
        (id) =>
          room.getMember(id)?.membership !== "join" ||
          !room.getJoinedMembers().some((member) => member.userId === id),
      )
    )
      throw new StationSetupError(
        "Operation membership changed. Clear invitees and choose the crew again.",
      );
  }
  if (!name.trim() || others.includes(client.getUserId() ?? ""))
    throw Error("Invalid circuit");
  const result = await client.createRoom({
    preset: Preset.PrivateChat,
    ...(dutyId ? {power_level_content_override:{invite:100}} : {}),
    name: `Radio · ${name.trim()}`,
    invite: [...new Set(others)],
    initial_state: [
      ...(dutyId?[{type:"org.hailfreq.lead.room",state_key:"",content:{requestId:dutyId}}]:[]),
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

function commanderSpaces(
  client: MatrixClient,
  operationId: string,
  organizationId: string,
) {
  const op = client.getRoom(operationId),
    org = client.getRoom(organizationId),
    me = client.getUserId();
  const meta = op?.currentState.getStateEvents(OPERATION_EVENT as any, "");
  const current = meta?.getContent();
  if (
    !me ||
    !op ||
    !org ||
    !current ||
    !validRoomId(organizationId) ||
    operationId === organizationId ||
    current.commanderId !== me ||
    meta?.getSender() !== me ||
    ![org, op].every(
      (room) =>
        room.isSpaceRoom() &&
        (room.getMember(me)?.powerLevel ?? 0) >= 100 &&
        room.getMyMembership() === "join",
    )
  )
    throw new StationSetupError("Commander access required");
  if (!["planning", "active"].includes(current.state))
    throw new StationSetupError("Use a planning or active operation.");
  return { op, org, me, current };
}

export type RoomProposal = {
  kind: "crew" | "orders";
  members: string[];
  name: string;
};
function validShipName(name: string) {
  return !!name.trim() && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name);
}
export function roomProposal(
  rows: SeatInput[],
  me: string,
  kind: RoomProposal["kind"],
): RoomProposal | undefined {
  const { own, crew, orders } = circuitAudiences(rows, me);
  if (
    !own?.shipId.trim() ||
    rows.length > 256 ||
    rows.some((row) => !validShipName(row.shipId)) ||
    new Set(rows.map((r) => r.userId)).size !== rows.length
  )
    return;
  const people = kind === "orders" ? orders : crew;
  if (!people.includes(me)) return;
  return {
    kind,
    members: [me, ...people.filter((id) => id !== me).sort()],
    name: kind === "orders" ? "Orders" : `${own.shipId} crew`,
  };
}

export async function createPlannedRoom(
  client: MatrixClient,
  operationId: string,
  organizationId: string,
  rows: SeatInput[],
  seen: RoomProposal,
) {
  const { me, op, org } = commanderSpaces(client, operationId, organizationId);
  const now = roomProposal(rows, me, seen.kind);
  if (
    !now ||
    now.name !== seen.name ||
    now.members.length !== seen.members.length ||
    now.members.some(
      (id, i) =>
        id !== seen.members[i] ||
        [op, org].some((room) => room.getMember(id)?.membership !== "join"),
    )
  )
    throw new StationSetupError(
      "Crew changed. Check both Space memberships and review the invitation again.",
    );
  return createCircuit(client, now.name, now.members.slice(1));
}

function prepareStations(
  client: MatrixClient,
  operationId: string,
  organizationId: string,
  rows: SeatInput[],
  ordersId: string,
) {
  const { op, org, me, current } = commanderSpaces(
    client,
    operationId,
    organizationId,
  );
  const previous = getRoster(client, operationId).entries;
  const users = new Set(rows.map((row) => row.userId));
  if (!users.has(me) || users.size !== rows.length)
    throw new StationSetupError("Assign the commander and each operator once");
  const omitted = previous.filter((entry) => !users.has(entry.userId));
  if (rows.length + omitted.length > 256)
    throw new StationSetupError("Roster cannot exceed 256 members");
  if (new Set(omitted.map((entry) => entry.userId)).size !== omitted.length)
    throw new StationSetupError("Duplicate operator in pending roster");
  const command = circuitAudiences(rows, me).orders.length > 0;
  if (
    command &&
    (!validRoomId(ordersId) || [organizationId, operationId].includes(ordersId))
  )
    throw new StationSetupError(
      "Choose an orders room for the commander and listeners.",
    );
  const entries = rows.map((row) => {
    if (
      row.role !== undefined &&
      (typeof row.role !== "string" ||
        row.role.length > 80 ||
        /[\x00-\x1f\x7f]/.test(row.role))
    )
      throw new StationSetupError(
        `${row.userId}: choose a role of at most 80 characters.`,
      );
    if (
      ![org, op].every(
        (room) => room.getMember(row.userId)?.membership === "join",
      ) ||
      !validShipName(row.shipId) ||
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
  const assigned = entries.slice();
  const checkCircuits = () => validateCircuits(client, assigned, me, ordersId);
  checkCircuits();
  for (const entry of omitted) {
    entries.push({
      ...entry,
      status: "pending",
      role: "",
      circuitId: "",
      shipId: "",
      orders: false,
    });
  }
  return { current, entries, command, checkCircuits };
}

function validateCircuits(
  client: MatrixClient,
  rows: SeatInput[],
  me: string,
  ordersId: string,
) {
  const { own, crew, orders } = circuitAudiences(rows, me);
  // Only the commander's crew and orders are visible locally. Authorization
  // checks the current room state for each operator on the server.
  const myRoom = own && client.getRoom(own.circuitId);
  if (!myRoom || !matchesCircuit(myRoom, crew))
    throw new StationSetupError(
      "Choose a private encrypted crew room with exactly your shipmates and you. Check that all invites are accepted.",
    );
  for (const { shipId, circuitId } of rows) {
    if (shipId === own.shipId) continue;
    if (!possibleRemoteCrew(client, circuitId))
      throw new StationSetupError(
        `${shipId}: use a separate crew room without you or an invitation for you.`,
      );
  }
  if (orders.length) {
    const ordersRoom = client.getRoom(ordersId);
    if (!ordersRoom || !matchesCircuit(ordersRoom, orders))
      throw new StationSetupError(
        "Choose a private encrypted orders room with only you and the checked listeners. Check that all invites are accepted.",
      );
  }
}

// Run the same local checks again on activation. Other ships are private:
// accepting an ID here does not establish membership or authorize voice.
export function fleetPreflight(
  client: MatrixClient,
  operationId: string,
  organizationId: string,
  rows: SeatInput[],
  ordersId: string,
) {
  const me = client.getUserId();
  const seat = rows.find((row) => row.userId === me);
  const own = seat?.shipId;
  const remote = [
    ...new Set(
      rows.map((row) => row.shipId).filter((ship) => ship && ship !== own),
    ),
  ];
  const summary = { remote, assigned: rows.length };
  if (!organizationId)
    return { ...summary, blocked: "Choose an organization above the fleet." };
  if (!me || !seat || !own?.trim())
    return { ...summary, blocked: "Move yourself from Standby to your ship." };
  try {
    const { op, org } = commanderSpaces(client, operationId, organizationId);
    if (rows.length > 256)
      return { ...summary, blocked: "Roster cannot exceed 256 members." };
    for (const row of rows) {
      if (!validShipName(row.shipId))
        return {
          ...summary,
          blocked: `${row.userId}: choose a ship name with 1–80 characters and no control characters.`,
        };
      if (
        [org, op].some(
          (space) => space.getMember(row.userId)?.membership !== "join",
        )
      )
        return {
          ...summary,
          blocked: `${row.userId} must join both the organization and the operation.`,
        };
    }
    if (rows.some((row) => row.shipId === own && !row.circuitId))
      return {
        ...summary,
        blocked: "Choose an existing crew room or select Review crew room.",
      };
    if (rows.some((row) => row.orders && row.userId !== me) && !ordersId)
      return {
        ...summary,
        blocked: "Choose an existing orders room or select Review orders room.",
      };
    const missing = rows.find((row) => !row.circuitId);
    if (missing)
      return {
        ...summary,
        blocked: `${missing.shipId}: ask its lead for the private crew room ID.`,
      };
    const { crew, orders } = circuitAudiences(rows, me);
    const pending = new Set<string>();
    for (const [id, people] of [
      [seat.circuitId, crew],
      [ordersId, orders],
    ] as const) {
      if (!people.length || !id) continue;
      const room = client.getRoom(id);
      if (room?.getMyMembership() !== "join") continue;
      for (const user of people)
        if (room.getMember(user)?.membership === "invite") pending.add(user);
    }
    if (pending.size)
      return {
        ...summary,
        blocked: `Waiting for acceptance: ${[...pending].join(", ")}.`,
      };
    prepareStations(client, operationId, organizationId, rows, ordersId);
    return { ...summary, blocked: "" };
  } catch (error) {
    return {
      ...summary,
      blocked:
        error instanceof StationSetupError
          ? error.message
          : "Cannot verify this draft. Check membership and room settings.",
    };
  }
}

export async function assignStations(
  client: MatrixClient,
  operationId: string,
  organizationId: string,
  rows: SeatInput[],
  ordersId: string,
) {
  const { current, entries, command, checkCircuits } = prepareStations(
    client,
    operationId,
    organizationId,
    rows,
    ordersId,
  );
  const send = (
    room: string,
    type: string,
    content: Record<string, unknown>,
    key = "",
  ) => client.sendStateEvent(room, type as any, content, key);
  // Suspend a live deployment before changing its roster. A failed write must not
  // leave a new audience transmitting under the previous operation configuration.
  if (current.state === "active")
    await send(operationId, OPERATION_EVENT, { ...current, state: "planning", ordersId: null });
  await send(
    organizationId,
    "m.space.child",
    { via: [client.getDomain()] },
    operationId,
  );
  // Sync may have resolved another ship's ID while a write was in flight.
  checkCircuits();
  await send(operationId, ROSTER_EVENT, { entries });
  checkCircuits();
  await send(operationId, OPERATION_EVENT, {
    ...current,
    organizationId,
    ordersId: command ? ordersId : null,
    state: "active",
    actualStart: current.actualStart ?? new Date().toISOString(),
  });
}
