import { readOffer, type ShipOffer } from "./hangar";
import { playerName } from "./invitePeople";
import type { MatrixClient } from "matrix-js-sdk";
import type { Operation, RosterEntry } from "./operationTypes";
import { OperationState } from "./operationTypes";
import {
  ATTENDANCE_EVENT,
  OPERATION_EVENT,
  ROSTER_EVENT,
  SCHEDULE_EVENT,
} from "./operations";

import { startInstant } from "./operationTime";

export const choices = ["Going", "Maybe", "Can't go", "No reply"] as const;
export type Reply = (typeof choices)[number];
export const crewRoles = [
  "Ship lead",
  "Squad lead",
  "Pilot",
  "Gunner",
  "Engineer",
  "Medic",
  "Miner",
  "Salvage",
  "Cargo",
  "Scout",
] as const;
export type CrewRole = (typeof crewRoles)[number];
export function canVolunteer(reply: Reply) {
  return reply === "Going" || reply === "Maybe";
}
export interface Seat {
  preference?: CrewRole;
  offer?: ShipOffer;
  id: string;
  name: string;
  ship: string;
  role: string;
  rsvp: Reply;
  checked: boolean;
}
export interface RollCall {
  room: string;
  me: string;
  rows: Seat[];
  enabled: boolean;
  writable: boolean;
  pending?: boolean;
  replyId?: string;
  membership: string;
  schedule: string;
  roster: string;
}

// A successful PUT can precede the corresponding room state by several syncs.
// Keep the guard on the client, not the desk, so reopening cannot bypass it.
// null while sending, then the event ID to wait for.
type PendingReplies = Map<string, string | null>;
const pendingReplies = new WeakMap<MatrixClient, PendingReplies>();
const replyKey = (room: string, me: string) => JSON.stringify([room, me]);

type RollCallListener = { room: string; refresh: () => void };
const listeners = new WeakMap<MatrixClient, Set<RollCallListener>>();

export function subscribeRollCall(
  client: MatrixClient,
  room: string,
  refresh: () => void,
) {
  const active = listeners.get(client) ?? new Set<RollCallListener>();
  listeners.set(client, active);
  const listener = { room, refresh };
  active.add(listener);
  refresh(); // A send may have settled between render and subscription.
  return () => {
    active.delete(listener);
  };
}

