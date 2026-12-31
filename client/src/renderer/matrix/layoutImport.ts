import { fixed, rights } from "./communityRoles";
import { layoutIdentity as folded } from "./layoutIdentity";
import { channelRights, type Category, type ChannelRight, type Layout, type LayoutPreview, type LayoutRole, type Rules } from "./layoutTypes";

/** Return a token only. The caller constructs its own fixed-origin API URL. */
export function discordCode(input: string): string {
  const value = input.trim();
  const link = /^https:\/\/(?:discord\.new\/|discord\.com\/template\/)([a-z0-9_-]+)\/?$/i;
  const token = link.exec(value)?.[1] ?? value;
  if(token.length===43 || /^HF2-/i.test(token))throw Error('Never paste Hailing Frequency invitations or private application codes here.');
  if (!/^[A-Za-z0-9_-]{2,96}$/.test(token)) throw new Error("Enter a Discord template code or official template link.");
  return token;
}

type Row = Record<string, unknown>;
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function row(value: unknown): Row {
  check(value && typeof value === "object" && !Array.isArray(value), "Expected a layout object.");
  return value as Row;
}
function rows(value: unknown): Row[] {
  check(Array.isArray(value), "Missing or incomplete layout list.");
  return value.map(row);
}
function label(value: unknown, limit = 80): string {
  check(typeof value === "string" && value.trim() && value.length <= limit && !/\p{C}/u.test(value),
    `Invalid or missing name (maximum ${limit} characters).`);
  check(!/(?:[@!#][^\s:]+:\S|<[@#][!&]?\d+>|\b\d{17,20}\b)/u.test(value),
    "Remove account, server and room identifiers from layout names before transfer.");
  return value.trim();
}

// Guild templates can use integer placeholders (including zero) instead of snowflakes.
function decimal(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  check(typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) < (1n << 64n),
    "Invalid Discord ID or permission bits. Use decimal strings for large values.");
  return value;
}
const bits = {view: 1n << 10n, send: 1n << 11n, invite: 1n, connect: 1n << 20n,
  speak: 1n << 21n, listen: 1n << 20n};
const supported = Object.values(bits).reduce((a, b) => a | b);
function flags(value: unknown, warnings: Set<string>) {
  const mask = BigInt(decimal(value));
  if (mask & ~supported) warnings.add("Unsupported Discord permissions are omitted, including any administrator or moderation rights.");
  return mask;
}
const reserved = ["Member", "Guest", "Recruit", "@everyone", "owner", "server owner",
  "community owner", "server administrator", "members", "unranked"];
function roleNames(warnings: Set<string>) {
  const taken = new Set(reserved.map(folded));
  return (value: unknown) => {
    const original = label(value, 36);
    let name = original;
    for (let n = 2; taken.has(folded(name)); ++n) {
      const suffix = ` (${n})`;
      // Only shorten for a disambiguating suffix. Never accept an overlong source.
      const prefix = original.slice(0, 36 - suffix.length).replace(/[\uD800-\uDBFF]$/, "");
      name = prefix.trimEnd() + suffix;
      warnings.add("Reserved or duplicate roles were renamed. Check role names before assigning anyone.");
    }
    taken.add(folded(name));
    return name;
  };
}
function integer(value: unknown, max = 0x7fffffff) {
  check(typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max,
    "Invalid position, type or color.");
  return value;
}
function bool(value: unknown) {
  check(typeof value === "boolean", "Expected true or false.");
  return value;
}
function discordRoles(input: unknown, warnings: Set<string>) {
  const list = rows(input);
  check(list.length <= 65, "At most 64 custom roles.");
  const names = roleNames(warnings);
  const roles: LayoutRole[] = [];
  const subjects = new Map<string, string>();
  const grants = new Map<string, bigint>();
  // Template snapshots often omit position and list roles from lowest to highest.
  const ranked = list.map((role, i) => ({role, rank: role.position === undefined ? i : integer(role.position)}));
  for (const {role} of ranked.sort((a, b) => b.rank - a.rank)) {
    const key = decimal(role.id);
    check(!subjects.has(key), "Duplicate Discord role ID.");
    const colors = role.colors == null ? undefined : row(role.colors);
    if (colors?.secondary_color != null || colors?.tertiary_color != null) {
      warnings.add("Only the primary role color transfers, not gradient or holographic styles.");
    }
    const color = integer(colors ? colors.primary_color : role.color === undefined ? 0 : role.color, 0xffffff);
    const separate = role.hoist === undefined ? false : bool(role.hoist);
    const id = role.name === "@everyone" ? "@everyone" : `r${roles.length + 1}`;
    check(!grants.has(id), "Duplicate @everyone role.");
    subjects.set(key, id);
    grants.set(id, flags(role.permissions, warnings));
    if (id !== "@everyone") roles.push({id, name: names(role.name), icon: "", separate,
      color: color ? `#${color.toString(16).padStart(6, "0")}` : "#9AA9BC", permissions: []});
  }
  check(grants.has("@everyone") && (!subjects.has("0") || subjects.get("0") === "@everyone"),
    "Missing or ambiguous Discord @everyone role.");
  return {roles, subjects, grants};
}

type Overwrites = Map<string, {allow: bigint; deny: bigint}>;
function overwrites(value: unknown, subjects: Map<string, string>, warnings: Set<string>): Overwrites {
  const result: Overwrites = new Map();
  for (const entry of rows(value)) {
    check(entry.type !== 1, "Member-specific overrides cannot be transferred. Review them before importing.");
    const id = subjects.get(decimal(entry.id));
    check(entry.type === 0 && id && !result.has(id), "Invalid, unknown or duplicate role override.");
    const allow = flags(entry.allow, warnings);
    const deny = flags(entry.deny, warnings);
    check(!(allow & deny), "An override both allows and denies the same right.");
    result.set(id, {allow, deny});
  }
  return result;
}
function matches(a: Overwrites, b: Overwrites) {
  return a.size === b.size && [...a].every(([id, {allow, deny}]) =>
    b.get(id)?.allow === allow && b.get(id)?.deny === deny);
}

// Discord applies guild grants, then @everyone overwrites, then role overwrites.
// Each independent channel starts from the guild, NOT its category's result.
function rulesFor(grants: Map<string, bigint>, overrides: Overwrites, warnings: Set<string>): Rules {
  // In the target a role allow beats *all* role denies. A guild-level grant
  // cannot safely become such an allow if a different role denies the bit.
  let denied = 0n;
  for (const change of overrides.values()) denied |= change.deny;
  const all = overrides.get("@everyone");
  const base = (grants.get("@everyone")! & ~(all?.deny ?? 0n)) | (all?.allow ?? 0n);
  const rules: Rules = {"@everyone": Object.fromEntries(Object.entries(bits).map(([key, bit]) => [key, !!(base & bit)]))};
  for (const [id, grant] of grants) {
    if (id === "@everyone") continue;
    const role = overrides.get(id);
    const deny = role?.deny ?? 0n;
    const inherited = grant & supported & ~base & ~(all?.deny ?? 0n) & ~deny;
    const explicit = role?.allow ?? 0n;
    if (inherited & denied & ~explicit) {
      warnings.add("Some guild grants conflict with channel denies and were withheld. Review multi-role access.");
    }
    const allow = (inherited & ~denied) | explicit;
    const changes = Object.entries(bits).filter(([, bit]) => (allow | deny) & bit);
    if (changes.length) rules[id] = Object.fromEntries(changes.map(([key, bit]) => [key, !!(allow & bit)]));
  }
  return rules;
}

function discord(data: Row): LayoutPreview {
  const guild = row(data.serialized_source_guild);
  const warnings = new Set([
    "Only layout and compatible rights transfer. No members, assignments, messages, topics, bots or server settings.",
    "Review @everyone, invites and private channels before use. Discord Connect also maps to Listen.",
  ]);
  if (data.is_dirty === true) warnings.add("This Discord template has unsynced changes at the source.");
  const {roles, subjects, grants} = discordRoles(guild.roles, warnings);
  const seen = new Set<string>();
  const channels = rows(guild.channels).map((ch, index) => {
    const key = decimal(ch.id);
    check(!seen.has(key), "Duplicate Discord channel ID.");
    seen.add(key);
    const parent = ch.parent_id == null ? null : decimal(ch.parent_id);
    const type = integer(ch.type);
    check(type !== 4 || parent === null, "Nested Discord category.");
    return {key, parent, type, name: label(ch.name), position: ch.position === undefined ? index : integer(ch.position),
      restricted: ch.nsfw === undefined ? false : bool(ch.nsfw),
      overrides: overwrites(ch.permission_overwrites, subjects, warnings)};
  }).sort((a, b) => a.position - b.position || Number(BigInt(a.key) - BigInt(b.key)));
  const groups = channels.filter(ch => ch.type === 4);
  check(channels.length - groups.length <= 200, "At most 200 channels.");
  check(!groups.some(g => g.restricted), "Cannot transfer age-restricted categories safely.");
  const parents = new Set(groups.map(g => g.key));
  const children = channels.filter(ch => {
    if (ch.type === 4) return false;
    check(ch.parent === null || parents.has(ch.parent), "Missing Discord parent category.");
    if (ch.restricted) warnings.add("Age-restricted channels were skipped; age checks cannot be transferred.");
    if (ch.type !== 0 && ch.type !== 2) warnings.add("Unsupported channels were skipped. Only text and regular voice are imported.");
    return !ch.restricted && (ch.type === 0 || ch.type === 2);
  });
  const categories: Category[] = [];
  let count = 0;
  function add(key: string | null, name: string, overrides: Overwrites) {
    const category: Category = {id: `c${categories.length + 1}`, name, rules: rulesFor(grants, overrides, warnings), channels: []};
    for (const child of children) {
      if (child.parent !== key) continue;
      const synced = matches(child.overrides, overrides);
      category.channels.push({id: `h${++count}`, name: child.name, kind: child.type === 0 ? "text" : "voice",
        synced, rules: synced ? {} : rulesFor(grants, child.overrides, warnings)});
    }
    categories.push(category);
  }
  if (children.some(ch => ch.parent === null)) add(null, "Uncategorized", new Map());
  check(groups.length + categories.length <= 50, "At most 50 categories including Uncategorized.");
  for (const group of groups) add(group.key, group.name, group.overrides);
  return {source: "discord", warnings: [...warnings], layout: {version: 1, name: label(guild.name, 100), roles, categories}};
}

function checkSize(text: string) {
  const max = 1024 * 1024;
  check(typeof text === "string" && text.length <= max && new TextEncoder().encode(text).length <= max,
    "Layout exceeds the 1 MiB limit.");
}

// JSON.parse silently replaces duplicate keys, which could discard an entire
// deny list. In valid JSON each unquoted colon corresponds to exactly one key.
function keyCount(text: string) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") count++;
  }
  return count;
}

