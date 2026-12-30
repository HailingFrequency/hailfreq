export const permissions = {
  missions: [
    "Create missions",
    "Plan new operations. Does not grant command of other missions.",
  ],
  organizations: [
    "Create organizations",
    "Start new private fleet organizations. Does not grant access to existing ones.",
  ],
  roles: ["Manage roles", "Create and edit lower roles without privileges."],
  assign: [
    "Assign roles",
    "Assign lower, non-privileged roles to eligible members. Includes the directory.",
  ],
  directory: [
    "View member list",
    "See the role directory and current assignments.",
  ],
  audit: [
    "View role history",
    "See who changed roles and assignments. Includes account IDs.",
  ],
} as const;
export type Right = keyof typeof permissions;
export const rights = Object.keys(permissions) as Right[];
const starters = ["Member", "Recruit", "Guest", "@everyone"];
export const roleKinds = ["legacy", "membership", "supplementary", "vanity"] as const;
export type RoleKind = (typeof roleKinds)[number];
export type Draft = {
  kind?: RoleKind;
  selfAssignable?: boolean;
  name: string;
  icon: string;
  color: string;
  separate: boolean;
  permissions: Right[];
};
export type Role = Draft & { id: string; channelRules?: boolean };
export type Person = { account: string; roles: string[]; owner: boolean };
export type Ownership = {
  owner: string;
  canRecover: boolean;
  candidates: string[];
  pending: { proposer: string; recipient: string; expires: number } | null;
};
export type RoleState = {
  roleKinds?: boolean;
  enrolled?: boolean;
  ownership?: Ownership;
  actor: string;
  rank: number;
  revision: number;
  owner: boolean;
  canSetup: boolean;
  initialized: boolean;
  access: Right[];
  own: string[];
  roles: Role[];
  members: Person[];
  audit: {
    revision: number;
    actor: string;
    op: string;
    detail: string;
    at: number;
  }[];
};
export type Edit =
  | { op: "initialize" | "add" | "proposeOwner"; account: string }
  | { op: "recoverOwner"; account: string; confirmOwner: string }
  | { op: "acceptOwner"; confirmOwner: string }
  | { op: "cancelOwner" }
  | { op: "create"; role: Draft }
  | { op: "update"; id: string; role: Draft }
  | { op: "delete"; id: string }
  | { op: "move"; id: string; index: number }
  | { op: "self"; roles: string[] }
  | { op: "set"; account: string; roles: string[] };
