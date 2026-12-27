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
// One overwrite per subject: @everyone, role ID or canonical @user:domain, unspecified = inherit.
export type Rules = Record<string, Partial<Record<ChannelRight, boolean>>>;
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
export type LayoutState = {
  revision: number;
  actor: string;
  owner: boolean;
  categories: Category[];
};
export type Inspection = {
  rights: Record<ChannelRight, boolean>;
  reasons: Record<ChannelRight, string>;
};
