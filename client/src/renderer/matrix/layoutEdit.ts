import { fixed, type Role, type RoleState } from "./communityRoles";
import {
  channelRights,
  parseRequirements,
  type Category,
  type ChannelRight,
  type Inspection,
  type LayoutChannel,
  type LayoutState,
  type Rules,
  type Requirements,
} from "./layoutTypes";

function move<T extends { id: string }>(items: T[], from: string, to: string) {
  const start = items.findIndex((item) => item.id === from);
  const end = items.findIndex((item) => item.id === to);
  if (start < 0 || end < 0 || start === end) return items;
  const result = items.slice();
  result.splice(start, 1);
  result.splice(end, 0, items[start]);
  return result;
}

// Both drag and keyboard moves must resolve to the same list of siblings.
export function moveItem(categories: Category[], from: string, to: string) {
  const reordered = move(categories, from, to);
  if (reordered !== categories) return reordered;
  for (const category of categories) {
    const channels = move(category.channels, from, to);
    if (channels !== category.channels) {
      return categories.map((c) => (c === category ? { ...c, channels } : c));
    }
  }
  return categories;
}

export const baseline: Record<ChannelRight, boolean> = {
  view: true,
  send: true,
  connect: true,
  listen: true,
  speak: true,
  invite: false,
  moderate: false,
  kick: false,
  ban: false,
  mute: false,
  deafen: false,
  move: false,
  manage: false,
};

// Cosmetic roles may be delegated. Only members and roles with server
// permissions can receive moderation grants through the layout API.
export const elevated: ReadonlySet<ChannelRight> = new Set<ChannelRight>([
  "moderate",
  "kick",
  "ban",
  "mute",
  "deafen",
  "move",
  "manage",
]);

type Policy = Inspection & {
  conflicts: Partial<Record<ChannelRight, { allow: string[]; deny: string[] }>>;
};
export type PreviewRoom = Policy & {
  id: string;
  name: string;
  kind: "category" | LayoutChannel["kind"];
  source: string;
  discovery: "Discoverable" | "Invite-only" | "Hidden" | "Listing unavailable";
  visible: boolean;
  archived: boolean;
  hiddenBy?: string;
};

export const channelRole = (r: Role) => !fixed(r) && r.kind !== "vanity" && !r.selfAssignable;

export const moderationRole = (r: Role) =>
  channelRole(r) && r.kind !== "supplementary" && r.permissions.length > 0;

export function checkedRequirements(rules: Rules, directory: RoleState) {
  const required = parseRequirements(rules);
  if (!required || (!required.minimum && !required.extras.length)) return required;
  const eligible = directory.roles.filter(channelRole);
  if (!directory.roleKinds ||
    (required.minimum && !eligible.some(r => r.kind === "membership" && r.id === required.minimum)) ||
    required.extras.some(id => !eligible.some(r => r.kind === "supplementary" && r.id === id))
  ) return null;
  return required;
}

function requirementDenial(rules: Rules, directory: RoleState, ids: Set<string>) {
  const required = checkedRequirements(rules, directory);
  if (!required) return "Invalid View requirements";
  const { minimum, mode, extras } = required;
  if (minimum) {
    const levels = directory.roles.filter(r => channelRole(r) && r.kind === "membership");
    const threshold = levels.findIndex(r => r.id === minimum);
    if (!levels.slice(0, threshold + 1).some(r => ids.has(r.id)))
      return `Minimum membership: ${levels[threshold].name}`;
  }
  if (extras.length && !(mode === "all" ? extras.every(id => ids.has(id)) : extras.some(id => ids.has(id)))) {
    const labels = directory.roles.filter(r => extras.includes(r.id)).map(r => r.name);
    return `Requires ${mode.toUpperCase()}: ${labels.join(", ")}`;
  }
}