export const fixed = (r: Role) => starters.includes(r.id);
export const kindOf = (r: Draft) => r.kind ?? "legacy";
export function rankRole(roles: Role[], ids: string[]) {
  const assigned = roles.filter((r) => ids.includes(r.id));
  return (
    assigned.find((r) => r.kind === "membership") ??
    assigned.find((r) => kindOf(r) === "legacy")
  );
}
export function replaceMembership(roles: Role[], ids: string[], next: string) {
  const levels = roles.filter((r) => r.kind === "membership").map((r) => r.id);
  if (next && !levels.includes(next)) return ids;
  const others = ids.filter((id) => !levels.includes(id));
  return next ? [...others, next] : others;
}
export function effective(roles: Role[], ids: string[]) {
  const result = new Set(
    roles
      .filter((r) => !r.selfAssignable && ids.includes(r.id))
      .flatMap((r) => r.permissions.filter((p) => allowsPermission(kindOf(r), p))),
  );
  if (result.has("assign")) result.add("directory");
  return Array.from(result);
}
export function groupFor(roles: Role[], ids: string[]) {
  return roles.find((r) => r.separate && ids.includes(r.id))?.name ?? "Members";
}
export function allowsPermission(kind: RoleKind, p: Right) {
  if (kind === "vanity") return false;
  return kind !== "supplementary" || p === "missions" || p === "organizations";
}
export function allowsSelf(role: Draft, channelRules = false) {
  return (
    (role.kind === "vanity" || role.kind === "supplementary") &&
    !role.permissions.length && !channelRules
  );
}
export function selfChoices(s: RoleState) {
  if (!s.roleKinds || !s.enrolled || !s.initialized) return [];
  return s.roles.filter((r) => !fixed(r) && r.selfAssignable && allowsSelf(r, r.channelRules));
}
export function selfEdit(s: RoleState, selected: string[]) {
  const choices = selfChoices(s);
  const roles = choices.filter((r) => selected.includes(r.id)).map((r) => r.id);
  if (roles.length !== selected.length ||
      choices.every((r) => s.own.includes(r.id) === selected.includes(r.id))) return;
  return { op: "self" as const, roles };
}
function sameIds(actual: string[], expected: string[]) {
  return actual.length === expected.length && expected.every((id) => actual.includes(id));
}
export function roleChangeConfirmed(before: RoleState, after: RoleState, edit: Edit) {
  if (before.roleKinds && !after.roleKinds) return false;
  switch (edit.op) {
    case "self": {
      const choices = new Set(selfChoices(before).map((r) => r.id));
      const kept = before.own.filter((id) => !choices.has(id));
      return !!after.enrolled && sameIds(after.own, [...kept, ...edit.roles]);
    }
    case "set": {
      const target = after.members.find((m) => m.account === edit.account);
      return !!target && sameIds(target.roles, edit.roles);
    }
    case "create":
    case "update": {
      const saved = edit.op === "update"
        ? after.roles.find((r) => r.id === edit.id)
        : after.roles.find((r) => !before.roles.some((old) => old.id === r.id));
      const draft = edit.role;
      return !!saved && saved.name === draft.name && saved.icon === draft.icon &&
        saved.color.toLowerCase() === draft.color.toLowerCase() &&
        saved.separate === draft.separate && saved.kind === draft.kind &&
        !!saved.selfAssignable === !!draft.selfAssignable &&
        sameIds(saved.permissions, draft.permissions);
    }
    case "move":
      return after.roles[edit.index]?.id === edit.id;
    case "delete":
      return !after.roles.some((r) => r.id === edit.id);
    default:
      return true;
  }
}
// Require an explicit resolution; never drop permissions or existing assignments
// just because the owner selected a different type in the editor.
export function classificationIssue(s: RoleState, draft: Draft, previous?: Role) {
  const kind = kindOf(draft);
  if ((!s.owner || !s.roleKinds) && (kind !== "legacy" || draft.selfAssignable))
    return "Only the owner can classify roles on an updated server.";
  if (previous?.selfAssignable && !draft.selfAssignable &&
      (kind !== previous.kind || draft.permissions.length))
    return "Turn off self-service and save separately before changing type or permissions.";
  if (previous?.channelRules && (kind === "vanity" || draft.selfAssignable))
    return "Remove the channel rules for this role before making it cosmetic or self-service.";
  if (draft.permissions.some((p) => !allowsPermission(kind, p)))
    return "Clear the incompatible permissions below before changing type.";
  if (draft.selfAssignable && !allowsSelf(draft))
    return "Only supplementary roles and badges without permissions can be self-service.";
  if (previous && kind === "membership" && previous.kind !== "membership") {
    const levels = new Set(s.roles.filter((r) => r.kind === "membership").map((r) => r.id));
    const conflicts = s.members.filter((m) =>
      m.roles.includes(previous.id) && m.roles.some((id) => levels.has(id)));
    if (conflicts.length) {
      const names = conflicts.slice(0, 3).map((m) => m.account).join(", ");
      return `Resolve overlapping assignments in Members first. These accounts already have a level: ${names}${conflicts.length > 3 ? ` and ${conflicts.length - 3} more` : ""}.`;
    }
  }
  return "";
}
function manageable(s: RoleState, r: Role) {
  return (
    s.owner ||
    (kindOf(r) === "legacy" && !r.channelRules && !r.permissions.length &&
      s.roles.findIndex((x) => x.id === r.id) > s.rank)
  );
}
export function canEdit(s: RoleState, r: Role) {
  return (
    !fixed(r) &&
    s.access.includes("roles") &&
    manageable(s, r)
  );
}
export function canMove(s: RoleState, from: number, to: number) {
  return (
    from !== to &&
    !!s.roles[from] &&
    !!s.roles[to] &&
    s.roles
      .slice(Math.min(from, to), Math.max(from, to) + 1)
      .every((r) => canEdit(s, r))
  );
}
export function canGrant(s: RoleState, r: Role) {
  return (
    r.id !== "@everyone" &&
    s.access.includes("assign") &&
    manageable(s, r)
  );
}
export function canAssign(s: RoleState, m: Person) {
  return (
    s.access.includes("assign") &&
    m.account !== s.actor &&
    !m.owner &&
    s.roles.filter((r) => m.roles.includes(r.id)).every((r) => canGrant(s, r))
  );
}
function text(s: unknown, n: number) {
  return typeof s === "string" && s.length <= n;
}
function account(s: unknown) {
  return typeof s === "string" && s.length <= 300 && /^@[^:]+:.+$/.test(s);
}
const rightSet = (v: unknown) =>
  Array.isArray(v) &&
  v.every((p) => rights.includes(p)) &&
  new Set(v).size === v.length;
