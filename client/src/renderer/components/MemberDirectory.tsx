import { useState, useEffect, type ReactNode } from "react";
import { registration, type RegistrationServer } from "../matrix/registration";
import { channelRole } from "../matrix/layoutEdit";
import {
  canAssign,
  fixed,
  groupFor,
  rankRole,
  type Person,
  type RoleState,
  type ServerRoster,
} from "../matrix/communityRoles";

export type DirectoryProps = {
  state: RoleState;
  roster?: ServerRoster | null;
  search: string;
  filter: (text: string) => void;
  disabled: boolean;
  add: (account: string) => void;
  edit: (member: Person) => void;
};

export function DirectoryList({
  state,
  roster,
  search,
  filter,
  disabled,
  add,
  edit,
}: DirectoryProps) {
  const { actor, owner, roles, members } = state;
  // Only a server-wide owner response can introduce additional rows. The role
  // directory, not a rank string or display name, determines enrollment.
  const active =
    owner && roster?.scope === "server" && roster.actor === actor ? roster.members : undefined;
  const enrolled = new Map(members.map((m) => [m.account, m]));
  const accounts = new Map(active?.map((row) => [row.account, row.display]));
  const pending = active?.filter((m) => !enrolled.has(m.account) && m.account !== actor) ?? [];
  const q = search.trim().toLowerCase();
  const groups = new Map<string, string[]>();
  const hints = new Map<string, string>();
  const other = "Not on active roster";
  const outside = "Not in community";
  for (const id of new Set([...accounts.keys(), ...enrolled.keys()])) {
    const person = enrolled.get(id);
    const assigned = roles.filter((r) => person?.roles.includes(r.id));
    // Membership can meet a minimum even when that level isn't directly referenced.
    // This is a role hint, not a verdict on @everyone or member-specific View.
    const hint = owner && person && canAssign(state, person) &&
      !assigned.some((r) => channelRole(r) && (r.channelRules || r.kind === "membership"))
      ? (assigned.some(fixed) ? "Starter label · " : "") + "No channel role reported"
      : undefined;
    const label = !person
      ? outside
      : active && !accounts.has(id)
        ? other
        : person.owner
          ? "Community owner"
          : "group:" + groupFor(roles, person.roles);
    const rank = person?.owner
      ? "Community owner"
      : rankRole(roles, person?.roles ?? [])?.name ?? "Unranked";
    if (
      ![id, accounts.get(id), rank, hint, ...assigned.map((r) => r.name)].some((s) =>
        s?.toLowerCase().includes(q),
      )
    )
      continue;
    if (hint) hints.set(id, hint);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(id);
  }
  const order = new Set([
    "Community owner",
    ...roles.filter((r) => r.separate).map((r) => "group:" + r.name),
    "group:Members",
    outside,
    other,
  ]);
  return (
    <>
      <div className="rk-sub">
        <div>
          <h3>{active ? "Server members" : "Member directory"}</h3>
          {active && (
            <small>
              {active.length} active accounts · {pending.length} not in community
            </small>
          )}
        </div>
        <input
          aria-label="Search members"
          placeholder="Find a name, account or role"
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
      </div>
      {hints.size > 0 && (
        <p className="rk-access">
          Starter labels don’t grant channel access. Default and individual rules still apply.
          Use Edit roles to choose a named role
          {roles.some((r) => r.kind === "membership") && " or membership level"} and review the change.
        </p>
      )}
      {owner && !active && (
        <p role="status">
          {roster === undefined
            ? "Loading active accounts…"
            : "Active accounts unavailable. Showing the community directory only. Refresh to retry."}
        </p>
      )}
      {(!owner || roster !== undefined) && !groups.size && <p>No matching members.</p>}
      {[...order]
        .filter((label) => groups.has(label))
        .map((label) => (
          <section key={label}>
            <h4>
              {label.replace(/^group:/, "")} · {groups.get(label)!.length}
            </h4>
            {groups.get(label)!.map((id) => {
              const person = enrolled.get(id);
              const display = accounts.get(id);
              const rank = person && rankRole(roles, person.roles);
              const assigned = roles.filter((r) => person?.roles.includes(r.id));
              return (
                <div className="rk-person" key={id}>
                  <div>
                    <strong>
                      <bdi>{display || id}</bdi>
                    </strong>
                    {display && (
                      <small>
                        <bdi>{id}</bdi>
                      </small>
                    )}
                    {state.roleKinds && person && !person.owner && (
                      <small className="rk-rank">Rank: <bdi>{rank?.name ?? "Unranked"}</bdi></small>
                    )}
                    <div className="rk-actions">
                      {assigned.map((r) => (
                        <span className="rk-chip" key={r.id}>
                          <i style={{ backgroundColor: r.color }} />
                          <bdi>{[r.icon, r.name].filter(Boolean).join(" ")}</bdi>
                        </span>
                      ))}
                      {!assigned.length && !person?.owner && (!state.roleKinds || !person) && (
                        <small>Unranked</small>
                      )}
                    </div>
                    {hints.has(id) && <small className="rk-rank">{hints.get(id)}</small>}
                  </div>
                  {id === actor ? (
                    <small>You</small>
                  ) : person ? (
                    canAssign(state, person) ? (
                      <button
                        disabled={disabled}
                        className={hints.has(id) ? "rk-primary" : undefined}
                        aria-label={`Edit roles for ${id}`}
                        onClick={() => edit(person)}
                      >
                        Edit roles
                      </button>
                    ) : (
                      <small>Protected</small>
                    )
                  ) : (
                    <button
                      className="rk-primary"
                      disabled={disabled}
                      aria-label={`Add to community: ${id}`}
                      onClick={() => add(id)}
                    >
                      Add to community
                    </button>
                  )}
                </div>
              );
            })}
          </section>
        ))}
    </>
  );
}

// This read never enrolls an account. Retain the directory-only flow if
// the matching server roster is unsupported or temporarily unavailable.
export function MemberDirectory({
  server,
  manual,
  hasDraft,
  ...props
}: Omit<DirectoryProps, "roster"> & {
  server: RegistrationServer;
  manual: ReactNode;
  hasDraft: boolean;
}) {
  const { state } = props;
  const [result, setResult] = useState<{
    server: RegistrationServer;
    state: RoleState;
    list: ServerRoster | null;
  }>();
  useEffect(() => {
    if (!state.owner) return;
    const ctl = new AbortController();
    registration(server, { action: "serverRoster" }, ctl.signal).then(
      (list) => {
        if (!ctl.signal.aborted)
          setResult({
            server,
            state,
            list: list.actor === state.actor && list.scope === "server" ? list : null,
          });
      },
      () => {
        if (!ctl.signal.aborted) setResult({ server, state, list: null });
      },
    );
    return () => ctl.abort();
  }, [server, state]);
  const list = result?.server === server && result.state === state ? result.list : undefined;
  return (
    <section className="rk-wide rk-stack rk-directory" aria-label="Member management">
      {state.owner && (hasDraft || list === null) && manual}
      <DirectoryList {...props} roster={list} />
    </section>
  );
}
