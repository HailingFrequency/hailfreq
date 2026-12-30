import {
  allowsSelf,
  canGrant,
  roleKinds,
  type RoleKind,
  effective,
  fixed,
  kindOf,
  rankRole,
  replaceMembership,
  permissions,
  selfChoices,
  selfEdit,
  type Draft,
  type Role,
  type RoleState,
} from "../matrix/communityRoles";
import { channelRole } from "../matrix/layoutEdit";

export function display(r: Draft) {
  return [r.icon, r.name].filter(Boolean).join(" ");
}
export function Chip({ role }: { role: Draft }) {
  return (
    <span className="rk-chip">
      <i style={{ background: role.color }} />
      <bdi>{display(role) || "New role"}</bdi>
    </span>
  );
}
export function mark<T>(current: T[], item: T) {
  return current.includes(item)
    ? current.filter((t) => t !== item)
    : [...current, item];
}
function roleDelta(roles: Role[], before: string[], after: string[]) {
  return roles
    .filter((r) => before.includes(r.id) !== after.includes(r.id))
    .map((r) => {
      const grants = effective(roles, [r.id]).map((p) => permissions[p][0]);
      return `${after.includes(r.id) ? "Add" : "Remove"} ${r.name}${grants.length ? ` (${grants.join(", ")})` : ""}`;
    })
    .join(" · ");
}

export function assignmentSummary(state: RoleState, before: string[], after: string[]) {
  const { roles } = state;
  const changes = roleDelta(roles, before, after);
  if (!state.roleKinds) return changes;
  const from = rankRole(roles, before)?.name ?? "Unranked";
  const to = rankRole(roles, after)?.name ?? "Unranked";
  const access = effective(roles, after).map((p) => permissions[p][0]);
  return [
    changes,
    `Rank: ${from === to ? to : `${from} → ${to}`}`,
    `Resulting permissions: ${access.join(", ") || "None"}`,
  ].join("\n");
}

export const typeNames = {
  legacy: "Legacy",
  membership: "Membership",
  supplementary: "Supplementary",
  vanity: "Vanity",
};
const help = {
  legacy: "Keeps existing behavior. Can set rank when no membership level is assigned.",
  membership: "One level per member. Sets rank ahead of legacy roles. Higher levels do not inherit lower permissions.",
  supplementary: "Add as many as needed. Can grant channel access or creation rights, never rank or administration.",
  vanity: "A display badge only. Never changes rank, permissions or channel access.",
};
export function RoleType({ role }: { role: Role }) {
  return (
    <section className="rk-access">
      <h4>{typeNames[kindOf(role)]}{role.selfAssignable && " · My roles"}</h4>
      <p>{role.selfAssignable
        ? "Members can choose or remove this role themselves. It grants no access."
        : help[kindOf(role)]}</p>
    </section>
  );
}
export function RoleClassification({ draft, previous, change, issue }: {
  draft: Draft;
  previous?: Role;
  change: (draft: Draft) => void;
  issue: string;
}) {
  const kind = kindOf(draft);
  return (
    <section className="rk-access rk-classification">
      <label>
        Role type
        <select aria-label="Role type" value={kind} onChange={(e) => {
          const next = e.target.value as RoleKind;
          change({ ...draft, kind: next, selfAssignable: !!draft.selfAssignable &&
            (next === "vanity" || next === "supplementary") });
        }}>
          {roleKinds.map((k) => <option key={k} value={k}>{typeNames[k]}</option>)}
        </select>
      </label>
      <p>{help[kind]}</p>
      {(kind === "supplementary" || kind === "vanity") && (
        <label>
          <input
            type="checkbox"
            aria-label="Let members choose this role"
            checked={!!draft.selfAssignable}
            disabled={!allowsSelf(draft, previous?.channelRules)}
            onChange={(e) => change({ ...draft, selfAssignable: e.target.checked })}
          />{" "}
          Let members choose this role
          <small>Shown in My roles. Requires no community permissions or channel rules.</small>
        </label>
      )}
      {previous?.selfAssignable && !draft.selfAssignable && (
        <p>Members must remove their self-picked assignments before self-service can be turned off.</p>
      )}
      {issue && <p role="alert">{issue}</p>}
    </section>
  );
}

export function roleSummary(state: RoleState, draft: Draft, previous?: Role) {
  const before = previous && typeNames[kindOf(previous)];
  const after = typeNames[kindOf(draft)];
  const holders = previous ? state.members.filter((m) => m.roles.includes(previous.id)) : [];
  const role = { ...draft, id: previous?.id ?? "new" };
  const resulting = effective([role], [role.id]);
  const removed = previous ? effective([previous], [previous.id])
    .filter((p) => !resulting.includes(p)).map((p) => permissions[p][0]) : [];
  const grants = resulting.map((p) => permissions[p][0]).join(", ");
  return [
    before && before !== after ? `${before} → ${after}.` : `${after}.`,
    removed.length ? `Remove ${removed.join(", ")} from this role.` : "",
    draft.selfAssignable ? "Members can opt in via My roles. No access granted."
      : `${previous?.selfAssignable ? "Remove from My roles. " : ""}${grants || "No community permissions"}.`,
    previous ? `Current assignments kept: ${holders.length}.` : "No one is assigned automatically.",
    before && before !== after && holders.length ? "Rank and delegated authority may change." : "",
    previous?.channelRules ? "This role is used in channel rules. Review access before saving." : "",
  ].filter(Boolean).join("\n");
}