function validOwnership(s: RoleState) {
  const o = s.ownership;
  if (o === undefined) return true; // Earlier bridges have no transfer workflow.
  const domain = s.actor.slice(s.actor.indexOf(":"));
  const local = (id: string) =>
    account(id) && label(id, 300) && id.slice(id.indexOf(":")) === domain;
  if (
    !o ||
    !s.initialized ||
    s.canSetup ||
    !local(o.owner) ||
    s.owner !== (s.actor === o.owner) ||
    typeof o.canRecover !== "boolean" ||
    (s.owner && o.canRecover) ||
    !Array.isArray(o.candidates)
  )
    return false;
  const { pending, candidates } = o;
  if (
    pending !== null &&
    (!pending ||
      !local(pending.proposer) ||
      !local(pending.recipient) ||
      pending.recipient === o.owner ||
      pending.recipient === pending.proposer ||
      !Number.isSafeInteger(pending.expires) ||
      pending.expires <= 0 ||
      pending.expires > 8.64e15)
  )
    return false;
  const enrolled = new Set(s.members.map((m) => m.account));
  if (
    s.access.includes("directory") &&
    (enrolled.size !== s.members.length ||
      !enrolled.has(o.owner) ||
      s.members.some((m) => m.owner !== (m.account === o.owner)))
  )
    return false;
  if (!s.owner && !o.canRecover)
    return pending?.recipient === s.actor && !candidates.length;
  return (
    new Set(candidates).size === candidates.length &&
    candidates.every(
      (id) =>
        local(id) &&
        id !== s.actor &&
        id !== o.owner &&
        (!s.access.includes("directory") || enrolled.has(id)),
    )
  );
}
function validKind(r: Role, enabled: boolean) {
  if (r.kind === undefined && r.selfAssignable === undefined) return true;
  return (
    enabled &&
    (r.kind === undefined || roleKinds.includes(r.kind)) &&
    (r.selfAssignable === undefined || typeof r.selfAssignable === "boolean") &&
    (!fixed(r) || kindOf(r) === "legacy") &&
    (!r.selfAssignable || allowsSelf(r, r.channelRules)) &&
    !(r.kind === "vanity" && r.channelRules) &&
    r.permissions.every((p) => allowsPermission(kindOf(r), p))
  );
}
export function validSnapshot(data: unknown): data is RoleState {
  if (!data || typeof data !== "object") return false;
  const s = data as RoleState;
  if (
    !account(s.actor) ||
    (s.roleKinds !== undefined && typeof s.roleKinds !== "boolean") ||
    (s.enrolled !== undefined && typeof s.enrolled !== "boolean") ||
    !Number.isSafeInteger(s.revision) ||
    s.revision < 0 ||
    !rightSet(s.access) ||
    ![s.owner, s.canSetup, s.initialized].every(
      (b) => typeof b === "boolean",
    ) ||
    !Array.isArray(s.roles) ||
    s.roles.length < 4 ||
    s.roles.length > 68
  )
    return false;
  if (
    !s.roles.every(
      (r) =>
        r &&
        typeof r.id === "string" &&
        (fixed(r) || /^[a-f0-9]{24}$/.test(r.id)) &&
        text(r.name, 36) &&
        text(r.icon, 8) &&
        typeof r.separate === "boolean" &&
        (r.channelRules === undefined || typeof r.channelRules === "boolean") &&
        typeof r.color === "string" &&
        /^#[a-f0-9]{6}$/i.test(r.color) &&
        rightSet(r.permissions) &&
        validKind(r, s.roleKinds === true),
    )
  )
    return false;
  const ids = new Set(s.roles.map((r) => r.id));
  if (
    ids.size !== s.roles.length ||
    !starters.every((id, i) => {
      const r = s.roles[s.roles.length - 4 + i];
      return r.id === id && r.name === id && !r.permissions.length;
    })
  )
    return false;
  const levels = new Set(s.roles.filter((r) => r.kind === "membership").map((r) => r.id));
  function assignments(list: unknown) {
    return (
      Array.isArray(list) &&
      new Set(list).size === list.length &&
      list.every((id) => id !== "@everyone" && ids.has(id)) &&
      list.filter((id) => levels.has(id)).length <= 1
    );
  }
  if (!assignments(s.own)) return false;
  const rank = s.owner
    ? -1
    : s.roles.indexOf(rankRole(s.roles, s.own) ?? s.roles[s.roles.length - 1]);
  // Older bridges expose precisely the original four rights to owners.
  // Never infer creation grants from that older owner response.
  const legacyOwner =
    s.owner &&
    s.access.length === 4 &&
    !s.roles.some((r) =>
      r.permissions.some((p) => p === "missions" || p === "organizations"),
    );
  const actual = legacyOwner
    ? rights.filter((p) => p !== "missions" && p !== "organizations")
    : s.owner
      ? rights
      : effective(s.roles, s.own);
  return (
    s.rank === rank &&
    actual.length === s.access.length &&
    actual.every((p) => s.access.includes(p)) &&
    Array.isArray(s.members) &&
    (!s.members.length || s.access.includes("directory")) &&
    s.members.every(
      (m) =>
        m &&
        account(m.account) &&
        typeof m.owner === "boolean" &&
        assignments(m.roles),
    ) &&
    validOwnership(s) &&
    Array.isArray(s.audit) &&
    s.audit.length <= 100 &&
    (!s.audit.length || s.access.includes("audit")) &&
    s.audit.every(
      (a) =>
        a &&
        account(a.actor) &&
        text(a.op, 20) &&
        text(a.detail, 6500) &&
        Number.isSafeInteger(a.revision) &&
        Number.isSafeInteger(a.at),
    )
  );
}
export type ServerMember = {
  account: string;
  display: string;
  rank: string;
  icon: string;
  color: string;
  order: number;
};
export type ServerRoster = {
  actor: string;
  scope: "server" | "community" | "self";
  members: ServerMember[];
};
export type CreationAccess = {
  actor: string;
  initialized: boolean;
  missions: boolean;
  organizations: boolean;
};
export function validCreation(value: unknown): value is CreationAccess {
  const v = value as CreationAccess;
  return (
    !!v &&
    account(v.actor) &&
    [v.initialized, v.missions, v.organizations].every(
      (x) => typeof x === "boolean",
    ) &&
    (v.initialized || (!v.missions && !v.organizations))
  );
}
function label(value: unknown, size: number) {
  return (
    typeof value === "string" &&
    value.length <= size &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}
export function validRoster(value: unknown): value is ServerRoster {
  const v = value as ServerRoster;
  if (
    !v ||
    !account(v.actor) ||
    !["self", "community", "server"].includes(v.scope) ||
    !Array.isArray(v.members)
  )
    return false;
  const accounts = new Set<string>();
  const domain = v.actor.slice(v.actor.indexOf(":"));
  for (const m of v.members) {
    if (
      !m ||
      !account(m.account) ||
      accounts.has(m.account) ||
      m.account.slice(m.account.indexOf(":")) !== domain ||
      !label(m.display, 160) ||
      !label(m.icon, 8) ||
      !label(m.rank, 36) ||
      !m.rank.trim() ||
      typeof m.color !== "string" ||
      !/^#[a-f0-9]{6}$/i.test(m.color) ||
      !Number.isInteger(m.order) ||
      m.order < -1 ||
      m.order > 67
    )
      return false;
    accounts.add(m.account);
  }
  return accounts.has(v.actor) && (v.scope !== "self" || accounts.size === 1);
}
