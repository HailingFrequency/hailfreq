import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  registration,
  RegistrationError,
  type RegistrationServer,
} from "../matrix/registration";
import {
  permissions,
  rights,
  allowsPermission,
  classificationIssue,
  kindOf,
  canMove,
  canEdit,
  canAssign,
  roleChangeConfirmed,
  selfEdit,
  effective,
  fixed,
  type RoleState,
  type Edit,
  type Draft,
  type Person,
  type Right,
} from "../matrix/communityRoles";
import {
  Chip, display, mark, MemberPicks, MyRoles, assignmentSummary,
  RoleClassification, RoleType, roleSummary, typeNames,
} from "./RoleFields";
import type { LayoutState } from "../matrix/layoutTypes";
import { impact as assignmentImpact, MembershipImpact } from "./MembershipImpact";
import { MemberDirectory } from "./MemberDirectory";
import "./communityRoles.css";

const colors = [
  "#7DD3FC",
  "#5EEAD4",
  "#84CC16",
  "#FFBF69",
  "#FA818F",
  "#D29EFF",
  "#BFC9DD",
];
const newRole = (): Draft => ({
  name: "",
  icon: "",
  color: colors[0],
  separate: false,
  permissions: [],
});
const labels: Record<string, string> = {
  initialize: "Owner selected",
  proposeOwner: "Ownership transfer proposed",
  recoverOwner: "Ownership recovery proposed",
  acceptOwner: "Ownership accepted",
  cancelOwner: "Ownership proposal canceled",
  expireOwner: "Ownership proposal expired",
  add: "Member added",
  create: "Role created",
  move: "Role moved",
  update: "Role updated",
  delete: "Role deleted",
  set: "Assignment",
  self: "Personal roles changed",
  invitation: "Invitation accepted",
};
export type RolePage = "Roles" | "My roles" | "Members" | "History" | "Ownership";
type RoleAccess = Pick<RoleState, "actor" | "access" | "ownership" | "roleKinds" | "enrolled"> & {
  initialized?: boolean;
};
export function rolePages(s: RoleAccess): RolePage[] {
  const pages: RolePage[] = ["Roles"];
  if (s.roleKinds && s.enrolled && s.initialized !== false) pages.push("My roles");
  if (s.access.includes("directory")) pages.push("Members");
  if (s.access.includes("audit")) pages.push("History");
  if (s.ownership) pages.push("Ownership");
  return pages;
}
export function roleLanding(s: RoleAccess, start?: RolePage): RolePage {
  if (start && rolePages(s).includes(start)) return start;
  return s.ownership?.pending?.recipient === s.actor ? "Ownership" : "Roles";
}
function Access({ list }: { list: Right[] }) {
  return (
    <div className="rk-facts">
      {rights.map((p) => (
        <span key={p} data-on={list.includes(p)}>
          {list.includes(p) ? "✓" : "—"} {permissions[p][0]}
        </span>
      ))}
    </div>
  );
}
export function PersonalAccess({ state: s }: { state: RoleState }) {
  const assigned = s.roles.filter((r) => s.own.includes(r.id));
  return (
    <section className="rk-access" aria-label="Your access">
      <h4>Your access</h4>
      {s.owner ? (
        <>
          <strong>Granted by Community owner</strong>
          <p>
            Ownership grants these permissions directly, regardless of assigned
            roles.
          </p>
        </>
      ) : (
        <p>
          Inherited: @everyone is automatic for all members. It grants no
          permissions. Your assigned roles combine to give the access below.
        </p>
      )}
      <div className="rk-actions">
        <small>
          {assigned.length ? "Assigned roles" : "No assigned roles"}
        </small>
        {assigned.map((r) => (
          <Chip key={r.id} role={r} />
        ))}
      </div>
      <Access list={s.access} />
    </section>
  );
}
type Review = {
  title: string;
  description: string;
  label: string;
  edit: Edit;
};
const impact =
  "On acceptance, the new owner gets all community permissions, including control of roles and grants. The former owner loses owner access. No roles are granted or removed; existing assignments still apply. Channel rules may change who can use chat and voice. Server administration, Matrix room powers and membership, mission command and radio enrollment do not transfer.";
