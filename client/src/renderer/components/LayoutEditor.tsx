import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RoleState } from "../matrix/communityRoles";
import {
  channelRights,
  type Category,
  type ChannelRight,
  type Inspection,
  type LayoutChannel,
  type LayoutState,
  type Rules,
} from "../matrix/layoutTypes";
import {
  baseline,
  channelRole,
  checkedRequirements,
  moderationRole,
  decision,
  elevated,
  isStale,
  moveItem,
  previewChanges,
  previewServer,
  type PreviewRoom,
  restrictView,
  reviewedCategories,
  setRule,
  setSync,
  viewOverrides,
  title,
} from "../matrix/layoutEdit";
import { ViewAccess } from "./ViewAccess";
import "./layoutEditor.css";

type Props = {
  state: LayoutState;
  roles: RoleState;
  roleSidebar?: boolean;
  save: (categories: Category[]) => Promise<void>;
  inspect: (roomId: string, subject: string) => Promise<Inspection>;
  dirty: (value: boolean) => void;
};
type Draft = { base: LayoutState; directory: RoleState; categories: Category[]; changes: string[] };
const everyone = "@everyone";

export function Order({
  categories,
  selected,
  choose,
  change,
  locked,
  archived,
}: {
  archived?:string[];
  categories: Category[];
  selected: string;
  choose: (id: string) => void;
  change: (next: Category[]) => void;
  locked: boolean;
}) {
  const [folded, setFolded] = useState<string[]>([]);
  const [notice, announce] = useState("");
  const drag = useRef<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);

  function row(
    item: Category | LayoutChannel,
    index: number,
    siblings: (Category | LayoutChannel)[],
  ) {
    const { id, name } = item;
    const category = "channels" in item;
    const collapsed = folded.includes(id);
    const canMove = !locked && siblings.length > 1;
    function move(from: string, to: string) {
      if (!canMove) return;
      const next = moveItem(categories, from, to);
      if (next === categories) return;
      change(next);
      const moved = siblings.find((x) => x.id === from);
      announce(
        `${moved?.name} moved to ${siblings.findIndex((x) => x.id === to) + 1} of ${siblings.length}.`,
      );
    }
    function step(offset: number) {
      const dest = siblings[index + offset];
      if (dest) move(id, dest.id);
    }
    return (
      <div
        className="le-row"
        data-room={id}
        data-current={id === selected}
        data-drop={target === id}
        draggable={canMove}
        onDragStart={(e) => {
          drag.current = id;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", id);
        }}
        onDragEnd={() => {
          drag.current = null;
          setTarget(null);
        }}
        onDragOver={(e) => {
          if (!canMove || !siblings.some((x) => x.id === drag.current)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setTarget(id);
        }}
        onDragLeave={() => setTarget(null)}
        onDrop={(e) => {
          e.preventDefault();
          if (drag.current !== null) move(drag.current, id);
          drag.current = null;
          setTarget(null);
        }}
      >
        {category ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? "Expand" : "Collapse"} ${name}`}
            onClick={() => setFolded(collapsed ? folded.filter((x) => x !== id) : [...folded, id])}
          >
            {collapsed ? "▸" : "▾"}
          </button>
        ) : (
          <span aria-hidden="true">{item.kind === "text" ? "#" : "◖))"}</span>
        )}
        <button
          className="le-name"
          type="button"
          aria-pressed={id === selected}
          aria-label={`${category ? "Category" : item.kind === "text" ? "Text" : "Voice"} ${name}`}
          aria-keyshortcuts="ArrowUp ArrowDown Alt+ArrowUp Alt+ArrowDown"
          title={id}
          onClick={() => choose(id)}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey || !["ArrowUp", "ArrowDown"].includes(e.key))
              return;
            e.preventDefault();
            step(e.key === "ArrowUp" ? -1 : 1);
          }}
        >
          <bdi>{name}</bdi>
          {!category && (archived?.includes(id)? <small>Archived</small> : !item.synced && <small>Independent</small>)}
        </button>
        <button
          type="button"
          aria-label={`Move ${name} up`}
          disabled={!canMove || index === 0}
          onClick={() => step(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label={`Move ${name} down`}
          disabled={!canMove || index === siblings.length - 1}
          onClick={() => step(1)}
        >
          ↓
        </button>
      </div>
    );
  }
  return (
    <section className="le-order" aria-label="Category and channel order">
      <h4>Channel order</h4>
      <p>Drag a row or focus its name and press ↑ / ↓. Channels stay in their category.</p>
      <span className="le-live" role="status">
        {notice}
      </span>
      {categories.map((c, i) => (
        <div key={c.id} className="le-group">
          {row(c, i, categories)}
          {!folded.includes(c.id) &&
            c.channels.map((ch, j) => (
              <div className="le-child" key={ch.id}>
                {row(ch, j, c.channels)}
              </div>
            ))}
        </div>
      ))}
    </section>
  );
}

function Conflicts({ room }: { room: PreviewRoom }) {
  return channelRights.map((right) => {
    const conflict = room.conflicts[right];
    if (!conflict) return null;
    const winner = room.reasons[right];
    const why = right === "view" && /^(Minimum membership:|Requires |Invalid View)/.test(winner)
      ? "View requirements apply even after a role or member allow."
      : winner.startsWith("Member: ")
      ? "Member overrides apply last."
      : room.rights[right]
        ? "Role allows override role denies and @everyone."
        : "Role denies override @everyone.";
    return (
      <div className="le-conflict" key={right}>
        <strong className="le-warning">{title(right)} conflict</strong>
        <div>
          <b data-decision="Allow">Allow:</b> <bdi>{conflict.allow.join(", ")}</bdi>
        </div>
        <div>
          <b data-decision="Deny">Deny:</b> <bdi>{conflict.deny.join(", ")}</bdi>
        </div>
        <strong>
          Winner: {decision(room.rights[right])} · <bdi>{winner}</bdi>
        </strong>
        <div>{why}</div>
      </div>
    );
  });
}

export function IndependentAccess({ roleSidebar }: { roleSidebar?: boolean }) {
  return roleSidebar === true ? (
    <p>Independent channels require both category and channel View, even for existing members.
      Losing category View can remove them from those channels.</p>
  ) : (
    <p className="le-warning">
      <strong>Category View enforcement not confirmed.</strong> On older servers, members may
      keep chat or voice access in independent channels even when the category is hidden.
      Deny View on each independent channel to restrict access.
    </p>
  );
}

export function ServerPreview({
  rows,
  subject,
  revision,
  draft = false,
  roleSidebar,
  close,
}: {
  rows: PreviewRoom[];
  subject: string;
  revision: number;
  draft?: boolean;
  roleSidebar?: boolean;
  close: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  const visible = rows.filter((row) => row.visible).length;
  const listed = rows.filter((row) => row.discovery === "Discoverable").length;
  const privateRooms = rows.filter((row) => row.discovery === "Invite-only").length;
  return (
    <section className="le-server" aria-label="Server preview">
      <h3 tabIndex={-1} ref={heading}>
        {draft ? "Draft preview" : "Server preview"} · <bdi>{subject}</bdi>
      </h3>
      <p>
        {draft ? `Draft permissions with saved listings from revision ${revision}.` :
          `Saved revision ${revision}. Drafts are excluded.`}{" "}
        Read-only simulation. Matrix membership and power levels aren’t checked.
      </p>
      <p>
        Discoverable means a roster member can find a listed room and choose Join. Invite-only
        means View is allowed but the room is not listed. Hidden refers to discovery, not a check
        of existing access. Archived rooms stay hidden until restored.
      </p>
      <IndependentAccess roleSidebar={roleSidebar} />
      <h4>
        {listed + privateRooms === visible && (
          <>{listed} discoverable · {privateRooms} invite-only · {rows.length - visible} hidden<br /></>
        )}
        View &amp; archive: {visible} visible · {rows.length - visible} hidden
      </h4>
      <ul>
        {rows.map((row) => (
          <li key={row.id} data-kind={row.kind} data-discovery={row.discovery}>
            <strong data-visible={row.visible}>
              {row.archived ? "Hidden · Archived" : row.discovery}
            </strong>{" "}
            {title(row.kind)} · <bdi>{row.name}</bdi>
            <small>
              <bdi>{row.id}</bdi>
            </small>
            <p>
              <bdi>{row.source}</bdi> · View: {decision(row.rights.view)} ·{" "}
              <bdi>{row.reasons.view}</bdi>
            </p>
            {row.hiddenBy && (
              <p className="le-warning">
                Not listed under hidden category: <bdi>{row.hiddenBy}</bdi>
              </p>
            )}
            <Conflicts room={row} />
          </li>
        ))}
      </ul>
      <button type="button" onClick={close}>
        Close server preview
      </button>
    </section>
  );
}

// This subtree is keyed by the full query. A late response for another
// room, subject or revision can never populate the current results.
function Inspector({
  room,
  categoryId,
  subject,
  label,
  state,
  draft,
  roles,
  roleSidebar,
  inspect,
}: {
  room: string;
  categoryId: string;
  subject: string;
  label: string;
  state: LayoutState;
  draft?: Category[];
  roles: RoleState;
  roleSidebar?: boolean;
  inspect: Props["inspect"];
}) {
  const [result, setResult] = useState<Inspection | "pending" | "failed" | null>(null);
  const [open, setOpen] = useState<"saved" | "draft" | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const draftToggle = useRef<HTMLButtonElement>(null);
  const previewId = useId();
  const savedRows = useMemo(() => previewServer(state, roles, subject), [state, roles, subject]);
  const rows = useMemo(
    () => draft ? previewServer({ ...state, categories: draft }, roles, subject) : savedRows,
    [draft, state, roles, subject, savedRows],
  );
  const saved = savedRows?.find((row) => row.id === room);
  const current = rows?.find((row) => row.id === room);
  const parent = rows?.find((row) => row.id === categoryId);
  const previewRows = open === "draft" ? rows : savedRows;
  // Inspection is authoritative and can be newer than the local snapshot.
  const matches =
    saved &&
    result &&
    typeof result === "object" &&
    channelRights.every(
      (key) => saved.rights[key] === result.rights[key] && saved.reasons[key] === result.reasons[key],
    );
  async function query() {
    setOpen(null);
    setResult("pending");
    try {
      setResult(await inspect(room, subject));
    } catch {
      setResult("failed");
    }
  }
  return (
    <div className="le-inspection">
      {current && parent && (
        <div className="le-outcome" aria-live="polite" data-discovery={current.discovery}>
          <strong>
            {draft ? "Draft" : "Saved"} · {current.discovery}
            {current.archived ? " · Archived" : current.discovery === "Hidden" && " from discovery"}
          </strong>
          {roles.roles.some((r) => r.id === subject) && (
            <small>One role only. Choose a member to include all their roles and overrides.</small>
          )}
          <p>Category View: {decision(parent.rights.view)} · <bdi>{parent.reasons.view}</bdi></p>
          {current !== parent && (
            <p>Channel View: {decision(current.rights.view)} · <bdi>{current.reasons.view}</bdi></p>
          )}
        </div>
      )}
      {draft && (
        <button
          type="button"
          ref={draftToggle}
          aria-expanded={open === "draft"}
          aria-controls={open === "draft" ? previewId : undefined}
          onClick={() => setOpen(open === "draft" ? null : "draft")}
        >
          Preview draft as <bdi>{label}</bdi>
        </button>
      )}
      <button type="button" disabled={result === "pending"} onClick={query}>
        {result === "pending" ? "Checking saved access…" : "Inspect saved access"}
      </button>
      <button
        type="button"
        ref={toggle}
        aria-expanded={open === "saved"}
        aria-controls={open === "saved" ? previewId : undefined}
        onClick={() => setOpen(open === "saved" ? null : "saved")}
      >
        Preview server as <bdi>{label}</bdi>
      </button>
      {open && (
        <div id={previewId} className="le-preview-panel">
          {previewRows ? (
            <ServerPreview
              rows={previewRows}
              draft={open === "draft"}
              roleSidebar={roleSidebar}
              subject={label}
              revision={state.revision}
              close={() => {
                setOpen(null);
                (open === "draft" ? draftToggle : toggle).current?.focus();
              }}
            />
          ) : (
            <p role="alert">Refresh the layout and roles before previewing.</p>
          )}
        </div>
      )}
      {result === "failed" && <p role="alert">Could not check saved access. Try again.</p>}
      {!open && result && typeof result === "object" && (
        <section aria-label="Saved permissions" aria-live="polite">
          <h4>Saved access · excludes draft changes</h4>
          <p>
            <bdi>{subject}</bdi> in <bdi>{room}</bdi>
          </p>
          <p>Server policy only. Matrix membership and power levels still apply.</p>
          {matches ? (
            <>
              <p>
                Local revision {state.revision} · <bdi>{saved.source}</bdi>
              </p>
              {saved.hiddenBy && (
                <p>Hidden from discovery: <bdi>{saved.hiddenBy}</bdi> is hidden.</p>
              )}
              <Conflicts room={saved} />
            </>
          ) : (
            <p className="le-warning">
              Server access differs from the local preview or the snapshot is unavailable.
              Refresh before comparing rules.
            </p>
          )}
          <dl>
            {channelRights.map((right) => (
              <div key={right}>
                <dt>{title(right)}</dt>
                <dd>
                  <strong data-decision={decision(result.rights[right])}>
                    {decision(result.rights[right])}
                  </strong>{" "}
                  · {result.reasons[right]}
                </dd>
              </div>
            ))}
          </dl>
          <button type="button" onClick={() => setResult(null)}>
            Hide saved access
          </button>
        </section>
      )}
    </div>
  );
}

function RuleGrid({
  rules,
  subject,
  locked,
  privileged,
  change,
}: {
  rules: Rules;
  subject: string;
  locked: boolean;
  privileged: boolean;
  change: (right: ChannelRight, value: boolean | undefined) => void;
}) {
  const row = Object.hasOwn(rules, subject) ? rules[subject] : {};
  return (
    <fieldset className="le-grid" disabled={locked}>
      <legend>
        Overrides · <bdi>{subject}</bdi>
      </legend>
      {channelRights.map((right) => (
        <label key={right} data-right={right}>
          <span>
            {title(right)}
            <small>Base: {decision(baseline[right])}</small>
          </span>
          <select
            aria-label={title(right)}
            value={decision(row[right])}
            data-decision={decision(row[right])}
            onChange={(e) =>
              change(right, e.target.value === "Inherit" ? undefined : e.target.value === "Allow")
            }
          >
            <option disabled={!privileged && elevated.has(right)}>Allow</option>
            <option>Inherit</option>
            <option>Deny</option>
          </select>
        </label>
      ))}
    </fieldset>
  );
}

export function LayoutEditor({ state, roles, roleSidebar, save, inspect, dirty }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, choose] = useState(state.categories[0]?.id ?? "");
  const [who, selectSubject] = useState(everyone);
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<number | null>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const preview = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (review) reviewTitle.current?.focus();
  }, [review]);

  const categories = draft?.categories ?? state.categories;
  const incompatible = useMemo(() => state.categories.some(c =>
    [c, ...c.channels].some(r => !checkedRequirements(r.rules, roles)),
  ), [state.categories, roles]);
  const category =
    categories.find((c) => c.id === selected || c.channels.some((ch) => ch.id === selected)) ??
    categories[0];
  const channel = category?.channels.find((c) => c.id === selected);
  const room = channel ?? category;
  // A refresh can remove the selection without a click. Pin its replacement too.
  const resolved = room?.id ?? "";
  if (selected !== resolved) {
    choose(resolved);
    selectSubject(everyone);
  }
  if (!room)
    return (
      <div className="le-editor">
        <p>No categories to edit yet.</p>
      </div>
    );
  const stale =
    incompatible || state.revision === conflict || state.revision !== roles.revision ||
    isStale(draft?.base ?? state, draft?.directory ?? roles, state, roles);
  const locked = stale || saving;
  const directory = draft?.directory ?? roles;
  const labels = new Map([[everyone, everyone]]);
  const customRoles = directory.roles.filter(channelRole);
  for (const role of customRoles) {
    labels.set(role.id, role.id === role.name ? role.name : `${role.name} (${role.id})`);
  }
  for (const member of directory.members) labels.set(member.account, member.account);
  const subject = labels.has(who) ? who : everyone;
  const privileged =
    subject !== everyone &&
    (directory.members.some((m) => m.account === subject) ||
      directory.roles.some((r) => r.id === subject && moderationRole(r)));
  const rules = channel?.synced ? category.rules : room.rules;
  const original = draft?.base.categories.find(c => c.id === category.id);
  const savedChannel = original?.channels.find(c => c.id === channel?.id);
  const editingAccess = !!original && (
    JSON.stringify(category.rules) !== JSON.stringify(original.rules) ||
    channel?.synced !== savedChannel?.synced ||
    JSON.stringify(channel?.rules) !== JSON.stringify(savedChannel?.rules)
  );
  const role = customRoles.find((r) => r.id === subject);
  const preset = restrictView(rules, directory, subject);
  const overrides = viewOverrides(rules, labels);
  const unknown = Object.entries(rules).flatMap(([id, rights]) =>
    id.startsWith("!") ? [] : Object.entries(rights)
      .filter(([key]) => !labels.has(id) || !Object.hasOwn(baseline, key))
      .map(([key, value]) => `${id} · ${key}: ${decision(value)}`),
  );

  function update(next: Draft | null) {
    setDraft(next);
    dirty(!!next);
    setReview(false);
    setError("");
  }
  function change(next: Category[]) {
    if (locked || review) return;
    const base = draft?.base ?? state;
    const changes = previewChanges(base.categories, next, labels);
    update(changes.length ? { base, directory, categories: next, changes } : null);
  }
  function replaceChannel(next: LayoutChannel) {
    change(
      categories.map((c) =>
        c === category
          ? { ...c, channels: c.channels.map((ch) => (ch === channel ? next : ch)) }
          : c,
      ),
    );
  }
  function replaceRules(next: Rules) {
    if (channel?.synced || next === rules) return;
    if (channel) replaceChannel({ ...channel, rules: next });
    else change(categories.map((c) => (c === category ? { ...c, rules: next } : c)));
  }
  async function commit() {
    if (!draft || !review || locked) return;
    setSaving(true);
    setError("");
    try {
      await save(reviewedCategories(draft.base.categories, draft.categories));
      update(null);
    } catch (cause) {
      // The parent blocks refresh while dirty. A server conflict can arrive
      // before props change, so pin the lock to the rejected revision.
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : null;
      if (status === 409) setConflict(draft.base.revision);
      else
        setError(
          cause instanceof Error && cause.message
            ? cause.message
            : "Save not confirmed. Check the server before retrying.",
        );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="le-editor">
      {stale && !saving && (
        <p role="alert">
          {incompatible ? "Cannot verify View requirements. Refresh roles and channels before editing." :
            "Layout or roles changed."}{" "}
          {draft && "Your draft is preserved for review. Discard it to continue. "}
          {state.revision === conflict && "Refresh before editing again."}
        </p>
      )}
      {review && draft && (
        <section className="le-review" aria-label="Draft preview">
          <h3 tabIndex={-1} ref={reviewTitle}>
            Preview changes
          </h3>
          <p>Compared with saved revision {draft.base.revision}. Nothing changes until you save.</p>
          <p className="le-warning">
            Losing View can evict members from a room. Restoring access does not rejoin them. Rules
            can only narrow Matrix permissions.
          </p>
          {categories.some((c) => c.channels.some((ch) => !ch.synced)) && (
            <IndependentAccess roleSidebar={roleSidebar} />
          )}
          <ul>
            {draft.changes.map((line, i) => (
              <li key={i}>
                <bdi>{line}</bdi>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="le-columns" hidden={review}>
        <Order
          categories={categories}
          selected={room.id}
          archived={state.channelAccess?.archived}
          choose={(id) => {
            if (id !== room.id) selectSubject(everyone);
            choose(id);
          }}
          change={change}
          locked={locked}
        />
        <section className="le-detail" key={room.id} aria-label="Room permissions">
          <h4>{channel ? `${category.name} / ${channel.kind} channel` : "Category"}</h4>
          <h3>
            <bdi>{room.name}</bdi>
          </h3>
          <ViewAccess state={state} roles={directory} category={category} channel={channel}
            locked={locked} draft={editingAccess} change={replaceRules}
            copy={() => channel && replaceChannel(setSync(category,channel,false))} />
          {(channel ? !channel.synced : category.channels.some((ch) => !ch.synced)) && !roleSidebar && (
            <IndependentAccess roleSidebar={roleSidebar} />
          )}
          <details className="le-advanced">
            <summary>Advanced permissions</summary>
            <small>Room ID · <bdi>{room.id}</bdi></small>
            <p>
              {!state.channelAccess
                ? "Listings require a server update. You can still edit View rules."
                : state.channelAccess.archived.includes(room.id)
                  ? "Archived. These rules apply after restoration."
                  : state.channelAccess.published.includes(room.id)
                    ? "Listed. Saving View rules immediately updates who can discover and join."
                    : "Not listed. After saving permissions, optionally open Channels → List by permissions to review and publish."}
            </p>
            {channel ? (
              <div className="le-sync">
                <p>
                  {channel.synced
                    ? "Synced with the category. Make a copy to edit this channel alone."
                    : "Independent rules. Discovery also requires category View. Syncing clears every channel override."}
                </p>
                {!channel.synced && <button
                  type="button"
                  disabled={locked}
                  onClick={() => replaceChannel(setSync(category, channel, true))}
                >
                  Sync with category
                </button>}
              </div>
            ) : (
              <p>Synced channels inherit these rules.</p>
            )}
            {(channel ? !channel.synced : category.channels.some((ch) => !ch.synced)) && roleSidebar && (
              <IndependentAccess roleSidebar={roleSidebar} />
            )}
            <h4>Inspect or edit overrides</h4>
            <p>Selecting a role only changes the preview. Change a permission below to edit its rules.</p>
            <details className="le-role-help" open={!customRoles.length}>
              <summary>Need a custom role?</summary>
              <p>Guest, Member and Recruit are invite labels, not channel permissions.</p>
              <p>Server settings → Community roles → Create role. Name it, e.g. Pilots.
                Leave Community permissions unchecked and choose Save role. Assign it under
                Role assignments, then reopen Permissions.</p>
            </details>
            <div className="le-subject">
              <label>
                Role or member
                <select
                  value={subject}
                  aria-label="Role or member"
                  onChange={(e) => selectSubject(e.target.value)}
                >
                  <option value={everyone}>{everyone}</option>
                  <optgroup label="Roles">
                    {customRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {labels.get(r.id)}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Members">
                    {directory.members.map((m) => (
                      <option key={m.account} value={m.account}>
                        {m.account}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              {!channel?.synced && (
                <>
                  <button
                    type="button"
                    disabled={locked || preset === rules}
                    onClick={() => replaceRules(preset)}
                  >
                    Restrict View to role
                  </button>
                  <p>
                    {role ? (
                      <>Deny View to @everyone and allow <bdi>{labels.get(role.id)}</bdi>.
                        {preset === rules && " Both rules are set."}</>
                    ) : "Choose a custom role to deny View to @everyone and allow that role."}{" "}
                    Other overrides stay in place. Review before saving.
                  </p>
                </>
              )}
              {overrides && (
                <p className="le-warning">View overrides: <bdi>{overrides}</bdi>. Role allows win over
                  role denies. Member overrides apply last.</p>
              )}
              {!stale && (
                <Inspector
                  key={JSON.stringify([
                    room.id,
                    subject,
                    state.revision,
                    roles.revision,
                    state.actor,
                    !!draft,
                  ])}
                  room={room.id}
                  categoryId={category.id}
                  subject={subject}
                  label={labels.get(subject) ?? subject}
                  state={state}
                  draft={draft?.categories}
                  roles={roles}
                  roleSidebar={roleSidebar}
                  inspect={inspect}
                />
              )}
            </div>
            {unknown.length > 0 && (
              <p className="le-warning">Unrecognized rules (read-only): {unknown.join("; ")}</p>
            )}
            <p>Inherit removes this override. Base shows the starting value, not effective access.
              Allow never joins a room. Losing View can evict members.</p>
            {!privileged && (
              <p>
                Only members and privileged {directory.roleKinds ? "membership or legacy " : ""}roles
                can be allowed to moderate or manage channels.
              </p>
            )}
            <RuleGrid
              privileged={privileged}
              rules={rules}
              subject={subject}
              locked={locked || !!channel?.synced}
              change={(right, value) => replaceRules(setRule(rules, subject, right, value))}
            />
          </details>
        </section>
      </div>
      {error && <p role="alert">{error} Your draft is intact.</p>}
      <div className="le-actions">
        <small role="status">
          {saving ? "Saving…" : draft ? "Unsaved changes" : `No unsaved changes · Revision ${state.revision}`}
        </small>
        {review ? (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setReview(false);
                setError("");
                requestAnimationFrame(() => preview.current?.focus());
              }}
            >
              Back to editing
            </button>
            <button className="le-primary" type="button" disabled={locked} onClick={commit}>
              Save changes
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={!draft || saving} onClick={() => update(null)}>
              Discard
            </button>
            <button
              className="le-primary"
              ref={preview}
              type="button"
              disabled={!draft || saving}
              onClick={() => setReview(true)}
            >
              Preview changes
            </button>
          </>
        )}
      </div>
    </div>
  );
}
