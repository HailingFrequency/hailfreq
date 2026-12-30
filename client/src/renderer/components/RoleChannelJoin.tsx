import { useLayoutEffect, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { joinListed } from "../matrix/channelAccess";
import { registration, RegistrationError } from "../matrix/registration";
import type { ChannelDirectory, DirectoryGroup } from "../matrix/layoutTypes";

export function useRoleJoin(client: MatrixClient, directory: ChannelDirectory | undefined,
  refresh: () => void, openText: ((channel: string) => void) | undefined, drawer: boolean) {
  const active = useRef<AbortController | null>(null);
  const autoOpen = useRef<typeof openText>(undefined);
  // Navigation cancels the optional redirect, not the requested membership.
  // Returning to the empty Lounge must not revive a stale redirect.
  useLayoutEffect(() => { autoOpen.current = undefined; }, [!!openText, drawer]);
  const [pending, setPending] = useState<string>();
  const [note, report] = useState("");
  useLayoutEffect(() => {
    setPending(undefined);
    report("");
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [client, directory?.actor, directory?.revision]);
  const joined = (id: string) => client.getRoom(id)?.getMyMembership() === "join";
  type Child = DirectoryGroup["channels"][number];
  async function join(group: DirectoryGroup, channel: Child | undefined, ids: string[]) {
    if (!directory || active.current || !ids.length) return;
    const ctl = new AbortController();
    active.current = ctl;
    autoOpen.current = openText;
    setPending(channel?.id ?? group.id);
    report("");
    try {
      await joinListed(client, directory, ids, id => registration(
        { url: client.getHomeserverUrl(), token: () => client.getAccessToken() },
        { action: "layoutRequest", revision: directory.revision, roomId: id }, ctl.signal,
      ), ctl.signal);
      if (ctl.signal.aborted) return;
      if (channel?.kind === "text") {
        if (autoOpen.current) autoOpen.current(channel.id);
        else report("Channel joined.");
      } else report(channel ? "Room joined. Use Talk or Listen when ready." : "Category joined.");
    } catch (error) {
      if (ctl.signal.aborted) return;
      report(error instanceof RegistrationError && error.status === 429
        ? "Server busy. Wait before trying again."
        : "Join not confirmed. Check invitations and your latest channel access.");
    } finally {
      if (active.current === ctl) {
        active.current = null;
        autoOpen.current = undefined;
        setPending(undefined);
        refresh();
      }
    }
  }
  function entry(group: DirectoryGroup, channel?: Child) {
    if (!directory) return null;
    const ids = [ ...(!joined(group.id) ? [group.id] : []),
      ...(channel && !joined(channel.id) ? [channel.id] : []) ];
    const both = ids.length === 2;
    const label = !channel ? `Join category ${group.name}` :
      both ? `Join both ${group.name} / ${channel.name}` :
      ids[0] === group.id ? `Join category ${group.name} for ${channel.name}` :
      `Join channel ${group.name} / ${channel.name}`;
    const id = channel?.id ?? group.id;
    const action = !ids.length ? "Syncing…" : pending === id ? "Joining…" : both ? "Join both" : "Join";
    return <button type="button" className="hf-link hf-available" key={id}
      title={both ? "Join this category and this room only" : label}
      aria-label={label} disabled={!!pending || !ids.length} onClick={() => void join(group, channel, ids)}>
      <span aria-hidden="true" className="hf-hash">{channel?.kind === "voice" ? "◖))" : channel ? "#" : "+"}</span>
      <bdi>{channel?.name ?? "Category"}</bdi>
      <span className="hf-join-label">{action}</span>
    </button>;
  }
  return { entry, pending, note };
}
