import type { Draft } from "./communityRoles";
export const channelRights = [
  "view",
  "send",
  "invite",
  "connect",
  "speak",
  "listen",
  "moderate",
  "kick",
  "ban",
  "mute",
  "deafen",
  "move",
  "manage",
] as const;
export type ChannelRight = (typeof channelRights)[number];
// Ordinary ACL subjects: @everyone, role ID or canonical @user:domain. Reserved !hf. rows only narrow View.
export type Rules = Record<string, Partial<Record<ChannelRight, boolean>>>;
export type Requirements = { minimum: string; mode: "any" | "all"; extras: string[] };

// Validate the wire format separately from checking the live role directory.
export function parseRequirements(rules: Rules): Requirements | null {
  const result: Requirements = { minimum: "", mode: "any", extras: [] };
  for (const key of Object.keys(rules)) {
    if (!key.startsWith("!")) continue;
    const match = /^!hf\.(minimum|any|all):([A-Za-z0-9_-]+)$/.exec(key);
    const row = rules[key];
    if (!match || row?.view !== true || Object.keys(row).length !== 1) return null;
    const [, mode, id] = match;
    if (mode === "minimum") {
      if (result.minimum) return null;
      result.minimum = id;
    } else {
      if (result.extras.length && result.mode !== mode) return null;
      result.mode = mode === "all" ? "all" : "any";
      result.extras.push(id);
    }
  }
  return result;
}

export type LayoutRole = Draft & { id: string };
export type LayoutChannel = {
  id: string;
  name: string;
  kind: "text" | "voice";
  rules: Rules;
  synced: boolean;
};
export type Category = {
  id: string;
  name: string;
  rules: Rules;
  channels: LayoutChannel[];
};
// Portable IDs use r1/r2, c1/c2, h1/h2 etc. Existing role IDs, Matrix room IDs in live snapshot only.
export type Layout = {
  version: 1;
  name: string;
  roles: LayoutRole[];
  categories: Category[];
};
export type LayoutPreview = {
  layout: Layout;
  warnings: string[];
  source: "discord" | "native";
};
export type ImportRoom = {
  revision: number;
  kind: "category" | "text" | "voice";
  name: string;
  parentId: string;
};
export type ImportedRoom = {
  actor: string;
  revision: number;
  roomId: string;
  parentId: string;
};
export type ChannelAccess = { published: string[]; archived: string[] };
export type DirectoryGroup = Pick<Category, "name" | "id"> & {
  channels: Pick<LayoutChannel, "id" | "kind" | "name">[];
};
export type ChannelDirectory = {
  actor: string;
  revision: number;
  categories: DirectoryGroup[];
};
export type ChannelRequest = Pick<ChannelDirectory, "actor" | "revision"> & {
  roomId: string;
};
export type LayoutState = {
  channelAccess?: ChannelAccess;
  importRooms?: boolean;
  revision: number;
  actor: string;
  owner: boolean;
  categories: Category[];
};
export type Inspection = {
  rights: Record<ChannelRight, boolean>;
  reasons: Record<ChannelRight, string>;
};

// Available entries come from the server's directory, never from client-side
// role matching. They are not Matrix memberships or usable voice routes.
export type Listings = { available: ChannelDirectory; order: string[] };
export type LoungeLayout = LayoutState & { listings?: Listings; withheld?: string[]; enrolled?: boolean };
export type SidebarReply = (LayoutState & Listings & { withheld: string[]; enrolled: boolean }) |
  { actor: string; revision: number; unchanged: true };
