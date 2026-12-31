import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { LEAD_REQUEST, LEAD_REPLY, OPERATION_EVENT } from "./operations";
import {
  createCircuit,
  hasCircuitCreation,
  matchesCircuit,
  possibleRemoteCrew,
  validRoomId,
  type SeatInput,
} from "./stationSetup";
import { crewRoles } from "./rollCall";
export type UnitReport = { requestId: string; roomId: string; roles: string[] };
declare module "matrix-js-sdk/lib/@types/event" {
  interface StateEvents {
    "org.hailfreq.lead.request": Duty | Record<string, never>;
    "org.hailfreq.lead.reply": UnitReport;
  }
}
export type DutyKind = "Captain" | "Squad lead";
export type Duty = {
  ship: string;
  org: string;
  lead: string;
  kind: DutyKind;
  members: string[];
  epoch: string;
  joins: string[][];
};
export type SentDuty = Duty & { id: string };
const key = (ship: string) => `unit:${ship}`;
const validUser = (id: unknown): id is string =>
  typeof id === "string" &&
  id.length <= 255 &&
  /^@[^:\s/\p{Cc}\p{Cf}]+:[^\s/\p{Cc}\p{Cf}]+$/u.test(id);
function get(room: Room, type: string, k = "") {
  return room.currentState.getStateEvents(type, k);
}
function context(client: MatrixClient, id: string) {
  const room = client.getRoom(id),
    me = client.getUserId();
  if (!room || !me || room.getMyMembership() !== "join" || !room.isSpaceRoom())
    return;
  const meta = get(room, OPERATION_EVENT),
    info = meta?.getContent(),
    commander = meta?.getSender(),
    epoch = meta?.getId?.();
  const rules = get(room, "m.room.power_levels")?.getContent().events;
  if (
    !epoch ||
    !validUser(commander) ||
    commander !== info?.commanderId ||
    info?.leadSetup !== true ||
    !["planning", "active"].includes(info.state) ||
    rules?.[LEAD_REQUEST] !== 100 ||
    rules?.[LEAD_REPLY] !== 0
  )
    return;
  return { room, me, epoch, commander };
}
export function leadSetupEnabled(client: MatrixClient, id: string) {
  return !!context(client, id);
}
function makeDuty(
  client: MatrixClient,
  id: string,
  org: string,
  ship: string,
  lead: string,
  kind: DutyKind,
  members: string[],
): Duty | undefined {
  const ctx = context(client, id);
  if (
    !ctx ||
    typeof org !== "string" ||
    !org.startsWith("!") ||
    org.length > 255 ||
    id === org
  )
    return;
  const group = client.getRoom(org);
  if (!group?.isSpaceRoom() || group.getMyMembership() !== "join") return;
  const { room, commander, epoch } = ctx;
  if (
    typeof ship !== "string" ||
    !ship.trim() ||
    ship.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(ship) ||
    !["Captain", "Squad lead"].includes(kind) ||
    !Array.isArray(members) ||
    members.length > 32 ||
    !members.includes(lead) ||
    members.includes(commander) ||
    members.some((x) => !validUser(x)) ||
    new Set(members).size !== members.length
  )
    return;
  const sorted = [...members].sort();
  const joins: string[][] = [];
  for (const space of [room, group]) {
    if ((space.getMember(commander)?.powerLevel ?? 0) < 100) return;
    const stamps: string[] = [];
    for (const user of [commander, ...sorted]) {
      const ev = get(space, "m.room.member", user),
        stamp = ev?.getId();
      if (
        !stamp ||
        ev?.getContent().membership !== "join" ||
        space.getMember(user)?.membership !== "join"
      )
        return;
      stamps.push(stamp);
    }
    joins.push(stamps);
  }
  return { ship, org, lead, kind, members: sorted, epoch, joins };
}
export function planDuty(
  client: MatrixClient,
  id: string,
  org: string,
  seats: SeatInput[],
  ship: string,
  lead: string,
  kind: DutyKind,
) {
  const ctx = context(client, id);
  if (
    !ctx ||
    ctx.me !== ctx.commander ||
    !ctx.room.currentState.maySendStateEvent(LEAD_REQUEST, ctx.me)
  )
    return;
  return makeDuty(
    client,
    id,
    org,
    ship,
    lead,
    kind,
    seats.filter((s) => s.shipId === ship).map((s) => s.userId),
  );
}
function decode(
  client: MatrixClient,
  id: string,
  event?: MatrixEvent | null,
): SentDuty | undefined {
  const data = event?.getContent(),
    eventId = event?.getId();
  if (
    !event ||
    !eventId ||
    !data ||
    event.getSender() !== context(client, id)?.commander ||
    event.getStateKey() !== key(typeof data.ship === "string" ? data.ship : "")
  )
    return;
  const plan = makeDuty(
    client,
    id,
    data.org,
    data.ship,
    data.lead,
    data.kind,
    data.members,
  );
  if (
    !plan ||
    plan.epoch !== data.epoch ||
    JSON.stringify(plan.joins) !== JSON.stringify(data.joins)
  )
    return;
  return { ...plan, id: eventId };
}
export class DutyConflict extends Error {}

