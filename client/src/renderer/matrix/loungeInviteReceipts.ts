import type { MatrixClient } from "matrix-js-sdk";
import type { InviteUpdate } from "./loungeInviteRetry";
import { leaveEvent } from "./loungeSetup";

// No storage or timers. A new SDK session starts empty. Bound the number of
// reviewed rooms, not just batches, and never evict an uncertain POST to fit.
const limit = 4096;
type Receipt = {
  owner: string;
  net: string;
  selected: boolean;
  state?: InviteUpdate["state"] | "refused";
  initialLeave?: string | null;
  existing: boolean;
  until?: number;
};
const sessions = new WeakMap<MatrixClient, Map<string, Receipt>>();
const listeners = new WeakMap<MatrixClient, Set<(owner: string) => void>>();

export function inviteReceipts(client: MatrixClient, identity: string, user: string, net: string) {
  const owner = JSON.stringify([identity, user]);
  const key = (room: string) => JSON.stringify([owner, room]);
  const get = (room: string) => sessions.get(client)?.get(key(room));
  function cooldown() {
    let until = 0;
    for (const entry of sessions.get(client)?.values() ?? []) {
      if (entry.owner === owner) until = Math.max(until, entry.until ?? 0);
    }
    return until > Date.now() ? until : undefined;
  }
  function review(rooms: string[]) {
    const entries = sessions.get(client) ?? new Map<string, Receipt>();
    if (entries.size + rooms.filter(room => !get(room)).length > limit) return false;
    sessions.set(client, entries);
    for (const entry of entries.values()) {
      if (entry.owner === owner && entry.net === net) entry.selected = false;
    }
    for (const room of rooms) {
      const member = client.getRoom(room)?.getMember(user);
      entries.set(key(room), {
        owner, net, selected: true, state: get(room)?.state,
        initialLeave: leaveEvent(member),
        existing: member?.membership === "join" || member?.membership === "invite",
      });
    }
    return true;
  }
  function record(update: InviteUpdate) {
    const entry = get(update.room);
    if (!entry) return;
    entry.state = update.state;
    if (update.until) entry.until = update.until;
  }
  // Notify the current dialog, not the one that started the POST. It may
  // already have closed or switched accounts while the reply was in flight.
  function subscribe(refresh: () => void) {
    const current = listeners.get(client) ?? new Set<(owner: string) => void>();
    const changed = (who: string) => { if (who === owner) refresh(); };
    current.add(changed);
    listeners.set(client, current);
    return () => { current.delete(changed); };
  }
  function refused(room: string, until?: number) {
    const entry = get(room);
    if (entry?.state !== "sending") return;
    entry.state = until === undefined ? "refused" : "limited";
    entry.until = until;
    for (const changed of listeners.get(client) ?? []) changed(owner);
  }
  return { get, cooldown, review, record, refused, subscribe };
}
