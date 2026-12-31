import { validTheme, type ThemeSpec } from "../themes/theme";
export type CommunityProfile = {
  name: string;
  welcome: string;
  question: string;
  events: boolean;
  hangar: boolean;
  fleet: boolean;
  theme: ThemeSpec | null;
};
export type ProfileReceipt = { actor: string; revision: number; profile: CommunityProfile };
const text = (s: unknown, n: number): s is string =>
  typeof s === "string" && s.length <= n && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s);
const exact = (s: unknown, keys: string[]) =>
  !!s &&
  typeof s === "object" &&
  !Array.isArray(s) &&
  Object.keys(s).length === keys.length &&
  keys.every((k) => Object.hasOwn(s, k));
function validProfile(raw: unknown): raw is CommunityProfile {
  if (!exact(raw, ["name", "welcome", "question", "events", "hangar", "fleet", "theme"]))
    return false;
  const p = raw as CommunityProfile;
  return (
    text(p.name, 64) &&
    !!p.name.trim() &&
    text(p.welcome, 300) &&
    text(p.question, 120) &&
    typeof p.events === "boolean" &&
    typeof p.hangar === "boolean" &&
    typeof p.fleet === "boolean" &&
    (p.theme === null || validTheme(p.theme))
  );
}
export function communityFrom(snapshot?: { enrolled?: boolean; profile?: unknown }) {
  if (snapshot?.enrolled !== true) return undefined;
  const value = snapshot.profile;
  return value === null || validProfile(value) ? value : undefined;
}
export function validProfileReceipt(r: Record<string, unknown>) {
  return text(r.actor, 300) && Number.isSafeInteger(r.revision) && validProfile(r.profile);
}
function canonical(p: CommunityProfile) {
  const t = p.theme;
  return JSON.stringify([
    p.name,
    p.question,
    p.welcome,
    p.events,
    p.hangar,
    p.fleet,
    t && [t.name, t.version, t.font, t.radius, Object.entries(t.colors).sort()],
  ]);
}
export function confirmedProfile(
  r: ProfileReceipt,
  actor: string,
  revision: number,
  profile: CommunityProfile,
) {
  return (
    r.actor === actor && r.revision === revision + 1 && canonical(r.profile) === canonical(profile)
  );
}
export const starters = {
  "Friends & family": [],
  "Gaming community": ["Moderator", "Regular", "Newcomer"],
  "Guild or organization": ["Leader", "Council", "Full member", "Trial member"],
  Work: ["Manager", "Staff", "Contractor"],
  Education: ["Instructor", "Assistant", "Student"],
  "Social club": ["Organizer", "Participant"],
  "Start from scratch": [],
};
export type Starter = keyof typeof starters;
export function template(name: Starter) {
  const gaming = name === "Guild or organization";
  return {
    levels: starters[name],
    events: name !== "Friends & family" && name !== "Start from scratch",
    hangar: gaming,
    fleet: gaming,
  };
}
export function levelNames(value: string) {
  const names = value
    .split("\n")
    .map((n) => n.trim())
    .filter(Boolean);
  const lower = names.map((n) => n.normalize("NFKC").toLowerCase());
  const reserved = [
    "owner",
    "community owner",
    "server owner",
    "server administrator",
    "members",
    "unranked",
    "member",
    "guest",
    "recruit",
    "@everyone",
  ];
  return names.length <= 12 &&
    names.every((n) => text(n, 36)) &&
    !lower.some((n) => reserved.includes(n)) &&
    new Set(lower).size === names.length
    ? names
    : null;
}