// Reserve the reviewed crew, not the editable seats or a particular desk.
type Reservation = {
  room: string;
  duty: Duty;
  expected?: string;
  observed: Set<string>;
};
const pending = new WeakMap<MatrixClient, Set<Reservation>>();

function reconcile(client: MatrixClient, id: string, ctx = context(client, id)) {
  const writes = pending.get(client);
  if (!writes || !ctx) return;
  for (const write of writes) {
    if (write.room !== id) continue;
    const { duty, observed, expected } = write;
    // A new epoch or membership stamp permanently invalidates the request.
    // Missing state alone is not evidence of a change.
    const users = [ctx.commander, ...duty.members];
    const changed = [ctx.room, client.getRoom(duty.org)].some(
      (space, i) =>
        space &&
        users.some((user, j) => {
          const stamp = get(space, "m.room.member", user)?.getId();
          return stamp && stamp !== duty.joins[i][j];
        }),
    );
    if (duty.epoch !== ctx.epoch || changed) {
      writes.delete(write);
      continue;
    }
    const event = get(ctx.room, LEAD_REQUEST, key(duty.ship));
    const eventId = event?.getId();
    // Sync and even withdrawal can beat the PUT response. Remember the IDs
    // observed on this key, but never infer success from matching content.
    if (eventId) {
      observed.add(eventId);
      const replaced = event?.getUnsigned?.().replaces_state;
      if (replaced) observed.add(replaced);
    }
    if (expected) {
      if (observed.has(expected)) writes.delete(write);
      observed.clear();
    }
  }
}

export function myDuties(client: MatrixClient, id: string) {
  const ctx = context(client, id);
  if (!ctx) return [];
  reconcile(client, id, ctx);
  return ctx.room.currentState.getStateEvents(LEAD_REQUEST).flatMap((event) => {
    const duty = decode(client, id, event);
    return duty && (ctx.me === duty.lead || ctx.me === ctx.commander)
      ? [duty]
      : [];
  });
}
export async function dispatchDuty(
  client: MatrixClient,
  id: string,
  seats: SeatInput[],
  seen: Duty,
) {
  const now = planDuty(
    client,
    id,
    seen.org,
    seats,
    seen.ship,
    seen.lead,
    seen.kind,
  );
  if (!now || JSON.stringify(now) !== JSON.stringify(seen))
    throw Error("Review changed crew");
  const overlaps = (d: Duty) =>
    d.ship === now.ship || d.members.some((m) => now.members.includes(m));
  const writes = pending.get(client) ?? new Set<Reservation>();
  if (
    myDuties(client, id).some(overlaps) ||
    [...writes].some((w) => w.room === id && overlaps(w.duty))
  )
    throw new DutyConflict("Ship or crew already requested");
  const write: Reservation = { room: id, duty: now, observed: new Set() };
  pending.set(client, writes);
  writes.add(write);
  try {
    const result = await client.sendStateEvent(
      id,
      LEAD_REQUEST,
      now,
      key(now.ship),
    );
    write.expected = result?.event_id;
    return result;
  } finally {
    if (!write.expected) writes.delete(write);
    else reconcile(client, id);
  }
}
function current(client: MatrixClient, id: string, seen: SentDuty) {
  const ctx = context(client, id);
  if (!ctx) return;
  const now = decode(client, id, get(ctx.room, LEAD_REQUEST, key(seen.ship)));
  return now && JSON.stringify(now) === JSON.stringify(seen) ? ctx : undefined;
}
export function unitRoom(client: MatrixClient, id: string, seen: SentDuty) {
  if (current(client, id, seen)?.me !== seen.lead) return;
  return client.getRooms().find((room) => {
    if (
      room.isSpaceRoom() ||
      room.getMyMembership() !== "join" ||
      room.getCreator() !== seen.lead ||
      !hasCircuitCreation(room)
    )
      return false;
    const marker = get(room, "org.hailfreq.lead.room");
    return (
      marker?.getSender() === seen.lead &&
      marker.getContent().requestId === seen.id
    );
  });
}
// The create response and Matrix room sync are independent. Remounting the
// desk must not resend invitations for the same request in this client.
const opened = new WeakMap<MatrixClient, Set<string>>();
function openingUnit(client: MatrixClient, duty: SentDuty) {
  return opened.get(client)?.has(duty.id) ?? false;
}
export async function openUnit(
  client: MatrixClient,
  id: string,
  seen: SentDuty,
) {
  const ctx = current(client, id, seen);
  if (
    !ctx ||
    ctx.me !== seen.lead ||
    !ctx.room.currentState.maySendStateEvent(LEAD_REPLY, ctx.me) ||
    openingUnit(client, seen) ||
    unitRoom(client, id, seen)
  )
    throw Error("Request changed");
  const ids = opened.get(client) ?? new Set<string>();
  opened.set(client, ids);
  ids.add(seen.id);
  try {
    return await createCircuit(
      client,
      `${seen.ship} crew`,
      seen.members.filter((m) => m !== seen.lead),
      id,
      seen.id,
    );
  } catch (error) {
    ids.delete(seen.id);
    throw error;
  }
}
const validRoles = (values: unknown, seen: SentDuty): values is string[] =>
  Array.isArray(values) &&
  values.length === seen.members.length &&
  values.every((v) => v === "" || crewRoles.includes(v));
