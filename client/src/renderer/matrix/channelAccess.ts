import type { MatrixClient } from "matrix-js-sdk";
import type {
  Category,
  ChannelAccess,
  ChannelDirectory,
  ChannelRequest,
} from "./layoutTypes";

import type { RoleState } from "./communityRoles";
import type { LayoutState } from "./layoutTypes";
import { channelRole, checkedRequirements, previewServer } from "./layoutEdit";

// A link enrolls a member. Starter labels deliberately carry no privilege.
// Preview the base policy or ONE real role, not the owner's own permissions.
export function welcomeChannels(state: LayoutState, roles: RoleState, subject: string) {
  if (!state.channelAccess || !roles.roles.some(r => r.id === subject &&
      (r.id === "@everyone" || channelRole(r)))) return null;
  if (state.categories.some(c => [c, ...c.channels].some(item =>
    !checkedRequirements(item.rules, roles)))) return null;
  const preview = previewServer(state, roles, subject);
  if (!preview) return null;
  const channels = preview.filter(r => r.kind !== "category" && !r.archived);
  const eligible = new Set(channels.filter(r => r.discovery === "Invite-only").map(r => r.id));
  const listed = channels.filter(r => r.discovery === "Discoverable").length;
  return { listed, unlisted: eligible.size, blocked: channels.length - eligible.size - listed, eligible };
}

// Publish no more than the explicit category selection. No sibling category,
// ACL, archive, membership, or existing listing is modified by this draft.
export function draftWelcome(state: LayoutState, roles: RoleState, subject: string, category: string) {
  const model = welcomeChannels(state, roles, subject);
  const group = state.categories.find(c => c.id === category);
  if (!group || !model || !state.channelAccess) return null;
  const ids = group.channels.filter(c => model.eligible.has(c.id)).map(c => c.id);
  if (!ids.length) return null;
  return { ...state.channelAccess, published: [...new Set([...state.channelAccess.published, group.id, ...ids])] };
}

export type ListingAction =
  "publish" | "group" | "hide" | "archive" | "restore";
export function changeListing(
  categories: Category[],
  base: ChannelAccess,
  id: string,
  action: ListingAction,
): ChannelAccess {
  const cat = categories.find(
    (c) => c.id === id || c.channels.some((h) => h.id === id),
  );
  if (!cat) return base;
  const listed = new Set(base.published),
    archived = new Set(base.archived);
  switch (action) {
    case "group":
      if (id !== cat.id) return base;
      listed.add(id);
      for (const h of cat.channels) if (!archived.has(h.id)) listed.add(h.id);
      break;
    case "publish":
      if (archived.has(id)) return base;
      listed.add(cat.id);
      listed.add(id);
      break;
    case "hide":
      listed.delete(id);
      if (id === cat.id) for (const h of cat.channels) listed.delete(h.id);
      break;
    case "archive":
      if (id === cat.id) return base;
      listed.delete(id);
      archived.add(id);
      break;
    case "restore":
      archived.delete(id);
      break;
  }
  return { published: [...listed], archived: [...archived] };
}
export function accessChanges(
  categories: Category[],
  before: ChannelAccess,
  next: ChannelAccess,
) {
  const lines: string[] = [];
  for (const cat of categories) {
    for (const item of [cat, ...cat.channels]) {
      const { id } = item;
      const was = before.archived.includes(id),
        now = next.archived.includes(id),
        listed = next.published.includes(id);
      if (was === now && listed === before.published.includes(id)) continue;
      const label = now
        ? "Archive"
        : was
          ? listed
            ? "Restore and list"
            : "Restore as invite-only"
          : listed
            ? "List by permissions"
            : "Stop listing";
      lines.push(
        `${label} · ${item === cat ? cat.name : `${cat.name} / ${item.name}`} (${id})`,
      );
    }
  }
  return lines;
}

// Only join IDs the member explicitly selected. A child can require its
// category; never add that membership unless both were on the button.
export async function joinListed(
  client: MatrixClient,
  directory: ChannelDirectory,
  ids: string[],
  request: (id: string) => Promise<ChannelRequest>,
  signal?: AbortSignal,
) {
  const { actor, revision } = directory;
  const joined = (id: string) =>
    client.getRoom(id)?.getMyMembership() === "join";
  function check() {
    if (signal?.aborted || client.getUserId() !== actor)
      throw Error("Account changed. Refresh channels.");
  }
  check();
  const last = ids[ids.length - 1];
  const group = directory.categories.find(
    (g) => g.id === last || g.channels.some((c) => c.id === last),
  );
  if (
    !group ||
    !(ids.length === 1
      ? last === group.id || joined(group.id)
      : ids.length === 2 && ids[0] === group.id && last !== group.id)
  )
    throw Error("Check the selected channel and category.");
  for (const id of ids) {
    check();
    if (joined(id)) continue;
    const reply = await request(id);
    check();
    if (
      reply.actor !== actor ||
      reply.revision !== revision ||
      reply.roomId !== id
    )
      throw Error("Channel access changed. Refresh channels.");
    if (joined(id)) continue;
    const room = await client.joinRoom(id);
    check();
    if (room.roomId !== id)
      throw Error("Join not confirmed. Check your rooms.");
  }
}
