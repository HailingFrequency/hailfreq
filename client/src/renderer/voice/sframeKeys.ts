import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";

export const SFRAME_KEY_EVENT = "org.hailfreq.net.sframe-key";

/**
 * Minimum power level a member must hold for their SFrame key events to be
 * trusted. This MUST match the rotation gate in keyRotationCoordinator — only
 * PL≥50 members generate keys, so only their key events are authoritative.
 *
 * SECURITY (C1): without this check, any room member (PL 0) could publish an
 * `org.hailfreq.net.sframe-key` event and have every other client adopt their
 * attacker-chosen key, breaking the voice E2EE guarantee. The receive path must
 * enforce the same authorization as the send path.
 */
export const KEY_AUTHORITY_PL = 50;

/**
 * True if the event's sender currently holds enough power level in the room to
 * be a trusted source of SFrame keys. Unknown sender / unknown member → false.
 */
export function senderHasKeyAuthority(room: Room | null, ev: MatrixEvent): boolean {
  const sender = ev.getSender();
  if (!room || !sender) return false;
  const pl = room.getMember(sender)?.powerLevel ?? 0;
  return pl >= KEY_AUTHORITY_PL;
}

/**
 * Generate a fresh 32-byte SFrame key.
 */
export function generateSframeKey(): Uint8Array {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Store an SFrame key as a state event in the Matrix room. The room is already
 * E2EE-encrypted (m.room.encryption = megolm), so the state event content is
 * automatically encrypted by Synapse via Megolm.
 *
 * WARNING: Matrix state events on encrypted rooms are NOT automatically
 * encrypted — only timeline events are. We work around this by sending a
 * regular timeline message with a designated content type instead. The
 * implementer should verify this against the Matrix spec at impl time:
 * https://spec.matrix.org/v1.11/client-server-api/#end-to-end-encryption
 */
export async function uploadSframeKey(
  client: MatrixClient,
  matrixRoomId: string,
  keyBytes: Uint8Array,
): Promise<void> {
  const keyBase64 = base64Encode(keyBytes);
  // Send as a timeline event (encrypted by Megolm) rather than state event
  // (which is NOT encrypted on Matrix even in E2EE rooms).
  await client.sendEvent(matrixRoomId, SFRAME_KEY_EVENT as any, {
    key: keyBase64,
    algorithm: "SFrame-AES-256",
    issued_at: Date.now(),
  });
}

/**
 * Retrieve the most recent SFrame key from a Matrix room.
 * Scans the timeline backwards for the latest org.hailfreq.net.sframe-key event.
 * Returns null if not found (e.g., net wasn't created with key embedding).
 */
export async function fetchSframeKey(
  client: MatrixClient,
  matrixRoomId: string,
  checkJoin?: () => void,
): Promise<Uint8Array | null> {
  const room = client.getRoom(matrixRoomId);
  if (!room) return null;

  // Walk the timeline from newest to oldest, looking for the key event
  const events = room.getLiveTimeline().getEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    // On cold sync the SDK can defer timeline decryption. The inner type
    // isn't visible until Matrix has processed the encrypted wrapper.
    if ((ev.getType() === "m.room.encrypted" || ev.getType() === SFRAME_KEY_EVENT) &&
        senderHasKeyAuthority(room, ev) && (ev.isBeingDecrypted() || ev.shouldAttemptDecryption?.())) {
      await client.decryptEventIfNeeded(ev);
      checkJoin?.();
      if (ev.isBeingDecrypted() || ev.shouldAttemptDecryption?.())
        throw Error("Voice history is still syncing.");
    }
    // For a live join, an unreadable newer event from a key authority may
    // supersede an older key. Do not connect with stale or clear setup data.
    if (checkJoin && (ev.isDecryptionFailure() || ev.getType() === "m.room.encrypted") &&
        senderHasKeyAuthority(room, ev)) throw Error("Cannot read encrypted voice history.");
    if (ev.getType() !== SFRAME_KEY_EVENT) continue;
    // Skip events that failed Megolm decryption (stub/empty content) and any
    // key from a sender without rotation authority (see C1).
    if (ev.isDecryptionFailure()) continue;
    if (!senderHasKeyAuthority(room, ev)) continue;
    if (checkJoin) {
      const key = verifiedKey(ev, matrixRoomId);
      if (!key) throw Error("Cannot verify encrypted voice setup.");
      return key;
    }
    if (ev.isEncrypted?.() === false || ev.status) throw Error("Cannot verify encrypted voice setup.");
    const content = ev.getOriginalContent?.() ?? ev.getContent();
    if (typeof content.key !== "string") continue;
    return base64Decode(content.key);
  }
  return null;
}

