import type { RoleState } from "../matrix/communityRoles";
import type { Rules } from "../matrix/layoutTypes";
import {
  channelRole, checkedRequirements, replaceRequirements, requirementSummary,
} from "../matrix/layoutEdit";

type Props = {
  roles: RoleState;
  rules: Rules;
  parent?: Rules;
  readOnly: boolean;
  change: (rules: Rules) => void;
};

export function ViewRequirements({ roles, rules, parent, readOnly, change }: Props) {
  if (!roles.owner || !roles.roleKinds) return null;
  const required = checkedRequirements(rules, roles);
  if (!required || (parent && !checkedRequirements(parent, roles)))
    return <p role="alert">Invalid View requirements. Refresh roles and channels before editing.</p>;
  const eligible = roles.roles.filter(channelRole);
  const levels = eligible.filter(r => r.kind === "membership");
  const groups = eligible.filter(r => r.kind === "supplementary");
  const labels = new Map(eligible.map(r => [r.id, r.name]));
  const inherited = parent && requirementSummary(parent, labels);
  const summary = requirementSummary(rules, labels);
  const { minimum, extras, mode } = required;
  const denied = rules["@everyone"]?.view === false || parent?.["@everyone"]?.view === false;
  if (readOnly && !summary && !inherited) return null;
  return (
    <div className="le-requirements">
      {inherited && <p>Category also requires · <bdi>{inherited}</bdi></p>}
      {denied && (
        <p className="le-warning">
          @everyone is denied View{parent?.["@everyone"]?.view === false ? " on the category" : ""}.
          Meeting requirements alone cannot open it. A separate View allow is still needed.
        </p>
      )}
      {readOnly ? (
        <p>View requirements · <bdi>{summary || "None"}</bdi></p>
      ) : (
        <details>
          <summary>View requirements · <bdi>{summary || "None"}</bdi></summary>
          <p>Members need View and must meet every requirement. Role and member allows cannot
            bypass them. Only the community owner is exempt.</p>
          <label>
            Minimum membership
            <select aria-label="Minimum membership" value={minimum}
              onChange={e => change(replaceRequirements(rules, { ...required, minimum: e.target.value }))}>
              <option value="">No minimum</option>
              {levels.map(r => <option key={r.id} value={r.id}>{r.name} or higher</option>)}
            </select>
          </label>
          <small>{levels.length ? "Membership levels are ordered highest first in Community roles." :
            "Create a membership level in Community roles to set a minimum."}</small>
          <label>
            Supplementary roles
            <select aria-label="Supplementary roles" value={mode} disabled={!extras.length}
              onChange={e => change(replaceRequirements(rules, {
                ...required, mode: e.target.value === "all" ? "all" : "any",
              }))}>
              <option value="any">ANY selected role</option>
              <option value="all">ALL selected roles</option>
            </select>
          </label>
          <small>{groups.length ? "Select roles below, or leave all unchecked for no extra requirement." :
            "Add a supplementary role in Community roles. Self-assignable roles cannot restrict access."}</small>
          <div className="le-extra-list">
            {groups.map(r => (
              <label key={r.id}>
                <input type="checkbox" checked={extras.includes(r.id)} onChange={e =>
                  change(replaceRequirements(rules, {
                    ...required,
                    extras: e.target.checked ? [...extras, r.id] : extras.filter(id => id !== r.id),
                  }))} />
                <bdi>{r.name}</bdi>
              </label>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
