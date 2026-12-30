import { useState } from "react";
import type { RoleState } from "../matrix/communityRoles";
import type { Category, LayoutChannel, LayoutState, Rules } from "../matrix/layoutTypes";
import { channelRole, previewServer, setRule } from "../matrix/layoutEdit";
import { ViewRequirements } from "./ViewRequirements";

type AccessProps = {
  state: LayoutState;
  roles: RoleState;
  category: Category;
  channel?: LayoutChannel;
  locked: boolean;
  draft: boolean;
  change: (rules: Rules) => void;
  copy: () => void;
};

const everyone = "@everyone";
const view = (rules: Rules, id: string) => (Object.hasOwn(rules, id) ? rules[id].view : undefined);

// Show the aggregate View policy, not Matrix membership. An allow on one
// independent channel cannot override a denial on its category (or vice versa).
export function ViewAccess({
  state,
  roles,
  category,
  channel,
  locked,
  draft,
  change,
  copy,
}: AccessProps) {
  const [adding, setAdding] = useState(false);
  const [query, search] = useState("");
  const room = channel ?? category;
  const independent = channel && !channel.synced;
  const rules = independent ? channel.rules : category.rules;
  const scoped = { ...state, categories: [{ ...category, channels: channel ? [channel] : [] }] };
  // Avoid rescanning the member directory for every row of a large roster.
  const members = new Map(roles.members.map((m) => [m.account, m]));
  const check = (id: string) => {
    const member = members.get(id);
    return previewServer(scoped, { ...roles, members: member ? [member] : [] }, id);
  };
  const defaults = check(everyone);
  if (!defaults || locked) return <p>Check the latest permissions before editing access.</p>;
  const general = defaults[defaults.length - 1];
  const archived = general.archived || defaults[0].archived;
  const access = state.channelAccess;
  const listed = access?.published.includes(room.id) && access.published.includes(category.id);
  const kind = channel ? "channel" : "category";
  // An unmet requirement can hide the room without changing the @everyone ACL.
  const localDefault = view(rules, everyone) ?? true;
  const subjects = roles.roles.filter(channelRole);
  const choices = new Map(subjects.map((r) => [r.id, r.name]));
  for (const m of roles.members) if (m.account !== state.actor) choices.set(m.account, m.account);
  const ids = new Set([...Object.keys(category.rules), ...Object.keys(rules)]);
  const exceptions = [...ids].filter(
    (id) => !id.startsWith("!") && id !== everyone &&
      (view(category.rules, id) !== undefined || view(rules, id) !== undefined),
  );
  function row(id: string, name: string) {
    const path = check(id);
    const current = path?.at(-1);
    const direct = view(rules, id);
    const parent = path?.[0].rights.view;
    const status = !current
      ? "Unknown rule"
      : current.visible
        ? "Allowed"
        : independent && !parent
          ? "Category blocks"
          : independent
            ? "Channel blocks"
            : "Denied";
    const ownRule = direct !== undefined && !channel?.synced;
    return { id, name, status, ownRule, allowed: current?.visible };
  }
  const entries = exceptions.map((id) => row(id, choices.get(id) ?? id));
  const byRole = entries.filter((e) => !e.id.startsWith("@"));
  // A higher membership can qualify without an explicit ACL entry of its own.
  if ([...ids].some(id => id.startsWith("!"))) {
    for (const role of subjects) {
      if (exceptions.includes(role.id)) continue;
      const result = row(role.id, role.name);
      if (result.allowed) byRole.push(result);
    }
  }
  const individual = entries.filter((e) => e.id.startsWith("@"));
  const roster = roles.members
    .filter((m) => m.account !== state.actor)
    .map((m) => row(m.account, m.account));
  const count = roster.filter((m) => m.allowed).length;
  const matches = adding
    ? [...choices].filter(([id, name]) =>
        `${name} ${id}`.toLowerCase().includes(query.trim().toLowerCase()),
      )
    : [];
  function togglePicker() {
    setAdding(!adding);
    search("");
  }
  function renderEntry({ id, name, status, allowed, ownRule }: ReturnType<typeof row>) {
    const role = subjects.find((r) => r.id === id);
    return (
      <li key={id}>
        <span
          className="le-dot"
          style={role ? { backgroundColor: role.color } : undefined}
          aria-hidden="true"
        />
        <span className="le-person">
          <bdi title={id}>{name}</bdi>
          <small>
            {role ? "Role" : choices.has(id) ? "Member" : "Check in Advanced"}
            {!ownRule && (view(category.rules, id) !== undefined ? " · From category" : " · Meets requirements")}
          </small>
        </span>
        <span data-decision={allowed === undefined ? undefined : allowed ? "Allow" : "Deny"}>
          {allowed && "✓ "}
          {status}
        </span>
        {ownRule && choices.has(id) && (
          <button
            type="button"
            aria-label={`Reset View for ${name}`}
            title="Remove this View override and inherit instead"
            onClick={() => change(setRule(rules, id, "view", undefined))}
          >
            Reset
          </button>
        )}
      </li>
    );
  }
  return (
    <section aria-label="Who can view" className="le-access">
      <div className="le-heading">
        <strong>
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <rect x="4" y="10" width="16" height="11" rx="3" />
            <path d={general.visible ? "M7 10V7a5 5 0 019.7-1.7" : "M7 10V7a5 5 0 0110 0v3"} />
          </svg>
          {archived ? "Archived" : `${general.visible ? "Public" : "Private"} ${kind}`}
        </strong>
        <span>
          {archived
            ? "Not listed"
            : !access
              ? "Listing unavailable"
              : listed
                ? "Listed"
                : "Invite-only"}
        </span>
        {draft && <span>Draft</span>}
      </div>
      {channel?.synced && (
        <div className="le-sync">
          <p>
            Inherits access from <bdi>{category.name}</bdi>. To edit only this channel:
          </p>
          <button type="button" onClick={copy}>
            Make independent copy
          </button>
        </div>
      )}
      <ViewRequirements roles={roles} rules={rules} parent={independent ? category.rules : undefined}
        readOnly={archived || !!channel?.synced} change={change} />
      {archived ? (
        <p>Archived rooms are hidden. See Advanced permissions for rules kept on restore.</p>
      ) : (
        <>
          <p>
            {listed
              ? "Members with View can find this under Browse channels or in a supported sidebar."
              : access
                ? "Not in the sidebar for new members. To list it, use Channels → List by permissions."
                : "Listings require a server update."}
          </p>
          {independent && (
            <p>
              Independent rules · To discover this channel, members need View here and in{" "}
              <bdi>{category.name}</bdi>.
            </p>
          )}
          <div className="le-audience">
            <h4>Roles with access</h4>
            <ul>
              {general.visible && (
                <li>
                  <span className="le-dot" />
                  <strong className="le-person">@everyone</strong>
                  <span data-decision="Allow">✓ Allowed by default</span>
                </li>
              )}
              {byRole.filter((e) => e.allowed).map(renderEntry)}
            </ul>
            {!general.visible && !byRole.some((e) => e.allowed) && (
              <p>No single role grants View. Check member access below.</p>
            )}
            {byRole.some((e) => !e.allowed) && (
              <>
                <h4>Restricted roles</h4>
                <ul>{byRole.filter((e) => !e.allowed).map(renderEntry)}</ul>
              </>
            )}
            {individual.length > 0 && (
              <>
                <h4>Member exceptions</h4>
                <ul>{individual.map(renderEntry)}</ul>
              </>
            )}
            {!channel?.synced && (
              <button
                className="le-add"
                aria-label={adding ? "Cancel" : "Add role or member"}
                type="button"
                aria-expanded={adding}
                onClick={togglePicker}
              >
                {adding ? "Cancel" : "Add role or member"}
              </button>
            )}
            {!channel?.synced && adding && (
              <div className="le-picker">
                <p>
                  {general.visible
                    ? "@everyone still has View. Use Make private to restrict the default."
                    : "Allow View for a role or member. Other permissions won’t change."}
                </p>
                <input
                  type="search"
                  autoFocus
                  placeholder="Search roles or member IDs"
                  aria-label="Search roles or member IDs"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {!matches.length && (
                  <small>
                    {choices.size
                      ? "No matches"
                      : "Create a custom role in Community roles or add members under Role assignments."}
                  </small>
                )}
                <ul>
                  {matches.map(([id, name]) => {
                    const direct = view(rules, id);
                    const blocked = independent && !check(id)?.[0].rights.view;
                    const role = subjects.find((r) => r.id === id);
                    return (
                      <li key={id}>
                        <span className="le-person">
                          <bdi>{name}</bdi>
                          <small>
                            {role ? `Role · ${id}` : "Member"}
                            {blocked
                              ? " · Needs category View too"
                              : direct === false
                                ? " · Replaces Deny"
                                : ""}
                          </small>
                        </span>
                        <button
                          type="button"
                          aria-label={`Allow View for ${name}`}
                          disabled={direct === true}
                          onClick={() => {
                            change(setRule(rules, id, "view", true));
                            togglePicker();
                          }}
                        >
                          {direct === true ? "Already allowed here" : "Allow View"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
          <div className="le-default">
            <div className="le-person">
              <h4>Default access</h4>@everyone{independent ? " · This channel" : ""}
            </div>
            <span data-decision={localDefault ? "Allow" : "Deny"}>
              {localDefault ? "Allow" : "Deny"}
            </span>
            {!channel?.synced && (
              <button
                type="button"
                onClick={() => change(setRule(rules, everyone, "view", !localDefault))}
              >
                {localDefault ? "Make private" : "Allow @everyone"}
              </button>
            )}
          </div>
          {independent && view(category.rules, everyone) === false && (
            <p>Category default: @everyone denied. Allowing View here alone cannot grant access.</p>
          )}
          <small>
            Reset removes a View rule. Role allows win over denies. Member rules apply last. The
            owner keeps access. {roles.roleKinds && "View requirements still apply to every other member."}
          </small>
          <details className="le-roster">
            <summary>
              Check member access · {count} of {roster.length} allowed
            </summary>
            <p>
              View permission including all roles, excluding the owner. This is not a list of joined
              members.
            </p>
            <ul>
              {roster.map((m) => (
                <li key={m.id}>
                  <bdi className="le-person">{m.name}</bdi>
                  <span data-decision={m.allowed ? "Allow" : "Deny"}>{m.status}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