// Only use the original encrypted payload: getContent() can reflect a clear
// replacement event even when the original wrapper is encrypted.
function verifiedKey(ev: MatrixEvent, roomId: string): Uint8Array | null {
  if (!ev.isEncrypted() || ev.status || ev.isState?.() || ev.isDecryptionFailure() ||
      ev.isBeingDecrypted() || ev.shouldAttemptDecryption?.() ||
      (ev.getRoomId && ev.getRoomId() !== roomId)) return null;
  const content = ev.getOriginalContent?.() ?? ev.getContent();
  if (typeof content.key !== "string" || content.algorithm !== "SFrame-AES-256") return null;
  try {
    const bytes = base64Decode(content.key);
    return bytes.length === 32 ? bytes : null;
  } catch { return null; }
}

/**
 * Return trusted SFrame keys, ordered oldest → newest. When processing a
 * live rotation, resolve newer candidates before assigning timeline order.
 * Each entry is { keyIndex, keyBytes, eventId, ts }. keyIndex is `position % 16`.
 */
export async function listSframeKeys(
  client: MatrixClient,
  matrixRoomId: string,
  current?: () => boolean,
): Promise<Array<{ keyIndex: number; keyBytes: Uint8Array; eventId: string; ts: number }>> {
  const room = client.getRoom(matrixRoomId);
  if (!room) return [];
  const out: Array<{ keyIndex: number; keyBytes: Uint8Array; eventId: string; ts: number }> = [];
  const events = room.getLiveTimeline().getEvents();
  if (current) {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (!ev.isEncrypted() || ev.status || !senderHasKeyAuthority(room, ev)) continue;
      if (ev.getType() === "m.room.encrypted" || ev.isBeingDecrypted()) {
        await client.decryptEventIfNeeded(ev);
        if (!current()) return [];
      }
      if (ev.getType() === SFRAME_KEY_EVENT && verifiedKey(ev, matrixRoomId)) break;
    }
  }
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.getType() !== SFRAME_KEY_EVENT || !senderHasKeyAuthority(room, ev)) continue;
    const keyBytes = verifiedKey(ev, matrixRoomId);
    if (!keyBytes) continue;
    out.push({
      keyIndex: out.length % 16,
      keyBytes,
      eventId: ev.getId() ?? "",
      ts: ev.getTs(),
    });
  }
  return out;
}

/**
 * Upload a fresh key as a rotation. Returns the new key bytes and its assigned
 * 4-bit index (to pass to LiveKit's ExternalE2EEKeyProvider.setKey).
 *
 * Race safety: multiple eligible members may call this simultaneously after a
 * kick. Each upload succeeds independently; all members will observe all new
 * key events and apply the latest one. LiveKit handles overlapping key indices
 * by keeping the most-recently-applied value for each slot.
 */
export async function rotateSframeKey(
  client: MatrixClient,
  matrixRoomId: string,
  allowed?: () => boolean,
): Promise<{ keyBytes: Uint8Array; keyIndex: number }> {
  const existing = await listSframeKeys(client, matrixRoomId);
  if (allowed && !allowed()) throw Error("Voice rotation cancelled.");
  const keyBytes = generateSframeKey();
  await uploadSframeKey(client, matrixRoomId, keyBytes);
  // The new key occupies position `existing.length`, so index is existing.length % 16.
  return { keyBytes, keyIndex: existing.length % 16 };
}

function base64Encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function base64Decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