// Simulate directory eligibility for a roster member, not current Matrix joins.
export function previewServer(
  state: LayoutState,
  directory: RoleState,
  subject: string,
): PreviewRoom[] | null {
  if (
    !state.owner ||
    !directory.owner ||
    state.actor !== directory.actor ||
    state.revision !== directory.revision
  ) return null;
  const roleSubject = directory.roles.some((r) => r.id === subject && (r.id === "@everyone" || channelRole(r)));
  const member = roleSubject ? undefined : directory.members.find((m) => m.account === subject);
  if (!member && !roleSubject) return null;
  const ids = new Set(member?.roles ?? [subject]);
  const roles = directory.roles.filter((r) => channelRole(r) && ids.has(r.id));

  // Match hail_layout.resolve: only applied explicit rules can conflict. The last
  // matching role within each pass supplies the server's reason, not the highest rank.
  function resolve(rules: Rules): Policy {
    const rights = { ...baseline };
    const reasons = {} as Inspection["reasons"];
    const conflicts: Policy["conflicts"] = {};
    for (const key of channelRights) {
      if (member?.account === state.actor) {
        rights[key] = true;
        reasons[key] = "Community owner";
        continue;
      }
      reasons[key] = "Default";
      const allow: string[] = [];
      const deny: string[] = [];
      function apply(id: string, label: string, privileged: boolean, match?: boolean) {
        const value = Object.hasOwn(rules, id) ? rules[id][key] : undefined;
        if (value === undefined || (match !== undefined && match !== value)) return;
        if (value && elevated.has(key) && !privileged) return;
        rights[key] = value;
        reasons[key] = label;
        (value ? allow : deny).push(label);
      }
      apply("@everyone", "@everyone", false);
      for (const match of [false, true]) {
        for (const role of roles) {
          apply(role.id, `Role: ${role.name}`, moderationRole(role), match);
        }
      }
      if (member) apply(subject, `Member: ${subject}`, true);
      if (allow.length && deny.length) conflicts[key] = { allow, deny };
    }
    if (rights.view && member?.account !== state.actor) {
      const denial = requirementDenial(rules, directory, ids);
      if (denial) {
        rights.view = false;
        reasons.view = denial;
      }
    }
    return { rights, reasons, conflicts };
  }

  // Archiving changes sidebar visibility, not the rules retained for restore.
  const archived = new Set(state.channelAccess?.archived);
  const published = state.channelAccess && new Set(state.channelAccess.published);
  function discovery(visible: boolean, id: string, parent: string): PreviewRoom["discovery"] {
    if (!visible) return "Hidden";
    if (!published) return "Listing unavailable";
    return published.has(parent) && published.has(id) ? "Discoverable" : "Invite-only";
  }
  const rows: PreviewRoom[] = [];
  for (const category of state.categories) {
    const group = resolve(category.rules);
    const categoryArchived = archived.has(category.id);
    const categoryVisible = !categoryArchived && group.rights.view;
    rows.push({
      id: category.id,
      name: category.name,
      kind: "category",
      source: "Category rules",
      archived: categoryArchived,
      discovery: discovery(categoryVisible, category.id, category.id),
      visible: categoryVisible,
      ...group,
    });
    for (const channel of category.channels) {
      const policy = channel.synced ? group : resolve(channel.rules);
      const channelArchived = archived.has(channel.id);
      const visible = !channelArchived && categoryVisible && policy.rights.view;
      rows.push({
        id: channel.id,
        name: channel.name,
        kind: channel.kind,
        source: channel.synced ? `Inherited from ${category.name}` : "Independent channel rules",
        archived: channelArchived,
        discovery: discovery(visible, channel.id, category.id),
        visible,
        hiddenBy: !categoryVisible && policy.rights.view ? category.name : undefined,
        ...policy,
      });
    }
  }
  return rows;
}

export function replaceRequirements(rules: Rules, { minimum, mode, extras }: Requirements): Rules {
  const next = { ...rules };
  for (const key of Object.keys(next)) if (key.startsWith("!")) delete next[key];
  if (minimum) next[`!hf.minimum:${minimum}`] = { view: true };
  for (const id of extras) next[`!hf.${mode}:${id}`] = { view: true };
  return next;
}

export function requirementSummary(rules: Rules, labels?: Map<string, string>) {
  const required = parseRequirements(rules);
  if (!required) return "Invalid View requirements";
  const { minimum, mode, extras } = required;
  const label = (id: string) => labels?.get(id) ?? id;
  return [
    minimum && `Minimum membership: ${label(minimum)} or higher`,
    extras.length ? `Requires ${mode.toUpperCase()}: ${extras.map(label).join(", ")}` : "",
  ].filter(Boolean).join(" · ");
}

const removedRequirement = (before: Rules, after: Rules) =>
  Object.keys(before).some(key => key.startsWith("!") && !Object.hasOwn(after, key));

// Old editors can drop independent requirements when syncing. Acknowledge
// removals on the exact reviewed rooms, never in the stored draft or rules.
export function reviewedCategories(saved: Category[], draft: Category[]): Category[] {
  const previous = new Map(saved.flatMap(c => [c, ...c.channels]).map(r => [r.id, r.rules]));
  function review<T extends Category | LayoutChannel>(room: T) {
    return removedRequirement(previous.get(room.id) ?? {}, room.rules)
      ? { ...room, requirementsReviewed: true }
      : room;
  }
  return draft.map(c => ({ ...review(c), channels: c.channels.map(review) }));
}

export function setRule(
  rules: Rules,
  subject: string,
  right: ChannelRight,
  value: boolean | undefined,
): Rules {
  const row = Object.hasOwn(rules, subject) ? rules[subject] : {};
  if (row[right] === value) return rules;
  const next = { ...row, [right]: value };
  if (value === undefined) delete next[right];
  const result = { ...rules, [subject]: next };
  if (!Object.keys(next).length) delete result[subject];
  return result;
}

