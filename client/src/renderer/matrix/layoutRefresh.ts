import {
  RoomEvent,
  RoomStateEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from "matrix-js-sdk";
import { CHANNEL_TYPE_EVENT } from "./channels";
import { NET_PRIORITY_EVENT } from "./nets";
import { registration, RegistrationError, type RegistrationServer } from "./registration";
import type { LoungeLayout } from "./layoutTypes";

export type ChannelRefresh = "refreshing" | "delayed" | "ready" | "error";

const hierarchyEvents = new Set([
  "m.space.child",
  "m.space.parent",
  CHANNEL_TYPE_EVENT,
  NET_PRIORITY_EVENT,
]);

// A new observer or a membership event must not bypass a server throttle.
// Key the cooldown to the signed-in client, never share it across accounts.
const retryAfter = new WeakMap<MatrixClient, number>();
// A manual Refresh replaces the watcher, not the signed-in session. Do not
// accept a rollback or use a cheap probe before a fresh full snapshot.
const revisionFloor = new WeakMap<MatrixClient, number>();

// Membership changes the bridge's filtered snapshot without changing the
// layout revision. Keep the previous filter in place until its replacement.
export function watchLayout(
  client: MatrixClient,
  server: RegistrationServer,
  publish: (next: LoungeLayout) => void,
  invalidate: () => void = () => {},
  status: (state: ChannelRefresh) => void = () => {},
) {
  let timer: ReturnType<typeof setTimeout>;
  let request: AbortController;
  let supported = false;
  let sidebar = false;
  let known: number | undefined;
  let nextFullAt = 0;

  function changed() {
    if (!supported) return;
    // Invalidate immediately, even if the response wins the debounce race.
    request.abort();
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 150);
  }

  async function refresh(poll = false) {
    request = new AbortController();
    const { signal } = request;
    const pause = (retryAfter.get(client) ?? 0) - Date.now();
    if (pause > 0) {
      status("delayed");
      if (!supported) invalidate();
      timer = setTimeout(() => void refresh(), pause);
      return;
    }
    // Avoid announcing every background probe to screen readers.
    if (!poll || (sidebar && !nextFullAt)) status("refreshing");
    try {
      if (!supported) {
        const policy = await registration({ url: server.url }, { action: "info" }, signal);
        if (signal.aborted) return;
        supported = policy.layouts === true;
        sidebar = supported && policy.roleSidebar === true;
        if (!sidebar) invalidate();
        if (!supported) return status("ready");
      }
      if (!sidebar) {
        const next = await registration(server, { action: "layoutState" }, signal);
        if (signal.aborted) return;
        if (next.actor !== client.getSafeUserId()) throw Error("Stale channel list");
        publish({ ...next, listings: undefined, withheld: undefined, enrolled: undefined });
        return status("ready");
      }
      // Role edits don't emit Matrix membership events until an eviction.
      // Probe the policy revision cheaply; never treat a membership change
      // as a no-op just because the role revision hasn't changed.
      const quick = poll && known !== undefined && Date.now() < nextFullAt;
      const next = await registration(server, {
        action: "layoutSidebar", ...(quick ? {known} : {}),
      }, signal);
      if (signal.aborted) return;
      if (next.actor !== client.getSafeUserId() || next.revision < (revisionFloor.get(client) ?? 0))
        throw Error("Stale channel list");
      if ("unchanged" in next) {
        if (!quick || next.revision !== known) throw Error("Snapshot required");
        return;
      }
      const { available, order, ...layout } = next;
      known = next.revision;
      revisionFloor.set(client, known);
      // A member's filtered directory can settle after the revision changes.
      // Keep the cheap probe between full reads, even without a Matrix event.
      nextFullAt = Date.now() + (layout.owner ? 45000 : 16000);
      // A listed category may sync locally before its joined snapshot. Do
      // not let that interval turn it into an unrestricted legacy net.
      const joined = new Set(layout.categories.map(c => c.id));
      const pending = available.categories.filter(c => !joined.has(c.id)).map(c => c.id);
      publish({ ...layout, withheld: [...layout.withheld, ...pending], listings: { available, order } });
      status("ready");
    } catch (error) {
      if (!signal.aborted && error instanceof RegistrationError && error.status === 429) {
        // The bridge uses one-minute windows. Spread reconnects from shared networks.
        retryAfter.set(client, Date.now() + 60000 + Math.floor(Math.random() * 5000));
        status("delayed");
      } else if (!signal.aborted) {
        status(!supported && error instanceof RegistrationError && error.status === 404 ? "ready" : "error");
      }
      // A failed capability probe at cold start is not a legacy server.
      if (!signal.aborted && !supported && error instanceof RegistrationError &&
          (error.status === "network" || error.status === 429 ||
           (typeof error.status === "number" && error.status >= 500)))
        timer = setTimeout(() => void refresh(), 15000);
      // Home can retain offers from a previous watcher even before info succeeds.
      if (!signal.aborted && (!supported || sidebar)) {
        // Force a full read but keep the revision floor through recovery.
        nextFullAt = 0;
        invalidate();
      }
    } finally {
      const remaining = (retryAfter.get(client) ?? 0) - Date.now();
      if (!signal.aborted && remaining > 0) {
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), remaining);
      } else if (!signal.aborted && supported)
        timer = setTimeout(() => void refresh(true), sidebar ? 8000 : 45000);
    }
  }

  function membership(_room: Room, next: string, previous?: string) {
    if (next === "join" || next === "leave" || previous === "join") changed();
  }
  function hierarchy(event: MatrixEvent) {
    if (hierarchyEvents.has(event.getType())) changed();
  }
  client.on(RoomEvent.MyMembership, membership);
  client.on(RoomStateEvent.Events, hierarchy);
  void refresh();
  return () => {
    client.off(RoomEvent.MyMembership, membership);
    client.off(RoomStateEvent.Events, hierarchy);
    request.abort();
    clearTimeout(timer);
  };
}
