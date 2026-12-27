import type { RoleState } from "./communityRoles";
import {
  channelRights,
  type Category,
  type ChannelRight,
  type Inspection,
  type LayoutChannel,
  type LayoutState,
  type Rules,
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
  visible: boolean;
  hiddenBy?: string;
};

// Simulate the managed sidebar only. Matrix joins are not in the saved layout.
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
  const roleSubject = directory.roles.some((r) => r.id === subject);
  const member = roleSubject ? undefined : directory.members.find((m) => m.account === subject);
  if (!member && !roleSubject) return null;
  const ids = new Set(member?.roles ?? [subject]);
  const roles = directory.roles.filter((r) => !['@everyone','Guest','Member','Recruit'].includes(r.id) && ids.has(r.id));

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
          apply(role.id, `Role: ${role.name}`, role.permissions.length > 0, match);
        }
      }
      if (member) apply(subject, `Member: ${subject}`, true);
      if (allow.length && deny.length) conflicts[key] = { allow, deny };
    }
    return { rights, reasons, conflicts };
  }

  const rows: PreviewRoom[] = [];
  for (const category of state.categories) {
    const group = resolve(category.rules);
    rows.push({
      id: category.id,
      name: category.name,
      kind: "category",
      source: "Category rules",
      visible: group.rights.view,
      ...group,
    });
    for (const channel of category.channels) {
      const policy = channel.synced ? group : resolve(channel.rules);
      rows.push({
        id: channel.id,
        name: channel.name,
        kind: channel.kind,
        source: channel.synced ? `Inherited from ${category.name}` : "Independent channel rules",
        visible: group.rights.view && policy.rights.view,
        hiddenBy: !group.rights.view && policy.rights.view ? category.name : undefined,
        ...policy,
      });
    }
  }
  return rows;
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

// Compare the frozen base, not a newer server snapshot. Include unknown subjects
// and rights: syncing can replace decisions this version cannot edit.
export function previewChanges(
  saved: Category[],
  draft: Category[],
  labels = new Map<string, string>(),
) {
  const changes: string[] = [];
  function compare(path: string, previous: Rules, current: Rules) {
    if (previous === current) return;
    for (const subject of Object.keys({ ...previous, ...current })) {
      const before = Object.hasOwn(previous, subject) ? previous[subject] : {};
      const after = Object.hasOwn(current, subject) ? current[subject] : {};
      for (const key of Object.keys({ ...before, ...after })) {
        const right = key as ChannelRight;
        if (before[right] === after[right]) continue;
        const label = labels.get(subject) ?? subject;
        const name = Object.hasOwn(baseline, right) ? title(right) : key;
        changes.push(
          `${path} · ${label} · ${name}: ${decision(before[right])} → ${decision(after[right])}`,
        );
      }
    }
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
    compare(path, base.rules, category.rules);
    if (changes.length !== count) {
      const synced = category.channels.filter((c) => c.synced).map((c) => c.name);
      if (synced.length) changes.push(`${path} · Applies to synced channels: ${synced.join(", ")}`);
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