export function OwnershipPanel({
  state,
  disabled,
  review,
}: {
  state: RoleState;
  disabled: boolean;
  review: (confirmation: Review) => void;
}) {
  const [account, choose] = useState("");
  if (!state.ownership) return null;
  const { owner, pending, candidates, canRecover } = state.ownership;
  const incoming = pending?.recipient === state.actor;
  const recovery = pending ? pending.proposer !== owner : canRecover;
  return (
    <section className="rk-wide rk-stack rk-ownership">
      <h3>
        {recovery
          ? "Recover community ownership"
          : "Transfer community ownership"}
      </h3>
      <div>
        <small>Current community owner</small>
        <strong>
          <bdi>{owner}</bdi>
        </strong>
      </div>
      {canRecover && (
        <p>
          The server confirms that this owner’s account is deactivated. As a
          server administrator you can cancel an outstanding proposal or
          nominate a different member, not yourself. Recovery still requires
          their acceptance.
        </p>
      )}
      <p>{impact}</p>
      <p>
        Role history records the accounts involved. Only the recipient can
        accept, within 24 hours. Check the exact Matrix ID with them before
        proceeding.
      </p>
      {pending ? (
        <>
          <div className="rk-access">
            <h4>{incoming ? "Offered to you" : "Awaiting acceptance"}</h4>
            <strong>
              <bdi>{pending.recipient}</bdi>
            </strong>
            <p>
              {recovery
                ? "Recovery proposed by server administrator"
                : "Proposed by"}{" "}
              <bdi>{pending.proposer}</bdi>
            </p>
            <p>
              Expires {new Date(pending.expires).toLocaleString()} · local time
            </p>
          </div>
          <p>
            {incoming
              ? "Accept only if you intend to take responsibility for this community."
              : "Ask the recipient to open Community roles → Ownership. Refresh to check their decision."}
          </p>
          <div className="rk-actions">
            {incoming && (
              <button
                className="rk-primary"
                disabled={disabled}
                onClick={() =>
                  review({
                    title: `Accept community ownership as ${state.actor}?`,
                    description: `You will replace ${owner} immediately. ${recovery ? `Recovery proposed by server administrator ${pending.proposer}. ` : ""}${impact}`,
                    label: "Accept ownership",
                    edit: { op: "acceptOwner", confirmOwner: owner },
                  })
                }
              >
                Review acceptance
              </button>
            )}
            <button
              disabled={disabled}
              onClick={() =>
                review({
                  title: `${incoming ? "Decline" : "Cancel"} the transfer to ${pending.recipient}?`,
                  description: `${owner} will remain the community owner. A new proposal will be required to transfer ownership.`,
                  label: incoming ? "Confirm decline" : "Confirm cancellation",
                  edit: { op: "cancelOwner" },
                })
              }
            >
              {incoming ? "Decline transfer" : "Cancel transfer"}
            </button>
          </div>
        </>
      ) : (
        (state.owner || canRecover) && (
          <>
            <label>
              New owner
              <select
                aria-label="New owner"
                disabled={disabled || !candidates.length}
                value={account}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">Select an active community member</option>
                {candidates.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            {!candidates.length && (
              <p>
                No eligible members. The recipient must already be in the role
                directory and have an active local account.
              </p>
            )}
            <div className="rk-actions">
              <button
                className="rk-primary"
                disabled={disabled || !candidates.includes(account)}
                onClick={() =>
                  review({
                    title: `${canRecover ? "Propose recovery" : "Propose transfer"} to ${account}?`,
                    description: `${canRecover ? `You confirm recovery for deactivated owner ${owner}.` : `You remain owner until ${account} accepts.`} Only ${account} can accept within 24 hours. ${impact}`,
                    label: canRecover
                      ? "Confirm recovery proposal"
                      : "Propose transfer",
                    edit: canRecover
                      ? { op: "recoverOwner", account, confirmOwner: owner }
                      : { op: "proposeOwner", account },
                  })
                }
              >
                {canRecover ? "Review recovery" : "Review transfer"}
              </button>
            </div>
          </>
        )
      )}
    </section>
  );
}
export function CommunityRoles({
  server,
  close,
  start,
  actor,
}: {
  actor: string;
  server: RegistrationServer;
  start?: RolePage;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const gate = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState<RoleState>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [page, setPage] = useState<RolePage>("Roles");
  const [focused, setFocused] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [member, setMember] = useState<Person>();
  const previewRequest = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<{
    server: RegistrationServer;
    state: RoleState;
    member: Person;
    layout: LayoutState | null;
  }>();
  const [selfDraft, setSelfDraft] = useState<string[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [account, setAccount] = useState("");
  const [confirm, setConfirm] = useState<Review>();
  const [discard, setDiscard] = useState(false);
  const dragging = useRef<number | null>(null);
  function clear() {
    previewRequest.current?.abort();
    setPreview(undefined);
    setDraft(undefined);
    setMember(undefined);
    setSelfDraft(undefined);
    setConfirm(undefined);
    setDiscard(false);
    setAccount("");
    setSelected([]);
  }
  function dismiss() {
    if (busy) return;
    if (confirm) {
      setConfirm(undefined);
      return;
    }
    if (draft || member || selfDraft || account) {
      setDiscard(true);
      return;
    }
    close();
  }
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => {
      gate.current?.abort();
      gate.current = null;
      el.close();
    };
  }, []);
  async function request(edit?: Edit) {
    if (gate.current || (edit && (!snapshot || blocked))) return;
    if (edit?.op === "set" && !canConfirmAssignment(edit)) return;
    const ctl = new AbortController();
    gate.current = ctl;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const next = edit
        ? await registration(
            server,
            { action: "roleEdit", revision: snapshot!.revision, ...edit },
            ctl.signal,
          )
        : await registration(server, { action: "roleState" }, ctl.signal);
      if (ctl.signal.aborted) return;
      if (next.actor !== actor)
        throw new RegistrationError("Account changed. Reopen Community roles.", 403);
      if (edit?.op === "add" && !next.members.some((m) => m.account === edit.account))
        throw Error("Enrollment not confirmed. Refresh before retrying.");
      if (
        edit &&
        (next.actor !== snapshot!.actor ||
          next.revision !== snapshot!.revision + 1)
      )
        throw Error("Unexpected revision. Refresh to verify the change.");
      if (edit && !roleChangeConfirmed(snapshot!, next, edit))
        throw Error("Roles not confirmed. Refresh before retrying.");
      setSnapshot(next);
      setBlocked(false);
      clear();
      if (edit?.op === "create") {
        setFocused(next.roles.find((r) => r.name === edit.role.name)?.id ?? "");
      }
      if (!edit) {
        const landing = snapshot && (page === "Members" || page === "My roles") ? page : start;
        setPage(roleLanding(next, landing));
        setFocused("");
        setSearch("");
      }
      if (edit) {
        if (edit.op === "acceptOwner" || edit.op === "cancelOwner")
          setPage("Roles");
        setMessage(
          edit.op === "acceptOwner"
            ? "You are now the community owner."
            : edit.op === "cancelOwner"
              ? "Proposal closed. Ownership unchanged."
              : edit.op === "proposeOwner" || edit.op === "recoverOwner"
                ? "Proposal saved. Ownership has not changed."
                : "Saved.",
        );
        if (edit.op === "add") setSearch("");
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
      setConfirm(undefined);
      if (edit?.op === "set" && preview) setPreview({ ...preview, layout: null });
      const status = e instanceof RegistrationError ? e.status : null;
      if (!edit || status === 401 || status === 403) {
        clear();
        setSnapshot(undefined);
      }
      if (status !== 400 && status !== 404) setBlocked(true);
      setError(
        e instanceof Error
          ? e.message
          : "Unable to confirm this change. Refresh before retrying.",
      );
    } finally {
      if (gate.current === ctl) {
        gate.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void request();
    return () => {
      previewRequest.current?.abort();
      gate.current?.abort();
      gate.current = null;
    };
  }, [server, actor]);
  const s = snapshot?.actor === actor ? snapshot : undefined;
  // Some additive bridges already protect roles referenced by channel rules.
  // Keep the roles-only editor for older servers with neither capability.
  const needsImpact = s?.owner && (s.roleKinds || s.roles.some((r) => r.channelRules));
  const delta = s && member && preview?.server === server && preview.state === s && preview.member === member
    ? preview.layout && assignmentImpact(preview.layout, s, member.account, selected)
    : undefined;
  const channelPreview = s?.owner && (needsImpact
    ? <MembershipImpact delta={delta} />
    : <p>Channel preview unavailable. This server reports no roles used in channel rules.</p>);
  function canConfirmAssignment(edit: Extract<Edit, { op: "set" }>) {
    return !!s && member?.account === edit.account && selected === edit.roles && (!needsImpact || !!delta);
  }
  const role = s?.roles.find((r) => r.id === focused) ?? s?.roles[0];
  const previous = focused ? role : undefined;
  const issue = draft && s ? classificationIssue(s, draft, previous) : "";
  const reviewType = s?.roleKinds && s.owner && draft?.kind !== undefined;
  const editing = !!draft || !!member || !!selfDraft;
  const frozen = busy || blocked || !!confirm || discard;
  function begin() {
    setError("");
    setMessage("");
    setAccount("");
  }
  function reviewAccount(op: "initialize" | "add", exact?: string) {
    if (!s) return;
    const input = exact ?? account.trim();
    const user = input.startsWith("@")
      ? input
      : `@${input}:${s.actor.slice(s.actor.indexOf(":") + 1)}`;
    setConfirm({
      title: `${op === "initialize" ? "Make community owner" : "Add to role directory"}: ${user}?`,
      description:
        op === "initialize"
          ? "This sets the first owner with full control of community roles. It does not grant server administration. Verify the exact account before continuing."
          : "This adds a local account to the community. They can discover and join listed rooms where View allows it. No rooms are joined automatically.",
      label: op === "initialize" ? "Confirm owner" : "Confirm member",
      edit: { op, account: user },
    });
  }
  function choose(m: Person) {
    begin();
    setMember(m);
    setSelected([...m.roles]);
    if (!s || !needsImpact) return;
    const ctl = new AbortController();
    previewRequest.current = ctl;
    const finish = (layout: LayoutState | null) => {
      if (!ctl.signal.aborted) setPreview({ server, state: s, member: m, layout });
    };
    registration(server, { action: "layoutState" }, ctl.signal).then(finish, () => finish(null));
  }
  function move(from: number, to: number) {
    if (!s || editing || frozen || !canMove(s, from, to)) return;
    const moving = s.roles[from];
    setFocused(moving.id);
    const edit: Edit = { op: "move", id: moving.id, index: to };
    if (s.roleKinds && moving.kind === "membership") {
      setConfirm({
        title: `Move ${moving.name} ${from < to ? "below" : "above"} ${s.roles[to].name}?`,
        description: "Moving a level can change management precedence. The server will block changes that alter an existing channel minimum. Assignments stay the same.",
        label: "Confirm move",
        edit,
      });
    } else void request(edit);
  }
  function save() {
    if (!draft || !s || issue || frozen) return;
    const body = { ...draft, name: draft.name.trim(), icon: draft.icon.trim() };
    const edit: Edit = focused
      ? { op: "update", id: focused, role: body }
      : { op: "create", role: body };
    if (reviewType) {
      setConfirm({
        title: `${focused ? "Update" : "Create"} ${body.name}?`,
        description: roleSummary(s, body, previous),
        label: "Save role",
        edit,
      });
      return;
    }
    const count = s.members.filter((m) => m.roles.includes(focused)).length;
    if (
      focused &&
      count &&
      role &&
      JSON.stringify(body.permissions) !== JSON.stringify(role.permissions)
    )
      setConfirm({
        title: `Change permissions for ${count} members?`,
        description: `${body.name}: ${body.permissions.map((p) => permissions[p][0]).join(", ") || "No delegated permissions"}`,
        label: "Confirm permissions",
        edit,
      });
    else void request(edit);
  }
  function accountEntry(op: "initialize" | "add") {
    const label = op === "initialize" ? "Owner account" : "Local account";
    return (
      <form
        className="rk-account"
        onSubmit={(e) => {
          e.preventDefault();
          if (!frozen && account.trim()) reviewAccount(op);
        }}
      >
        <label>
          {label}
          <input
            aria-label={label}
            autoComplete="off"
            maxLength={255}
            value={account}
            placeholder="Local username or full Matrix ID"
            onChange={(e) => {
              setAccount(e.target.value);
              setMessage("");
            }}
          />
        </label>
        <button className="rk-primary" disabled={frozen || !account.trim()}>
          {op === "initialize" ? "Review owner" : "Add member"}
        </button>
        {account && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setAccount("");
              if (!blocked) setError("");
            }}
          >
            Cancel
          </button>
        )}
      </form>
    );
  }
  const actions = (
    <div className="rk-actions">
      <button
        disabled={busy}
        onClick={() => {
          clear();
          if (!blocked) setError("");
          setMessage("");
        }}
      >
        Cancel
      </button>
    </div>
  );
  return (
    <dialog
      ref={ref}
      className="rk-panel"
      aria-label="Community roles"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <header className="rk-title">
        <div>
          <small>COMMUNITY SETTINGS · {new URL(server.url).host}</small>
          <h2>Community roles</h2>
        </div>
        <div className="rk-actions">
          <button
            disabled={busy || editing || !!account || !!confirm || discard}
            onClick={() => void request()}
          >
            Refresh
          </button>
          <button
            aria-label="Close roles"
            title="Close roles"
            disabled={busy}
            onClick={dismiss}
          >
            ✕
          </button>
        </div>
      </header>
      {s && (
        <div className="rk-strip">
          <nav aria-label="Community settings">
            {rolePages(s)
              .map((p) => (
                <button
                  disabled={editing || frozen || !!account}
                  key={p}
                  aria-current={page === p ? "page" : undefined}
                  onClick={() => {
                    begin();
                    setPage(p);
                  }}
                >
                  {p}
                </button>
              ))}
          </nav>
          <small>
            <bdi>{s.actor}</bdi> ·{" "}
            {s.owner
              ? "Owner"
              : s.access.length
                ? "Delegated access"
                : "Personal view"}
          </small>
        </div>
      )}
      <div className="rk-notices" aria-live="polite">
        {busy && (
          <span role="status">
            {s ? "Saving or refreshing…" : "Loading roles…"}
          </span>
        )}
        {message && <span role="status">{message}</span>}
        {error && <span role="alert">{error}</span>}
        {blocked && (editing || !!account) && (
          <span>Cancel the draft, then refresh to review current roles.</span>
        )}
        {blocked && (busy || !s) && (
          <span>Refresh to review current roles before editing.</span>
        )}
      </div>
      {discard ? (
        <div className="rk-prompt">
          <h3>Discard unsaved changes?</h3>
          <div className="rk-actions">
            <button onClick={() => setDiscard(false)}>Keep editing</button>
            <button className="rk-danger" onClick={close}>
              Discard and close
            </button>
          </div>
        </div>
      ) : confirm ? (
        <div className="rk-prompt">
          <h3>{confirm.title}</h3>
          <p>{confirm.description}</p>
          {confirm.edit.op === "set" && channelPreview}
          <div className="rk-actions">
            <button
              autoFocus
              disabled={busy}
              onClick={() => setConfirm(undefined)}
            >
              Cancel
            </button>
            <button
              className={
                confirm.edit.op === "delete" ||
                confirm.edit.op.endsWith("Owner")
                  ? "rk-danger"
                  : "rk-primary"
              }
              disabled={busy || (confirm.edit.op === "set" && !canConfirmAssignment(confirm.edit))}
              onClick={() => void request(confirm.edit)}
            >
              {confirm.label}
            </button>
          </div>
        </div>
      ) : (
        s &&
        role && (
          <div className="rk-body">
            {!s.initialized ? (
              <section className="rk-welcome">
                <small>FIRST SETUP</small>
                <h3>Choose a community owner</h3>
                <p>
                  The owner manages roles and channels. Once confirmed, the
                  owner can choose Import from Discord under Server settings → Channels.
                  Room membership, account approval and operation command stay
                  separate.
                </p>
                {s.canSetup ? (
                  <fieldset disabled={busy}>
                    {accountEntry("initialize")}
                  </fieldset>
                ) : (
                  <p>A server administrator needs to select the owner first.</p>
                )}
              </section>
            ) : page === "My roles" ? (
              <MyRoles
                state={s}
                draft={selfDraft}
                disabled={frozen}
                change={(ids) => {
                  begin();
                  setSelfDraft(selfEdit(s, ids)?.roles);
                }}
                cancel={clear}
                review={(edit, summary) => setConfirm({
                  title: "Update my roles?",
                  description: `${summary}. All other roles stay the same.`,
                  label: "Confirm changes",
                  edit,
                })}
              />
            ) : page === "Ownership" ? (
              <OwnershipPanel
                key={s.revision}
                state={s}
                disabled={frozen}
                review={setConfirm}
              />
            ) : page === "Roles" ? (
              <div className="rk-columns">
                <aside className="rk-order">
                  <div className="rk-sub">
                    <strong>Hierarchy</strong>
                    {s.access.includes("roles") && (
                      <button
                        className="rk-primary"
                        disabled={editing || frozen || s.roles.length >= 68}
                        onClick={() => {
                          begin();
                          setFocused("");
                          setDraft(newRole());
                        }}
                      >
                        Create role
                      </button>
                    )}
                  </div>
                  <p>Highest first. Drag or use the arrows.</p>
                  {s.roles.map((r, i) => (
                    <div
                      key={r.id}
                      className="rk-order-row"
                      data-current={
                        (!draft && r === role) || (!!draft && focused === r.id)
                      }
                      draggable={!editing && !frozen && canEdit(s, r)}
                      onDragStart={(e) => {
                        dragging.current = i;
                        e.dataTransfer.setData("text/plain", r.id);
                      }}
                      onDragEnd={() => {
                        dragging.current = null;
                      }}
                      onDragOver={(e) => {
                        if (
                          dragging.current !== null &&
                          canMove(s, dragging.current, i)
                        )
                          e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const start = dragging.current;
                        dragging.current = null;
                        if (
                          start !== null &&
                          e.dataTransfer.getData("text/plain") ===
                            s.roles[start]?.id
                        )
                          move(start, i);
                      }}
                    >
                      <button
                        aria-label={`View ${r.name}`}
                        disabled={editing || frozen}
                        onClick={() => {
                          begin();
                          setFocused(r.id);
                        }}
                      >
                        <i style={{ background: r.color }} />
                        <span>
                          <bdi>{display(r)}</bdi>
                          {s.roleKinds && !fixed(r) && (
                            <small>{typeNames[kindOf(r)]}{r.selfAssignable && " · My roles"}</small>
                          )}
                        </span>
                      </button>
                      {canEdit(s, r) && (
                        <>
                          <button
                            aria-label={`Move ${r.name} up`}
                            disabled={
                              editing || frozen || !canMove(s, i, i - 1)
                            }
                            onClick={() => move(i, i - 1)}
                          >
                            ↑
                          </button>
                          <button
                            aria-label={`Move ${r.name} down`}
                            disabled={
                              editing || frozen || !canMove(s, i, i + 1)
                            }
                            onClick={() => move(i, i + 1)}
                          >
                            ↓
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </aside>
                <section className="rk-editor" key={draft ? "draft" : role.id}>
                  {draft ? (
                    <>
                      <fieldset className="rk-stack" disabled={frozen}>
                        <div className="rk-sub">
                          <h3>{focused ? "Edit role" : "New role"}</h3>
                          <Chip role={draft} />
                        </div>
                        {s.owner && s.roleKinds && (
                          <RoleClassification
                            draft={draft}
                            change={setDraft}
                            previous={previous}
                            issue={issue}
                          />
                        )}
                        <div className="rk-inputs">
                          <label>
                            Role name
                            <input
                              aria-label="Role name"
                              value={draft.name}
                              maxLength={36}
                              onChange={(e) =>
                                setDraft({ ...draft, name: e.target.value })
                              }
                              autoFocus
                            />
                          </label>
                          <label>
                            Symbol
                            <input
                              aria-label="Role symbol"
                              value={draft.icon}
                              maxLength={8}
                              placeholder="★"
                              onChange={(e) =>
                                setDraft({ ...draft, icon: e.target.value })
                              }
                            />
                          </label>
                        </div>
                        <div className="rk-actions">
                          {colors.map((c) => (
                            <button
                              key={c}
                              title={c}
                              aria-label={"Color " + c}
                              className="rk-color"
                              aria-pressed={draft.color === c}
                              style={{ background: c }}
                              onClick={() => setDraft({ ...draft, color: c })}
                            />
                          ))}
                          <input
                            aria-label="Custom role color"
                            type="color"
                            value={draft.color}
                            onChange={(e) =>
                              setDraft({ ...draft, color: e.target.value })
                            }
                          />
                        </div>
                        <label>
                          <input
                            type="checkbox"
                            checked={draft.separate}
                            onChange={(e) =>
                              setDraft({ ...draft, separate: e.target.checked })
                            }
                          />{" "}
                          Show separately in the member list
                        </label>
                        <h4>Community permissions</h4>
                        {s.owner && !s.access.includes("missions") && (
                          <p>
                            Upgrade the server to configure mission and
                            organization creation.
                          </p>
                        )}
                        {s.owner && (draft.selfAssignable || (draft.kind === "vanity" && !draft.permissions.length)) ? (
                          <p>This role cannot grant permissions.</p>
                        ) : s.owner ? (
                          <div className="rk-perms">
                            {rights
                              .filter((p) => s.access.includes(p) && (
                                draft.permissions.includes(p) || allowsPermission(kindOf(draft), p)
                              ))
                              .map((p) => (
                                <label key={p} className="rk-permission">
                                  <input
                                    type="checkbox"
                                    aria-label={permissions[p][0]}
                                    checked={
                                      draft.permissions.includes(p) ||
                                      (p === "directory" &&
                                        draft.permissions.includes("assign"))
                                    }
                                    disabled={
                                      p === "directory" && draft.permissions.includes("assign")
                                    }
                                    onChange={() =>
                                      setDraft({
                                        ...draft,
                                        permissions: mark(draft.permissions, p),
                                      })
                                    }
                                  />
                                  <span>
                                    {permissions[p][0]}
                                    <small>{permissions[p][1]}</small>
                                  </span>
                                </label>
                              ))}
                          </div>
                        ) : (
                          <p>Only the owner can delegate permissions.</p>
                        )}
                      </fieldset>
                      <div className="rk-actions rk-bottom">
                        {actions}
                        <button
                          className="rk-primary"
                          disabled={frozen || !!issue || !draft.name.trim()}
                          onClick={save}
                        >
                          {reviewType ? "Review role" : "Save role"}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="rk-stack">
                      <div className="rk-sub">
                        <h3>
                          <Chip role={role} />
                        </h3>
                        {canEdit(s, role) && (
                          <button
                            disabled={frozen}
                            onClick={() => {
                              begin();
                              setFocused(role.id);
                              const {
                                name,
                                color,
                                separate,
                                icon,
                                permissions,
                              } = role;
                              setDraft({
                                name,
                                color,
                                separate,
                                icon,
                                permissions,
                                ...(s.roleKinds && role.kind !== undefined && { kind: role.kind }),
                                ...(s.roleKinds && role.selfAssignable !== undefined && {
                                  selfAssignable: role.selfAssignable,
                                }),
                              });
                            }}
                          >
                            Edit role
                          </button>
                        )}
                      </div>
                      <p>
                        {fixed(role)
                          ? role.id === "@everyone"
                            ? "Inherited automatically by every member, never assigned. This baseline grants no community permissions."
                            : "Reserved starting role. Invitations cannot grant delegated permissions."
                          : role.separate
                            ? "Listed separately in Members."
                            : "Listed under the member’s highest separately displayed role."}
                      </p>
                      {s.roleKinds && !fixed(role) && <RoleType role={role} />}
                      {role.channelRules && (
                        <p>
                          This role has channel rules. Only the owner can edit
                          or assign it. Remove those rules before deleting the
                          role.
                        </p>
                      )}
                      <section
                        className="rk-preview"
                        aria-label="Selected role preview"
                      >
                        <h4>Selected role preview</h4>
                        <p>
                          Only this role’s permissions. Selecting it does not
                          change your access.
                        </p>
                        <Access list={effective(s.roles, [role.id])} />
                      </section>
                      <p>
                        Creating missions and organizations is separate from
                        server administration, room access and radio.
                      </p>
                      {s.access.includes("directory") && (
                        <>
                          <h4>
                            {role.id === "@everyone"
                              ? "Members inheriting this baseline"
                              : "Members with this role"}
                          </h4>
                          <div className="rk-actions">
                            {s.members
                              .filter(
                                (m) =>
                                  m.roles.includes(role.id) ||
                                  role.id === "@everyone",
                              )
                              .map((m) => (
                                <button
                                  key={m.account}
                                  disabled={frozen || !canAssign(s, m)}
                                  onClick={() => {
                                    choose(m);
                                    setPage("Members");
                                  }}
                                >
                                  {m.account}
                                </button>
                              ))}
                            {!s.members.some(
                              (m) =>
                                m.roles.includes(role.id) ||
                                role.id === "@everyone",
                            ) && <small>No assignments yet.</small>}
                          </div>
                        </>
                      )}
                      <PersonalAccess state={s} />
                      {canEdit(s, role) && !role.channelRules && (
                        <button
                          disabled={frozen}
                          className="rk-danger"
                          onClick={() =>
                            setConfirm({
                              title: `Delete ${role.name}?`,
                              description:
                                "This removes the role from every member. Other roles and room memberships stay intact.",
                              label: "Delete permanently",
                              edit: { op: "delete", id: role.id },
                            })
                          }
                        >
                          Delete role
                        </button>
                      )}
                    </div>
                  )}
                </section>
              </div>
            ) : page === "Members" ? (
              member ? (
                <section className="rk-wide rk-stack rk-assignment">
                  <h3>
                    Roles for <bdi>{member.account}</bdi>
                  </h3>
                  <p>
                    {s.roleKinds
                      ? "Only the owner can assign classified roles. Permissions combine across assigned roles, not across levels. Badges are display only."
                      : "Permissions combine. Only the owner can grant a role with administrative rights."}
                  </p>
                  <MemberPicks
                    state={s}
                    selected={selected}
                    change={setSelected}
                    disabled={frozen}
                  />
                  {channelPreview}
                  <h4>Resulting permissions</h4>
                  <Access list={effective(s.roles, selected)} />
                  <div className="rk-actions rk-bottom">
                    {actions}
                    <button
                      className="rk-primary"
                      disabled={
                        frozen ||
                        (needsImpact && !delta) ||
                        s.roles.every(
                          (r) =>
                            selected.includes(r.id) ===
                            member.roles.includes(r.id),
                        )
                      }
                      onClick={() =>
                        setConfirm({
                          title: `Update ${member.account}?`,
                          description: assignmentSummary(s, member.roles, selected),
                          label: "Confirm changes",
                          edit: {
                            op: "set",
                            account: member.account,
                            roles: selected,
                          },
                        })
                      }
                    >
                      Review changes
                    </button>
                  </div>
                </section>
              ) : (
                <MemberDirectory
                  server={server}
                  state={s}
                  search={search}
                  filter={setSearch}
                  disabled={frozen || !!account}
                  edit={choose}
                  add={(id) => reviewAccount("add", id)}
                  hasDraft={!!account}
                  manual={
                    <fieldset disabled={busy}>
                      {accountEntry("add")}
                    </fieldset>
                  }
                />
              )
            ) : (
              <section className="rk-wide rk-stack">
                <h3>Role history</h3>
                <p>Latest 100 changes · shown in your timezone</p>
                {s.audit.map((a) => (
                  <article key={a.revision}>
                    <strong>{labels[a.op] ?? a.op}</strong>
                    <p>
                      <bdi>{a.detail}</bdi>
                    </p>
                    <small>
                      #{a.revision} · {a.op === "expireOwner" && "Proposed by "}
                      {a.actor} · {new Date(a.at).toLocaleString()}
                    </small>
                  </article>
                ))}
              </section>
            )}
          </div>
        )
      )}
    </dialog>
  );
}
