import type { MatrixClient, Room } from "matrix-js-sdk";
import type { RoleState } from "./communityRoles";
import type { Category, LayoutState } from "./layoutTypes";
import { CHANNEL_TYPE_EVENT, INDEPENDENT_VOICE } from "./channels";
import { setRule, setSync } from "./layoutEdit";
import { localAccount } from "./invitePeople";

export type ModerationContext = {
  client: MatrixClient;
  state: LayoutState;
  roles: RoleState;
  save: (categories: Category[]) => Promise<void>;
};
export type ModerationRequest = {
  action: "kick" | "ban" | "unban" | "invite" | "move" | "mute" | "deafen" | "unmute" | "undeafen" | "redact";
  eventId?: string;
  destination?: string;
  roomId: string;
  target: string;
};

export function managedRoom({ client, state, roles }: ModerationContext, id: string) {
  const actor = client.getUserId();
  if (!actor || actor !== state.actor || actor !== roles.actor ||
      state.revision !== roles.revision || !state.owner || !roles.owner || !roles.initialized || !id.startsWith("!")) return;
  const rows = state.categories.flatMap(category => category.channels
    .filter(channel => channel.id === id).map(channel => ({ category, channel })));
  if (rows.length !== 1) return;
  const { category, channel } = rows[0];
  const room = client.getRoom(id);
  if (!room || room.roomId !== id || room.isSpaceRoom() || room.getMyMembership() !== "join") return;
  const me = room.getMember(actor);
  const current = room.currentState;
  const power = current.getStateEvents("m.room.power_levels", "");
  const type = current.getStateEvents(CHANNEL_TYPE_EVENT, "")?.getContent().value;
  if (me?.membership !== "join" || !power || power.isRedacted() ||
      type !== (channel.kind === "text" ? "text" : INDEPENDENT_VOICE)) return;
  return { actor, category, channel, me, room, power };
}

type Managed = NonNullable<ReturnType<typeof managedRoom>>;
function canInvite({ category, channel, room, actor, me, power }: Managed, target: string, ids: string[]) {
  const member = room.getMember(target);
  const current = room.currentState;
  if ((member && member.membership !== "leave") || !room.canInvite(actor) ||
      !(me.powerLevel >= (power.getContent().invite ?? 0)) ||
      current.getStateEvents("m.room.join_rules", "")?.getContent().join_rule !== "invite" ||
      current.getStateEvents("m.room.encryption", "")?.getContent().algorithm !== "m.megolm.v1.aes-sha2") return false;
  const rules = channel.synced ? category.rules : channel.rules;
  const allows = (key: "view" | "connect") => {
    const assigned = ids.map(id => rules[id]?.[key]);
    return rules[target]?.[key] ?? (assigned.includes(true) ||
      (!assigned.includes(false) && rules["@everyone"]?.[key] !== false));
  };
  return allows("view") && (channel.kind !== "voice" || allows("connect"));
}

// Keep event bodies out of the selection, the confirmation and the result.
export function removableMessages({ channel, room, actor }: Managed) {
  if (channel.kind !== "text") return [];
  return room.getLiveTimeline().getEvents().flatMap(event => {
    const eventId = event.getId(), target = event.getSender();
    if (!target || !eventId?.startsWith("$") || event.getRoomId() !== channel.id ||
        event.getType() !== "m.room.message" || event.isState() || event.status || event.isRedacted() ||
        !room.currentState.maySendRedactionForEvent(event, actor)) return [];
    return [{ eventId, target, timestamp: event.getTs() }];
  }).reverse();
}

// The layout format cannot encode provenance. Only undo this client's confirmed
// edits on the exact revision chain; never turn somebody else's deny into a grant.
type Originals = Map<string, true | undefined>;
const history = new WeakMap<MatrixClient, { actor: string; revision: number; originals: Originals }>();
function originals({ client, state }: ModerationContext) {
  const record = history.get(client);
  return record?.actor === state.actor && record.revision === state.revision ? record.originals : undefined;
}

// HTTP can finish before sync. Keep a reservation across panel remounts until
// the target's pre-request membership event is no longer current.
const awaitingSync = new WeakMap<Room, Map<string, string | null>>();
function waiting(room: Room, target: string) {
  const previous = awaitingSync.get(room)?.get(target);
  return previous !== undefined && previous === (room.getMember(target)?.events.member?.getId() ?? null);
}