// A preset edits the current draft, not a fresh ruleset. Other roles and
// member exceptions can still win; the owner reviews them before saving.
export function restrictView(rules: Rules, directory: RoleState, subject: string): Rules {
  if (!directory.owner || !directory.roles.some((r) => r.id === subject && channelRole(r))) return rules;
  return setRule(setRule(rules, "@everyone", "view", false), subject, "view", true);
}

export function setSync(
  category: Category,
  channel: LayoutChannel,
  synced: boolean,
): LayoutChannel {
  if (channel.synced === synced) return channel;
  return { ...channel, synced, rules: synced ? {} : structuredClone(category.rules) };
}
type Version = { actor: string; owner: boolean; revision: number };

export function isStale(base: Version, directory: Version, state: Version, roles: Version) {
  return (
    !state.owner ||
    !roles.owner ||
    state.actor !== roles.actor ||
    base.actor !== state.actor ||
    directory.actor !== roles.actor ||
    base.revision !== state.revision ||
    directory.revision !== roles.revision
  );
}

export const decision = (value?: boolean) =>
  value === undefined ? "Inherit" : value ? "Allow" : "Deny";
export const title = (right: string) => right.charAt(0).toUpperCase() + right.slice(1);

export function viewOverrides(rules: Rules, labels?: Map<string, string>, previous?: Rules) {
  const overrides = Object.entries(rules)
    .filter(([id, { view }]) => !id.startsWith("!") && id !== "@everyone" && view !== undefined &&
      (!previous || (Object.hasOwn(previous, id) && previous[id].view === view)))
    .map(([id, { view }]) => `${labels?.get(id) ?? id}: ${decision(view)}`)
    .join("; ");
  // ChannelOrganizer has no directory and displays the raw listing summary.
  return [overrides, !labels && requirementSummary(rules)].filter(Boolean).join("; ");
}

// Compare the frozen base, not a newer server snapshot. Include unknown subjects
// and rights: syncing can replace decisions this version cannot edit.
export function previewChanges(
  saved: Category[],
  draft: Category[],
  labels = new Map<string, string>(),
) {
  const changes: string[] = [];
  function compare(path: string, previous: Rules, current: Rules) {
    if (previous === current) return false;
    let viewChanged = removedRequirement(previous, current) || removedRequirement(current, previous);
    if (viewChanged) {
      const before = requirementSummary(previous, labels) || "None";
      const after = requirementSummary(current, labels) || "None";
      changes.push(`${path} · View requirements: ${before} → ${after}`);
    }
    for (const subject of Object.keys({ ...previous, ...current })) {
      if (subject.startsWith("!")) continue;
      const before = Object.hasOwn(previous, subject) ? previous[subject] : {};
      const after = Object.hasOwn(current, subject) ? current[subject] : {};
      for (const key of Object.keys({ ...before, ...after })) {
        const right = key as ChannelRight;
        if (before[right] === after[right]) continue;
        if (right === "view") viewChanged = true;
        const label = labels.get(subject) ?? subject;
        const name = Object.hasOwn(baseline, right) ? title(right) : key;
        changes.push(
          `${path} · ${label} · ${name}: ${decision(before[right])} → ${decision(after[right])}`,
        );
      }
    }
    if (viewChanged) {
      const kept = viewOverrides(current, labels, previous);
      if (kept) changes.push(`${path} · Other View overrides kept: ${kept}`);
    }
    return viewChanged;
  }
  function position(path: string, from: number, to: number) {
    if (from !== to) changes.push(`${path} · Position: ${from + 1} → ${to + 1}`);
  }
  draft.forEach((category, index) => {
    const original = saved.findIndex((c) => c.id === category.id);
    const base = saved[original];
    const path = `${category.name} (${category.id})`;
    position(path, original, index);
    const count = changes.length;
    const viewChanged = compare(path, base.rules, category.rules);
    if (changes.length !== count) {
      const synced = category.channels.filter((c) => c.synced).map((c) => c.name);
      if (synced.length) changes.push(`${path} · Applies to synced channels: ${synced.join(", ")}`);
    }
    if (viewChanged) {
      const independent = category.channels.filter((c) => !c.synced)
        .map((c) => `${c.name} (${c.kind}, ${c.id})`);
      if (independent.length)
        changes.push(`${path} · Category View change · Independent channels: ${independent.join(", ")}`);
    }
    category.channels.forEach((channel, i) => {
      const from = base.channels.findIndex((c) => c.id === channel.id);
      const old = base.channels[from];
      const room = `${category.name} / ${channel.name} (${channel.id})`;
      position(room, from, i);
      if (channel.synced !== old.synced) {
        const mode = channel.synced
          ? "Independent → Synced (replace all channel rules)"
          : "Synced → Independent";
        changes.push(`${room} · ${mode}`);
      }
      if (!channel.synced || !old.synced) {
        compare(
          room,
          old.synced ? base.rules : old.rules,
          channel.synced ? category.rules : channel.rules,
        );
      }
    });
  });
  return changes;
}
