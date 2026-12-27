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
export type Draft = {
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
  | { op: "set"; account: string; roles: string[] };
export const fixed = (r: Role) => starters.includes(r.id);
export function effective(roles: Role[], ids: string[]) {
  const result = new Set(
    roles.filter((r) => ids.includes(r.id)).flatMap((r) => r.permissions),
  );
  if (result.has("assign")) result.add("directory");
  return Array.from(result);
}
export function groupFor(roles: Role[], ids: string[]) {
  return roles.find((r) => r.separate && ids.includes(r.id))?.name ?? "Members";
}
export function canEdit(s: RoleState, r: Role) {
  return (
    !fixed(r) &&
    s.access.includes("roles") &&
    (s.owner ||
      (!r.channelRules &&
        !r.permissions.length &&
        s.roles.findIndex((x) => x.id === r.id) > s.rank))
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
    (s.owner ||
      (!r.channelRules &&
        !r.permissions.length &&
        s.roles.findIndex((x) => x.id === r.id) > s.rank))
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
export function validSnapshot(data: unknown): data is RoleState {
  if (!data || typeof data !== "object") return false;
  const s = data as RoleState;
  if (
    !account(s.actor) ||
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
        rightSet(r.permissions),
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
  function assignments(list: unknown) {
    return (
      Array.isArray(list) &&
      new Set(list).size === list.length &&
      list.every((id) => id !== "@everyone" && ids.has(id))
    );
  }
  if (!assignments(s.own)) return false;
  const rank = s.owner
    ? -1
    : s.roles.findIndex((r) => s.own.includes(r.id) || r.id === "@everyone");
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
