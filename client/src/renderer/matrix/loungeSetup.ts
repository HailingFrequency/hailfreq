import { inviteDelay, waitForInvite, type InviteOptions } from "./loungeInviteRetry";
import { localAccount } from "./invitePeople";
import type { HierarchyNode } from "./hierarchyTypes";
import { CHANNEL_TYPE_EVENT, INDEPENDENT_VOICE, getChannelType } from "./channels";
import { NET_PRIORITY_EVENT } from "./nets";
import {
  RoomStateEvent, type MatrixClient, type MatrixEvent, type RoomMember, type RoomState,
} from "matrix-js-sdk";
import { generateSframeKey, uploadSframeKey } from "../voice/sframeKeys";

export function canAddChannel(client: MatrixClient, id: string) {
  const room = client.getRoom(id);
  return (
    room?.getMyMembership() === "join" &&
    room.currentState.maySendStateEvent("m.space.child", client.getSafeUserId())
  );
}

// The createRoom response can precede both room sync and crypto initialization.
export async function prepareVoice(
  client: MatrixClient,
  id: string,
  timeout = 10000,
  allowed: () => boolean = () => true,
  confirmPolicy?: () => Promise<boolean>,
) {
  const until = Date.now() + timeout;
  do {
    const room = client.getRoom(id);
    if (
      room?.getMyMembership() === "join" &&
      room.currentState.getStateEvents("m.room.encryption", "")?.getContent()
        .algorithm === "m.megolm.v1.aes-sha2" &&
      (await client.getCrypto()?.isEncryptionEnabledInRoom(id))
    ) {
      // Listen and Connect may be revoked without changing Matrix membership.
      // Read policy after device readiness, then check the local session and
      // recipient set synchronously at the point of handing off to the SDK.
      if (!allowed() || (confirmPolicy && (!await confirmPolicy() || !allowed())))
        throw Error("Voice setup cancelled.");
      await uploadSframeKey(client, id, generateSframeKey());
      return;
    }
    if (Date.now() >= until) break;
    await new Promise((resolve) => setTimeout(resolve, 120));
  } while (Date.now() < until);
  throw new Error("Room encryption is still syncing.");
}
// Only direct, joined, private channels from the displayed net can be shared.
function target(client: MatrixClient, net: HierarchyNode, id: string) {
  const parent = client.getRoom(net.id),
    room = client.getRoom(id);
  if (
    !parent ||
    parent.name !== net.name ||
    !room ||
    !canAddChannel(client, net.id) ||
    !parent.currentState.getStateEvents(NET_PRIORITY_EVENT, "") ||
    room.getMyMembership() !== "join" ||
    !room.canInvite(client.getSafeUserId()) ||
    room.currentState.getStateEvents("m.room.join_rules", "")?.getContent()
      .join_rule !== "invite" ||
    room.currentState.getStateEvents("m.room.encryption", "")?.getContent()
      .algorithm !== "m.megolm.v1.aes-sha2"
  )
    throw Error("Check room access");
  if (id !== net.id) {
    const via = parent.currentState
      .getStateEvents("m.space.child", id)
      ?.getContent().via;
    const child = net.children.find((c) => c.id === id);
    const independent = room.currentState.getStateEvents(CHANNEL_TYPE_EVENT, "")
      ?.getContent().value === INDEPENDENT_VOICE;
    if (
      !Array.isArray(via) ||
      !via.length ||
      !child ||
      child.netId !== net.id ||
      room.name !== child.name ||
      getChannelType(room) !== child.type ||
      child.voiceRoomId !== (independent ? id : undefined)
    )
      throw Error("Channel changed");
  }
  return room;
}
export function inviteIdentity(client: MatrixClient) {
  return JSON.stringify([
    client.getUserId(),
    client.getDomain(),
    client.getHomeserverUrl?.(),
    client.getDeviceId?.(),
    client.isLoggedIn?.(),
  ]);
}

// Keep an ID-less leave distinct from no previous membership.
export function leaveEvent(member: RoomMember | null | undefined) {
  return member?.membership === "leave" ? member.events?.member?.getId() ?? null : undefined;
}

// Only a definite refusal permits another reviewed POST. A timeout, a server
// error or a contradictory Matrix code leaves the original write uncertain.
const refusalCodes = new Map([
  ["M_FORBIDDEN", 403], ["M_NOT_FOUND", 404], ["M_UNKNOWN_TOKEN", 401],
  ["M_MISSING_TOKEN", 401], ["M_BAD_JSON", 400], ["M_INVALID_PARAM", 400],
]);
function inviteRefused(error: unknown) {
  const { httpStatus, errcode } = (error ?? {}) as { httpStatus?: number; errcode?: string };
  if (errcode === undefined || errcode === "M_UNKNOWN")
    return [400, 401, 403, 404].includes(httpStatus ?? 0);
  const status = refusalCodes.get(errcode);
  return status !== undefined && (httpStatus === undefined || httpStatus === status);
}