type Picks = {
  selected: string[];
  change: (ids: string[]) => void;
  disabled: boolean;
};
function AssignmentHint({ role }: { role: Role }) {
  if (fixed(role)) return role.id === "@everyone" ? null : <small>Starter label only</small>;
  if (!channelRole(role)) return null;
  const hint = [
    role.channelRules && "Used in channel rules",
    ...effective([role], [role.id]).map((p) => permissions[p][0]),
  ].filter(Boolean).join(" · ");
  return hint ? <small>{hint}</small> : null;
}

function Checks({ roles, selected, change, disabled, manager }: Picks & {
  roles: Role[];
  manager?: RoleState;
}) {
  return (
    <div className="rk-picks">
      {roles.map((r) => (
        <label key={r.id}>
          <input
            type="checkbox"
            aria-label={r.name}
            checked={selected.includes(r.id) || r.id === "@everyone"}
            disabled={disabled || (!!manager && !canGrant(manager, r))}
            onChange={() => change(mark(selected, r.id))}
          />
          <Chip role={r} />
          {manager?.owner && <AssignmentHint role={r} />}
        </label>
      ))}
    </div>
  );
}

export function MemberPicks({ state, selected, change, disabled }: Picks & { state: RoleState }) {
  const { roles } = state;
  const checks = (list: Role[]) => (
    <Checks roles={list} manager={state} selected={selected} change={change} disabled={disabled} />
  );
  const setup = state.owner && !roles.some(channelRole) && (
    <p className="rk-access">
      No channel roles yet. Cancel, then open Roles → Create role. Leave community permissions
      off for channel-only access. Set View in Permissions on servers with channel settings.
    </p>
  );
  if (!state.roleKinds) return <>{setup}{checks(roles)}</>;
  const levels = roles.filter((r) => r.kind === "membership");
  const current = levels.find((r) => selected.includes(r.id));
  const groups: [string, Role[]][] = [
    ["Supplementary roles", roles.filter((r) => r.kind === "supplementary")],
    ["Vanity badges", roles.filter((r) => r.kind === "vanity")],
    ["Legacy roles", roles.filter((r) => !fixed(r) && kindOf(r) === "legacy")],
    ["Starter labels & baseline", roles.filter(fixed)],
  ];
  return (
    <>
      {setup}
      <div className="rk-access rk-level">
        {!!levels.length && (
          <label>
            Membership level
            <select
              aria-label="Membership level"
              value={current?.id ?? ""}
              disabled={disabled || !state.owner}
              onChange={(e) => change(replaceMembership(roles, selected, e.target.value))}
            >
              <option value="">No membership level</option>
              {levels.map((r) => <option key={r.id} value={r.id}>{display(r)}</option>)}
            </select>
          </label>
        )}
        <div>
          <h4>Resulting rank</h4>
          <bdi>{rankRole(roles, selected)?.name ?? "Unranked"}</bdi>
          {state.owner && current && <AssignmentHint role={current} />}
        </div>
        <p>{levels.length > 0 && "Levels are listed highest first. Changing level keeps all other roles. "}
          Without a level, the highest legacy role or starter label sets rank.</p>
      </div>
      {groups.map(([label, list]) => !!list.length && (
        <section key={label}>
          <h4>{label}</h4>
          {checks(list)}
        </section>
      ))}
    </>
  );
}

export function MyRoles({
  state, draft, disabled, change, cancel, review,
}: {
  state: RoleState;
  draft?: string[];
  disabled: boolean;
  change: (ids: string[]) => void;
  cancel: () => void;
  review: (edit: { op: "self"; roles: string[] }, summary: string) => void;
}) {
  const choices = selfChoices(state);
  const saved = choices.filter((r) => state.own.includes(r.id)).map((r) => r.id);
  const selected = draft ?? saved;
  const edit = selfEdit(state, selected);
  return (
    <section className="rk-wide rk-stack rk-assignment" aria-label="My roles">
      <div>
        <h3>My roles</h3>
        <p>Choose what you’d like to show beside your name in the member directory.
          These choices don’t change your rank, permissions or channel access.</p>
      </div>
      {!choices.length ? (
        <p className="rk-access">No optional roles yet. The community owner can offer interests and badges here.</p>
      ) : (
        <>
          {(["supplementary", "vanity"] as const).map((kind) => {
            const roles = choices.filter((r) => r.kind === kind);
            return !!roles.length && (
              <section key={kind}>
                <h4>{kind === "vanity" ? "Badges" : "Interests"}</h4>
                <Checks roles={roles} selected={selected} disabled={disabled}
                  change={change} />
              </section>
            );
          })}
          <footer className="rk-actions rk-bottom">
            <small>{selected.length} selected</small>
            {draft && <button onClick={cancel}>Cancel</button>}
            <button className="rk-primary" disabled={disabled || !edit}
              onClick={() => edit && review(edit, roleDelta(choices, saved, selected))}>
              Review changes
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
