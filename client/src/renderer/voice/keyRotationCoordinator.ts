import type { MatrixClient, MatrixEvent } from "matrix-js-sdk";
import { rotateSframeKey, listSframeKeys, senderHasKeyAuthority, SFRAME_KEY_EVENT, KEY_AUTHORITY_PL } from "./sframeKeys";

export interface RotationHandle {
  unsubscribe(): void;
}

export interface CoordinatorEvents {
  /** Stable for one join only, including its final key catch-up. */
  guard?: (roomId: string) => (() => void) | undefined;
  /**
   * Called whenever a new SFrame key is observed — either because this member
   * just rotated it, or because a remote rotation event arrived on the timeline.
   */
  onNewKey: (matrixRoomId: string, keyBytes: Uint8Array, keyIndex: number) => void | Promise<void>;
}

/**
 * Listen for kicks/bans on every monitored voice-net Matrix room and trigger
 * forward-secrecy key rotation. Also propagates remote rotation events so all
 * members apply the same new key.
 *
 * Rotation design:
 *   - Trigger: RoomMember.membership where prev=join, new=leave|ban, sender≠target
 *   - Every member with PL≥50 independently generates + uploads a new key.
 *     Multiple concurrent uploads are benign: each occupies a distinct timeline
 *     position; all members pick up the latest key they observe.
 *   - Apply local and remote rotations in confirmed timeline order, not in
 *     the order that uploads or decryption promises resolve.
 */
export function startKeyRotationCoordinator(
  client: MatrixClient,
  netMatrixRoomIds: () => Set<string>,
  events: CoordinatorEvents,
): RotationHandle {
  let active = true;
  const monitor = (roomId: string, guard?: () => void) => {
    if (!active || !netMatrixRoomIds().has(roomId) || events.guard?.(roomId) !== guard) return false;
    guard?.();
    return true;
  };
  /**
   * Membership-change handler: detect forced removal (kick or ban) and rotate.
   * `event` is a MatrixEvent of type m.room.member; `_member` is unused but
   * required by the SDK's RoomMember.membership signature.
   */
  const membershipHandler = async (event: MatrixEvent): Promise<void> => {
    if (event.getType() !== "m.room.member") return;

    const roomId = event.getRoomId();
    if (!roomId || !netMatrixRoomIds().has(roomId)) return;

    const prevMembership = event.getPrevContent()?.membership as string | undefined;
    const nextMembership = (event.getContent()?.membership) as string | undefined;
    const sender = event.getSender();
    const target = event.getStateKey();

    // Only act on kicks (forced leave) or bans initiated by someone else.
    const isForcedRemoval =
      prevMembership === "join" &&
      (nextMembership === "leave" || nextMembership === "ban") &&
      sender != null &&
      target != null &&
      sender !== target;

    if (!isForcedRemoval) return;

    const guard = events.guard?.(roomId);
    const allowed = () => monitor(roomId, guard) &&
      (client.getRoom(roomId)?.getMember(client.getSafeUserId())?.powerLevel ?? 0) >= KEY_AUTHORITY_PL;
    try {
      if (!allowed() || !await client.getCrypto()?.isEncryptionEnabledInRoom(roomId)) return;
      // Matrix confirms a local upload via Room.localEchoUpdated. A delayed
      // send response must not roll back another moderator's later rotation.
      await rotateSframeKey(client, roomId, allowed);
    } catch {
      console.error("[keyRotationCoordinator] Key rotation failed");
    }
  };

  // One queue per join. A slow LiveKit import must not overwrite a newer key.
  // Remember only the event ID, not the plaintext, across duplicate SDK notices.
  const imports = new WeakMap<object, { tail: Promise<void>; applied?: string }>();
  const timelineHandler = async (event: MatrixEvent): Promise<void> => {
    const roomId = event.getRoomId();
    if (!roomId || !active || !netMatrixRoomIds().has(roomId) || event.status || !event.isEncrypted()) return;
    const guard = events.guard?.(roomId);
    const current = () => monitor(roomId, guard) && senderHasKeyAuthority(client.getRoom(roomId), event);
    try {
      if (!current()) return;
      // Room.timeline can fire before Matrix has even started Megolm decryption.
      if (event.getType() === "m.room.encrypted" || event.isBeingDecrypted()) await client.decryptEventIfNeeded(event);
      if (!current() || event.getType() !== SFRAME_KEY_EVENT || event.isDecryptionFailure()) return;
      const scope = guard ?? client.getRoom(roomId);
      if (!scope) return;
      const queue = imports.get(scope) ?? { tail: Promise.resolve() };
      imports.set(scope, queue);
      queue.tail = queue.tail.then(async () => {
        if (!current()) return;
        const keys = await listSframeKeys(client, roomId, current);
        const latest = keys.at(-1);
        if (!latest || !current() || latest.eventId === queue.applied) return;
        // A malformed event or a decryption from outside the live timeline
        // must not reinstall an older key from that timeline.
        if (!keys.some(key => key.eventId === event.getId())) return;
        await events.onNewKey(roomId, latest.keyBytes, latest.keyIndex);
        queue.applied = latest.eventId;
      }).catch(() => { /* An SDK failure must not block later rotations. */ });
      await queue.tail;
    } catch { /* Keep the last verified key. Never log SDK errors or event content. */ }
  };

  client.on("RoomMember.membership" as any, membershipHandler);
  client.on("Room.timeline" as any, timelineHandler);
  client.on("Event.decrypted" as any, timelineHandler);
  client.on("Room.localEchoUpdated" as any, timelineHandler);

  return {
    unsubscribe() {
      active = false;
      client.off("RoomMember.membership" as any, membershipHandler);
      client.off("Room.timeline" as any, timelineHandler);
      client.off("Event.decrypted" as any, timelineHandler);
      client.off("Room.localEchoUpdated" as any, timelineHandler);
    },
  };
}