export async function inviteToLounge(
  client: MatrixClient,
  net: HierarchyNode,
  recipient: string,
  channels: string[],
  { signal, progress, confirmed, refused, cooldownUntil }: InviteOptions & {
    refused?: (room: string, until?: number) => void;
  } = {},
) {
  const identity = inviteIdentity(client);
  const ids = [...new Set([net.id, ...channels])];
  // Don't turn a previously pending invitation or a join into a fresh
  // invitation if it was withdrawn while the batch was paused.
  const existing = new Set<string>();
  // An invite and its withdrawal can both sync between two checks. Only
  // tolerate the exact leave that was already present at manual submission.
  const initialLeaves = new Map<string, string | null>();
  function review(initial = false) {
    signal?.throwIfAborted();
    if (
      identity !== inviteIdentity(client) ||
      client.isLoggedIn?.() === false ||
      client.getSafeUserId() !== client.getUserId() ||
      localAccount(client, recipient) !== recipient
    ) throw Error("Check account");
    for (const id of ids) {
      const member = target(client, net, id).getMember(recipient);
      const membership = member?.membership;
      const leave = leaveEvent(member);
      if (initial && leave !== undefined) initialLeaves.set(id, leave);
      if (membership === "invite" || membership === "join") existing.add(id);
      else if (
        membership === "ban" || existing.has(id) ||
        (leave !== undefined && leave !== initialLeaves.get(id))
      ) {
        progress?.({ room: id, state: "withdrawn" });
        throw Error("Check membership");
      }
    }
  }
  // End a long cooldown promptly, without waiting for the next checkpoint
  // or treating an observed membership change as a user cancellation.
  async function cooldown(delay: number) {
    const stop = new AbortController();
    const wait = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    function changed(_event: MatrixEvent, _state: RoomState, member: RoomMember) {
      if (wait.aborted || member.userId !== recipient || !ids.includes(member.roomId)) return;
      try {
        review();
      } catch (error) {
        stop.abort(error);
      }
    }
    client.on(RoomStateEvent.Members, changed);
    try {
      await waitForInvite(delay, wait);
    } finally {
      client.off(RoomStateEvent.Members, changed);
    }
  }
  review(true);
  // Limit the entire batch rather than resetting the budget per room.
  const maxRetries = 6;
  let remainingWaitMs = 15 * 60 * 1000;
  let retries = 0;
  for (const room of ids) {
    for (;;) {
      if (existing.has(room) || confirmed?.has(room)) break;
      // A stopped POST can extend the recipient's cooldown while this batch
      // sends or waits. Check before recording any new attempt, even a retry.
      if (cooldownUntil?.()) return "deferred" as const;
      progress?.({ room, state: "sending" });
      try {
        await client.invite(room, recipient);
      } catch (error) {
        const delay = inviteDelay(error, retries);
        // Stop cancels queue progress, not the SDK request. Reconcile a
        // definitive refusal with the session even if its dialog has gone.
        if (delay === undefined) {
          if (inviteRefused(error)) refused?.(room);
          else if (!signal?.aborted) progress?.({ room, state: "unconfirmed" });
          signal?.throwIfAborted();
          throw error;
        }
        const until = Date.now() + delay;
        if (signal?.aborted) {
          refused?.(room, until);
          signal.throwIfAborted();
        }
        if (++retries > maxRetries || delay > remainingWaitMs) {
          progress?.({ room, state: "limited", until });
          throw error;
        }
        remainingWaitMs -= delay;
        progress?.({ room, state: "waiting", until });
        review();
        await cooldown(delay);
        review();
        continue;
      }
      signal?.throwIfAborted();
      progress?.({ room, state: "sent", initialLeave: initialLeaves.get(room) });
      review();
      break;
    }
  }
}
export function voiceAccessTargets(
  client: MatrixClient,
  net: HierarchyNode,
  recipient: string,
  channels: string[],
) {
  if (localAccount(client, recipient) !== recipient)
    throw Error("Check recipient");
  const voices = [net.id];
  for (const id of [net.id, ...channels]) {
    const room = target(client, net, id);
    if (room.getMember(recipient)?.membership !== "join")
      throw Error("Membership not confirmed");
    if (net.children.some((c) => c.id === id && c.voiceRoomId === id))
      voices.push(id);
  }
  for (const id of voices)
    if (
      (client.getRoom(id)?.getMember(client.getSafeUserId())?.powerLevel ?? 0) <
      50
    )
      throw Error("Only a voice manager can refresh keys");
  return voices;
}