export function parseLayout(text: string): LayoutPreview {
  checkSize(text);
  let data: unknown;
  let keys = 0;
  try {
    data = JSON.parse(text, (key, value) => {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error();
      if (value && typeof value === "object" && !Array.isArray(value)) keys += Object.keys(value).length;
      return value;
    });
  } catch {
    // Do not surface JSON parser snippets (may include account IDs or credentials).
    throw new Error("Invalid, unsafe or incomplete layout JSON.");
  }
  check(keys === keyCount(text), "Duplicate JSON keys in layout.");
  const root = row(data);
  return Object.hasOwn(root, "serialized_source_guild") ? discord(root) : portable(root, false);
}

// Native v1 is a Layout, not a server snapshot. Project a new object at every
// level so extra live fields (including future fields) can never enter a backup.
function portable(data: Row, live: boolean): LayoutPreview {
  const warnings = new Set([
    "Portable backups omit community privileges, moderation powers, members and assignments. Review access before assigning roles.",
  ]);
  function fields(item: Row, keys: string[]) {
    if (!live) check(Object.keys(item).every(k => keys.includes(k)), "Unexpected field in portable layout.");
  }
  function identifier(value: unknown, prefix: string, used: Set<string>) {
    check(typeof value === "string" && value.length > 0 && value.length <= 255 && !used.has(value),
      "Missing or duplicate layout ID.");
    if (!live) check(new RegExp(`^${prefix}[1-9][0-9]{0,2}$`).test(value), "Invalid portable ID.");
    used.add(value);
    return value;
  }
  fields(data, ["version", "name", "roles", "categories"]);
  check(data.version === 1, "Expected a Discord template or version 1 layout.");
  const names = roleNames(warnings);
  const roles: LayoutRole[] = [];
  const roleIds = new Set<string>();
  const subjects = new Map([["@everyone", "@everyone"]]);
  for (const role of rows(data.roles)) {
    fields(role, ["id", "name", "color", "icon", "separate", "permissions"]);
    check((role.kind === undefined || role.kind === "legacy") && !role.selfAssignable,
      "Layout v1 cannot preserve role kinds or channel requirements. No backup was created.");
    const key = identifier(role.id, "r", roleIds);
    if (live && fixed(role as LayoutRole)) continue;
    check(roles.length < 64, "At most 64 custom roles.");
    check(!key.startsWith("@"), "Invalid role ID.");
    check(typeof role.color === "string" && /^#[a-f0-9]{6}$/i.test(role.color), "Invalid role color.");
    check(Array.isArray(role.permissions) && role.permissions.every(p => rights.includes(p)) &&
      (live || role.permissions.length === 0), "Community privileges cannot be imported.");
    const id = `r${roles.length + 1}`;
    subjects.set(key, id);
    roles.push({id, name: names(role.name), color: role.color, icon: role.icon === "" ? "" : label(role.icon, 8),
      separate: bool(role.separate), permissions: []});
  }
  function rules(value: unknown): Rules {
    const result: Rules = {};
    for (const [key, entry] of Object.entries(row(value))) {
      check(!key.startsWith("!"), "Layout v1 cannot transfer channel requirements safely.");
      const subject = subjects.get(key);
      check(subject, "Cannot transfer member, fixed starter or unknown role overrides. Review these rules first.");
      const changes: Rules[string] = {};
      for (const [name, allowed] of Object.entries(row(entry))) {
        const right = name as ChannelRight;
        check(channelRights.includes(right), "Unknown channel permission.");
        const grant = bool(allowed);
        if (!Object.hasOwn(bits, right) && grant) {
          check(live, "Privileged channel permissions cannot be imported.");
          continue;
        }
        changes[right] = grant;
      }
      if (Object.keys(changes).length) result[subject] = changes;
    }
    return result;
  }
  const groups = rows(data.categories);
  check(groups.length <= 50, "At most 50 categories.");
  const rooms = new Set<string>();
  let count = 0;
  const categories = groups.map((category, i): Category => {
    fields(category, ["id", "name", "rules", "channels"]);
    identifier(category.id, "c", rooms);
    const channels = rows(category.channels);
    check(count + channels.length <= 200, "At most 200 channels.");
    return {id: `c${i + 1}`, name: label(category.name), rules: rules(category.rules),
      channels: channels.map(ch => {
        fields(ch, ["id", "name", "kind", "rules", "synced"]);
        identifier(ch.id, "h", rooms);
        check(ch.kind === "text" || ch.kind === "voice", "Unknown channel type.");
        const synced = bool(ch.synced);
        check(!synced || !Object.keys(row(ch.rules)).length, "Synced channels cannot contain separate rules.");
        return {id: `h${++count}`, name: label(ch.name), kind: ch.kind, synced, rules: rules(ch.rules)};
      })};
  });
  const name = label(data.name, 100);
  // Some live callers may use the homeserver address as the display name.
  const address = /^(?:https?:\/\/|(?:[\w-]+\.)+[\w-]+(?::\d+)?$|\[[a-f\d:]+\]|[\w-]+:\d+$)/i;
  const layout: Layout = {version: 1, name: address.test(name) ? "Community" : name, roles, categories};
  return {source: "native", warnings: [...warnings], layout};
}

export function exportLayout(layout: Layout): string {
  const text = JSON.stringify(portable(layout, true).layout);
  checkSize(text);
  return text;
}