const issued = new WeakMap<object, MatrixClient>();
const pending = new WeakSet<MatrixClient>();
export function reviewModeration(ctx: ModerationContext, request: ModerationRequest) {
  const { client, state, roles } = ctx;
  const { action, roomId, target } = request;
  const source = managedRoom(ctx, roomId);
  if (!source || (history.get(client)?.revision ?? 0) > state.revision) return;
  const { actor, room, channel, me, power } = source;
  const people = roles.members.filter(person => person.account === target);
  if (action !== "redact" && (localAccount(client, target) !== target ||
      people.length !== 1 || people[0].owner)) return;
  const message = action === "redact" && request.eventId ? removableMessages(source)
    .find(event => event.eventId === request.eventId && event.target === target) : undefined;
  const member = room.getMember(target);
  const destination = action === "move" && request.destination ? managedRoom(ctx, request.destination) : undefined;
  if (action !== "redact" && (waiting(room, target) || (destination && waiting(destination.room, target)))) return;
  const right = action === "mute" || action === "unmute" ? "speak" :
    action === "deafen" || action === "undeafen" ? "listen" : undefined;
  const undo = action === "unmute" || action === "undeafen";
  const key = JSON.stringify([roomId, target, right]);
  const rules = channel.synced ? source.category.rules : channel.rules;
  const previous = right ? rules[target]?.[right] : undefined;
  if (action === "redact") {
    if (!message) return;
  } else if (right) {
    if (channel.kind !== "voice" || member?.membership !== "join" || !(me.powerLevel > member.powerLevel)) return;
    if (undo ? (channel.synced || previous !== false || !originals(ctx)?.has(key)) : previous === false) return;
  } else if (action === "invite") {
    if (!canInvite(source, target, people[0].roles)) return;
  } else if (action === "move") {
    if (channel.kind !== "voice" || member?.membership !== "join" || !destination ||
        destination.channel.kind !== "voice" || destination.channel.id === roomId ||
        !canInvite(destination, target, people[0].roles)) return;
  } else {
    if (member?.membership !== (action === "unban" ? "ban" : "join") ||
        !(me.powerLevel > member.powerLevel)) return;
    const can = (right: "kick" | "ban") => room.currentState.hasSufficientPowerLevelFor(right, me.powerLevel);
    if (action !== "ban" && !can("kick")) return;
    if (action !== "kick" && !can("ban")) return;
  }
  const review = Object.freeze({
    action, roomId, target, actor, name: channel.name, category: source.category.name,
    copyCategory: !!right && channel.synced, right, previous, key, undo,
    next: undo ? originals(ctx)?.get(key) : false,
    eventId: message?.eventId, timestamp: message?.timestamp,
    layout: state.revision, directory: roles.revision,
    power: power.getId(), membership: member?.events.member?.getId(),
    destination: destination?.channel.id, destinationName: destination?.channel.name,
    destinationPower: destination?.power.getId(),
    destinationMember: destination?.room.getMember(target)?.events.member?.getId(),
  });
  issued.set(review, client);
  return review;
}
export type ModerationReview = NonNullable<ReturnType<typeof reviewModeration>>;

export async function confirmModeration(ctx: ModerationContext, review: ModerationReview, copyCategory = false) {
  if (issued.get(review) !== ctx.client || pending.has(ctx.client)) throw Error("Review unavailable.");
  const current = reviewModeration(ctx, review);
  if (!current || JSON.stringify(review) !== JSON.stringify(current)) throw Error("Review expired.");
  if (current.copyCategory && !copyCategory) throw Error("Confirm copying the category rules.");
  issued.delete(review);
  pending.add(ctx.client);
  try {
    await apply(ctx, current);
  } finally {
    pending.delete(ctx.client);
  }
}

async function apply(ctx: ModerationContext, current: ModerationReview) {
  const { action, roomId, target, destination } = current;
  if (action === "redact") {
    await ctx.client.redactEvent(roomId, current.eventId!);
  } else if (action === "move" || action === "invite") {
    await changeMembership(ctx.client, current, "invite", destination ?? roomId);
  } else if (action === "kick" || action === "ban" || action === "unban") {
    await changeMembership(ctx.client, current, action, roomId);
  } else {
    const { category, channel } = managedRoom(ctx, roomId)!;
    const { right, previous, key, undo, next } = current;
    if (!right) throw Error("Unknown voice action.");
    const independent = setSync(category, channel, false);
    const changed = { ...independent, rules: setRule(independent.rules, target, right, next) };
    const updated = ctx.state.categories.map(c => c !== category ? c : {
      ...c, channels: c.channels.map(ch => ch === channel ? changed : ch),
    });
    const entries: Originals = new Map(originals(ctx));
    if (undo) entries.delete(key);
    else if (previous !== false) entries.set(key, previous);
    await ctx.save(updated);
    history.set(ctx.client, { actor: current.actor, revision: current.layout + 1, originals: entries });
  }
}

async function changeMembership(client: MatrixClient, review: ModerationReview,
  action: "kick" | "ban" | "unban" | "invite", roomId: string) {
  const room = client.getRoom(roomId)!;
  const before = review.destination ? review.destinationMember : review.membership;
  await client[action](roomId, review.target);
  const changes = awaitingSync.get(room) ?? new Map<string, string | null>();
  changes.set(review.target, before ?? null);
  awaitingSync.set(room, changes);
}
