import type { RoleState } from "../matrix/communityRoles";
import type { LayoutState } from "../matrix/layoutTypes";
import { previewServer } from "../matrix/layoutEdit";

export function impact(layout: LayoutState, state: RoleState, account: string, selected: string[]) {
  const member = state.members.find((m) => m.account === account);
  if (!member || member.owner || !selected.every((id) => state.roles.some((r) => r.id === id)))
    return null;
  const before = previewServer(layout, state, account);
  const after = previewServer(
    layout,
    { ...state, members: [{ ...member, roles: selected }] },
    account,
  );
  if (!before || !after) return null;
  const paths = new Map<string, string>();
  for (const group of layout.categories) {
    paths.set(group.id, group.name);
    for (const child of group.channels) paths.set(child.id, `${group.name} / ${child.name}`);
  }
  const previous = new Map(before.map((room) => [room.id, room]));
  const rows = after.map((room) => {
    const saved = previous.get(room.id)!;
    const status = room.archived ? "Archived"
      : room.hiddenBy ? `Hidden by category: ${room.hiddenBy}`
      : !room.rights.view ? `View denied · ${room.reasons.view} · ${room.source}`
      : room.discovery === "Invite-only" ? "Invite-only · View allowed, not listed"
      : room.discovery;
    return {
      id: room.id,
      path: paths.get(room.id)!,
      status,
      visible: room.visible,
      changed: room.visible !== saved.visible,
      // A room can stay hidden even when its own View decision changes.
      latent: !room.visible && !saved.visible && room.rights.view !== saved.rights.view,
      view: room.rights.view,
      archived: room.archived,
    };
  });
  return {
    gain: rows.filter((r) => r.changed && r.visible),
    loss: rows.filter((r) => r.changed && !r.visible),
    hidden: rows.filter((r) => r.latent),
    unchanged: rows.filter((r) => !r.changed && !r.latent),
    discoverable: layout.channelAccess &&
      after.filter((r) => r.kind !== "category" && r.discovery === "Discoverable").length,
  };
}

const sections = [
  ["loss", "Lose access"],
  ["gain", "Gain access"],
  ["hidden", "View changes in rooms that stay hidden"],
  ["unchanged", "Check channel access · unchanged rooms"],
] as const;

export function MembershipImpact({ delta }: { delta: ReturnType<typeof impact> | undefined }) {
  if (delta === undefined)
    return <p role="status">Checking channel access…</p>;
  if (!delta)
    return (
      <p role="status">
        Channel preview unavailable. Cancel and refresh before reviewing this change.
      </p>
    );
  return (
    <div className="rk-stack" aria-label="Channel access preview">
      <h4>
        Channel access · +{delta.gain.length} / −{delta.loss.length}
      </h4>
      <p>
        {delta.discoverable === undefined
          ? "Listing unavailable."
          : `Discoverable channels: ${delta.discoverable}. Review listings in Channels.`}{" "}
        Check View on both category and channel in Permissions.
      </p>
      {delta.gain.length + delta.loss.length === 0 ? (
        <p>
          {delta.hidden.length
            ? "No change to current channel visibility."
            : "No change to View permissions."}
        </p>
      ) : (
        <p>
          View only. Gaining access won’t join a room. Losing it can remove memberships and
          invitations.
        </p>
      )}
      {sections.map(([key, title]) => {
        const rooms = delta[key];
        return rooms.length > 0 && (
          <details key={key} open={key !== "unchanged"}>
            <summary>{title} · {rooms.length}</summary>
            <ul>
              {rooms.map((room) => (
                <li key={room.id}>
                  {room.latent && (room.view ? "Gain View: " : "Lose View: ")}
                  <bdi>{room.path}</bdi> · <bdi>{room.status}</bdi> <small>{room.id}</small>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
}
