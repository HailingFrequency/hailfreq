import type { MatrixClient } from "matrix-js-sdk";
import type { LayoutState } from "./layoutTypes";
import { CHANNEL_TYPE_EVENT, INDEPENDENT_VOICE } from "./channels";
import { NET_PRIORITY_EVENT } from "./nets";
import { fetchSframeKey, generateSframeKey, KEY_AUTHORITY_PL, uploadSframeKey } from "../voice/sframeKeys";

// A managed voice row is a separate call. A legacy voice label points to
// its parent and is handled by Invite to net, never by this repair tool.
export function managedCalls(state: LayoutState) {
  const archived = new Set(state.channelAccess?.archived);
  return state.categories.flatMap(parent => archived.has(parent.id) ? [] :
    parent.channels.filter(c => c.kind === "voice" && !archived.has(c.id)).map(c => ({
      id: c.id, name: c.name, parent: parent.id, category: parent.name,
    })),
  );
}
type Call = ReturnType<typeof managedCalls>[number];

function eligible(client: MatrixClient, actor: string, call: Call, fresh: boolean) {
  const parent = client.getRoom(call.parent), room = client.getRoom(call.id);
  if (client.getUserId() !== actor || !parent || !room || room.name !== call.name ||
      parent.name !== call.category || parent.getMyMembership() !== "join" ||
      !parent.currentState.getStateEvents(NET_PRIORITY_EVENT, "") ||
      room.getMyMembership() !== "join" ||
      !((room.getMember(actor)?.powerLevel ?? 0) >= KEY_AUTHORITY_PL)) return false;
  const via = parent.currentState.getStateEvents("m.space.child", call.id)?.getContent().via;
  const state = room.currentState;
  if (!Array.isArray(via) || !via.length || state.getStateEvents("m.room.tombstone", "") ||
      state.getStateEvents(CHANNEL_TYPE_EVENT, "")?.getContent().value !== INDEPENDENT_VOICE ||
      state.getStateEvents("m.room.join_rules", "")?.getContent().join_rule !== "invite" ||
      state.getStateEvents("m.room.history_visibility", "")?.getContent().history_visibility !== "joined" ||
      state.getStateEvents("m.room.encryption", "")?.getContent().algorithm !== "m.megolm.v1.aes-sha2") return false;
  if (!fresh) return true;
  const joined = room.getJoinedMembers();
  return room.getJoinedMemberCount() === 1 && joined.length === 1 && joined[0].userId === actor &&
    room.getInvitedMemberCount() === 0 && room.getMembersWithMembership("invite").length === 0;
}

export type CallStatus = "Ready" | "Needs setup" | "Check access or sync";
export async function inspectCall(client: MatrixClient, actor: string, call: Call, fresh = false): Promise<CallStatus> {
  try {
    if (eligible(client, actor, call, false) && await client.getCrypto()?.isEncryptionEnabledInRoom(call.id)) {
      const events = client.getRoom(call.id)!.getLiveTimeline().getEvents();
      if (events.some(e => e.isBeingDecrypted?.() || e.status)) return "Check access or sync";
      const key = await fetchSframeKey(client, call.id);
      if (fresh && events.some(e => e.isDecryptionFailure?.())) return "Check access or sync";
      if (!key) return "Needs setup";
      return key.length === 32 ? "Ready" : "Check access or sync";
    }
  } catch { /* Do not mistake a lookup error for an empty room. */ }
  return "Check access or sync";
}

type SetupOptions = {
  fresh: boolean;
  refresh: () => Promise<LayoutState>;
  allowed: () => boolean;
  progress?: (note: string) => void;
  unsent?: (id: string) => void;
};

// Separate post-save step: never replay a room creation or an ambiguous send.
// Wait for initial room sync only on new rooms, with a shared batch deadline.
export async function setupManagedVoice(client: MatrixClient, state: LayoutState,
  ids: Iterable<string>, options: SetupOptions) {
  const calls = managedCalls(state);
  const selected = [...new Set(ids)];
  const result = { prepared: 0, ready: 0, pending: selected.length };
  const deadline = Date.now() + 8000;
  const allowed = () => state.owner && client.getUserId() === state.actor && options.allowed();
  for (const [index, id] of selected.entries()) {
    if (!allowed()) break;
    const call = calls.find(c => c.id === id);
    if (!call) continue;
    options.progress?.(`Checking encrypted voice ${index + 1} of ${selected.length} · ${call.name}`);
    let retryable = options.fresh;
    try {
      // Room sync, the parent's m.space.child link, membership and decryption
      // can arrive independently. Poll only local reads, never create/send.
      while (options.fresh && allowed() && Date.now() < deadline) {
        if (eligible(client, state.actor, call, true) &&
            await inspectCall(client, state.actor, call, true) !== "Check access or sync") break;
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      if (!allowed() || !eligible(client, state.actor, call, options.fresh)) continue;
      const live = await options.refresh();
      if (!live.owner || live.actor !== state.actor || live.revision !== state.revision) {
        retryable = false;
        break;
      }
      if (!managedCalls(live).some(c => c.id === id && c.parent === call.parent &&
        c.category === call.category && c.name === call.name)) {
        retryable = false;
        continue;
      }
      const status = await inspectCall(client, state.actor, call, options.fresh);
      if (!allowed() || !eligible(client, state.actor, call, options.fresh)) continue;
      if (status === "Check access or sync") continue;
      // Only a pre-send sync failure can be resumed from the creation screen.
      retryable = false;
      if (status === "Ready") result.ready++;
      else {
        await uploadSframeKey(client, id, generateSframeKey());
        // A successful write may precede the SDK's decrypted local echo.
        // Never repeat the write while waiting for the joining client to see it.
        if (options.fresh) {
          let confirmed = false;
          while (allowed() && eligible(client, state.actor, call, true)) {
            if (await inspectCall(client, state.actor, call, true) === "Ready") {
              confirmed = true;
              break;
            }
            if (Date.now() >= deadline) break;
            await new Promise(resolve => setTimeout(resolve, 120));
          }
          if (!confirmed || !allowed()) continue;
        }
        result.prepared++;
      }
      result.pending--;
    } catch { /* Keep a saved layout usable; unresolved calls remain explicit. */ }
    finally {
      if (retryable && allowed()) options.unsent?.(id);
    }
  }
  return result;
}