export async function reportUnit(
  client: MatrixClient,
  id: string,
  seen: SentDuty,
  roomId: string,
  roles: string[],
) {
  const ctx = current(client, id, seen),
    room = unitRoom(client, id, seen);
  if (
    !ctx ||
    ctx.me !== seen.lead ||
    !ctx.room.currentState.maySendStateEvent(LEAD_REPLY, ctx.me) ||
    !room ||
    room.roomId !== roomId ||
    !matchesCircuit(room, seen.members) ||
    !validRoles(roles, seen)
  )
    throw Error("Check private crew");
  return client.sendStateEvent(
    id,
    LEAD_REPLY,
    { requestId: seen.id, roomId, roles: [...roles] },
    seen.lead,
  );
}
export function unitReport(
  client: MatrixClient,
  id: string,
  seen: SentDuty,
): UnitReport | undefined {
  const ctx = current(client, id, seen);
  if (!ctx) return;
  const ev = get(ctx.room, LEAD_REPLY, seen.lead),
    body = ev?.getContent();
  if (
    !body ||
    ev?.getSender() !== seen.lead ||
    ev?.getStateKey() !== seen.lead ||
    body.requestId !== seen.id ||
    !validRoomId(body.roomId) ||
    [id, seen.org].includes(body.roomId) ||
    !validRoles(body.roles, seen)
  )
    return;
  return { roomId: body.roomId, roles: [...body.roles], requestId: seen.id };
}
export function proposal(
  client: MatrixClient,
  id: string,
  org: string,
  seats: SeatInput[],
  seen: SentDuty,
) {
  const now = planDuty(client, id, org, seats, seen.ship, seen.lead, seen.kind);
  if (!now || JSON.stringify({ ...now, id: seen.id }) !== JSON.stringify(seen))
    return;
  const report = unitReport(client, id, seen);
  if (
    !report ||
    seats.some((s) =>
      s.shipId === seen.ship ? !!s.circuitId : s.circuitId === report.roomId,
    )
  )
    return;
  if (possibleRemoteCrew(client, report.roomId)) return report;
}
export function adoptUnit(
  client: MatrixClient,
  id: string,
  org: string,
  seats: SeatInput[],
  seen: SentDuty,
  review: UnitReport,
) {
  const live = proposal(client, id, org, seats, seen);
  if (!live || JSON.stringify(live) !== JSON.stringify(review))
    throw Error("Crew proposal changed");
  return seats.map((s) =>
    s.shipId !== seen.ship
      ? s
      : {
          ...s,
          circuitId: live.roomId,
          role: live.roles[seen.members.indexOf(s.userId)] || s.role,
        },
  );
}
export async function cancelDuty(
  client: MatrixClient,
  id: string,
  seen: SentDuty,
) {
  const ctx = current(client, id, seen);
  if (
    !ctx ||
    ctx.me !== ctx.commander ||
    !ctx.room.currentState.maySendStateEvent(LEAD_REQUEST, ctx.me)
  )
    throw Error("Request changed");
  reconcile(client, id, ctx);
  return client.sendStateEvent(id, LEAD_REQUEST, {}, key(seen.ship));
}