// Only the operation's joined members and public seating labels. Never use this
// view to decide voice access, show private room IDs, or infer live presence.
export function readRollCall(
  client: MatrixClient,
  op: Operation,
): RollCall | undefined {
  const room = client.getRoom(op.id),
    me = client.getUserId();
  if (!room || !me || room.getMyMembership() !== "join") return;
  const get = (type: string, key = "") =>
    room.currentState.getStateEvents(type as any, key);
  const meta = get(OPERATION_EVENT),
    info = meta?.getContent();
  if (
    !info ||
    meta?.getSender() !== op.commanderId ||
    info.commanderId !== op.commanderId ||
    ![OperationState.PLANNING, OperationState.ACTIVE].includes(info.state)
  )
    return;
  const enabled =
    info.attendance === true &&
    get("m.room.power_levels")?.getContent().events?.[ATTENDANCE_EVENT] === 0;
  const timing = get(SCHEDULE_EVENT, op.commanderId);
  const rawStart = timing
    ? timing.getContent().scheduledStart
    : info.scheduledStart;
  const start = startInstant(rawStart, true)?.toISOString();
  // A radio update can render the desk ahead of the parent's calendar refresh.
  if (
    (timing &&
      (timing.getSender() !== op.commanderId ||
        (rawStart !== null && !start))) ||
    start !== op.scheduledStart ||
    info.state !== op.state
  )
    return;
  const schedule = timing ? (timing.getId() ?? "") : "initial";
  const assignments = get(ROSTER_EVENT);
  const roster =
    info.state === OperationState.ACTIVE &&
    assignments?.getSender() === op.commanderId
      ? (assignments.getId() ?? "")
      : "";
  const entries = assignments?.getContent().entries;
  const seats = new Map<string, RosterEntry>();
  if (
    roster &&
    Array.isArray(entries) &&
    new Set(entries.map((row) => row?.userId)).size === entries.length
  )
    for (const entry of entries) {
      if (
        entry &&
        typeof entry.userId === "string" &&
        typeof entry.shipId === "string" &&
        entry.shipId.trim() &&
        ["assigned", "joined"].includes(entry.status)
      )
        seats.set(entry.userId, entry);
    }
  const rows: Seat[] = [];
  let membership = "";
  for (const { userId: id, name } of room.getJoinedMembers()) {
    const member = get("m.room.member", id);
    const joined = member?.getId();
    if (!joined || member?.getContent().membership !== "join") continue;
    if (id === me) membership = joined;
    const seat = seats.get(id);
    const event = get(ATTENDANCE_EVENT, id);
    const stamp =
      enabled && event?.getSender() === id && event.getStateKey() === id
        ? event.getContent()
        : undefined;
    const current =
      stamp &&
      schedule &&
      stamp.membership === joined &&
      stamp.schedule === schedule;
    const rsvp: Reply =
      current && choices.includes(stamp.rsvp) ? stamp.rsvp : "No reply";
    const offer = rsvp === "Going" ? readOffer(stamp?.offer) : undefined;
    rows.push({
      ...(offer ? { offer } : {}),
      id,
      name: playerName(id, name),
      ...(stamp && canVolunteer(rsvp) && crewRoles.includes(stamp.preference)
        ? { preference: stamp.preference }
        : {}),
      ship: seat?.shipId ?? "",
      role: typeof seat?.role === "string" ? seat.role.slice(0, 80) : "",
      rsvp,
      checked: !!(
        seat &&
        roster &&
        rsvp === "Going" &&
        stamp?.roster === roster
      ),
    });
  }
  const reply = get(ATTENDANCE_EVENT, me);
  const replyId = reply?.getId();
  const writes = pendingReplies.get(client);
  const key = replyKey(op.id, me);
  const expected = writes?.get(key);
  // A different ID alone can be an older write arriving late. Sync can also
  // skip our event and deliver the state that directly replaced it.
  if (
    expected &&
    replyId &&
    (replyId === expected || reply?.getUnsigned?.().replaces_state === expected)
  )
    writes?.delete(key);
  return {
    room: op.id,
    me,
    rows,
    enabled,
    pending: writes?.has(key) ?? false,
    replyId,
    membership,
    schedule,
    roster,
    writable: !!(
      enabled &&
      schedule &&
      membership &&
      room.currentState.maySendStateEvent(ATTENDANCE_EVENT, me)
    ),
  };
}
export async function sendReply(
  client: MatrixClient,
  op: Operation,
  seen: RollCall,
  rsvp: Reply,
  checked: boolean,
  preference?: CrewRole | null,
  offer?: ShipOffer | null,
) {
  const live = readRollCall(client, op);
  const mine = live?.rows.find((row) => row.id === live.me);
  const proposed = readOffer(offer === undefined ? mine?.offer : offer);
  if (
    (offer != null &&
      (!proposed || rsvp !== "Going" || mine?.rsvp !== "Going")) ||
    !live?.writable ||
    live.pending ||
    !mine ||
    !choices.includes(rsvp) ||
    (preference != null &&
      (!canVolunteer(rsvp) || !crewRoles.includes(preference))) ||
    live.me !== seen.me ||
    live.room !== seen.room ||
    live.replyId !== seen.replyId ||
    live.membership !== seen.membership ||
    live.schedule !== seen.schedule ||
    live.roster !== seen.roster ||
    (checked &&
      (!mine.ship || mine.rsvp !== "Going" || rsvp !== "Going" || !live.roster))
  )
    throw Error("Roll call changed");
  // Omitted keeps the synced preference; null explicitly withdraws it.
  const shared = preference === undefined ? mine.preference : preference;
  const key = replyKey(live.room, live.me);
  const writes: PendingReplies = pendingReplies.get(client) ?? new Map();
  pendingReplies.set(client, writes);
  writes.set(key, null);
  let eventId: string | undefined;
  try {
    const result = await client.sendStateEvent(
      op.id,
      ATTENDANCE_EVENT as any,
      {
        membership: live.membership,
        schedule: live.schedule,
        rsvp,
        roster: checked ? live.roster : null,
        ...(canVolunteer(rsvp) && shared ? { preference: shared } : {}),
        ...(rsvp === "Going" && proposed ? { offer: proposed } : {}),
      },
      live.me,
    );
    eventId = result?.event_id;
  } finally {
    if (typeof eventId === "string" && eventId) writes.set(key, eventId);
    else writes.delete(key);
    // Sync may already have arrived, and the original desk may have closed.
    for (const listener of listeners.get(client) ?? [])
      if (listener.room === live.room) listener.refresh();
  }
}
