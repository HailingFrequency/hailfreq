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
  decision,
  elevated,
  isStale,
  moveItem,
  previewChanges,
  previewServer,
  type PreviewRoom,
  setRule,
  setSync,
  title,
} from "../matrix/layoutEdit";
import "./layoutEditor.css";

type Props = {
  state: LayoutState;
  roles: RoleState;
  save: (categories: Category[]) => Promise<void>;
  inspect: (roomId: string, subject: string) => Promise<Inspection>;
  dirty: (value: boolean) => void;
};
type Draft = { base: LayoutState; directory: RoleState; categories: Category[]; changes: string[] };
const everyone = "@everyone";

function Order({
  categories,
  selected,
  choose,
  change,
  locked,
}: {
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
          {!category && !item.synced && <small>Independent</small>}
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
    const why = winner.startsWith("Member: ")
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

function ServerPreview({
  rows,
  subject,
  revision,
  close,
}: {
  rows: PreviewRoom[];
  subject: string;
  revision: number;
  close: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  const visible = rows.filter((row) => row.visible).length;
  return (
    <section className="le-server" aria-label="Server preview">
      <h3 tabIndex={-1} ref={heading}>
        Server preview · <bdi>{subject}</bdi>
      </h3>
      <p>
        Read-only simulation of saved revision {revision}. No impersonation or changes. Drafts are
        excluded. Matrix membership and power levels are separate and aren’t checked here.
      </p>
      <p>
        This shows managed categories and channels in the sidebar. A hidden category hides its
        channels even when their own View rule allows access.
      </p>
      <h4>
        {visible} visible · {rows.length - visible} hidden
      </h4>
      <ul>
        {rows.map((row) => (
          <li key={row.id} data-kind={row.kind}>
            <strong data-visible={row.visible}>{row.visible ? "Visible" : "Hidden"}</strong>{" "}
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
  subject,
  label,
  state,
  roles,
  inspect,
}: {
  room: string;
  subject: string;
  label: string;
  state: LayoutState;
  roles: RoleState;
  inspect: Props["inspect"];
}) {
  const [result, setResult] = useState<Inspection | "pending" | "failed" | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const previewId = useId();
  const requested = open || (result !== null && typeof result === "object");
  const rows = useMemo(
    () => (requested ? previewServer(state, roles, subject) : null),
    [requested, state, roles, subject],
  );
  const saved = rows?.find((row) => row.id === room);
  // Inspection is authoritative and can be newer than the local snapshot.
  const matches =
    saved &&
    result &&
    typeof result === "object" &&
    channelRights.every(
      (key) => saved.rights[key] === result.rights[key] && saved.reasons[key] === result.reasons[key],
    );
  async function query() {
    setOpen(false);
    setResult("pending");
    try {
      setResult(await inspect(room, subject));
    } catch {
      setResult("failed");
    }
  }
  return (
    <div className="le-inspection">
      <button type="button" disabled={result === "pending"} onClick={query}>
        {result === "pending" ? "Checking saved access…" : "Inspect saved access"}
      </button>
      <button
        type="button"
        ref={toggle}
        aria-expanded={open}
        aria-controls={open ? previewId : undefined}
        onClick={() => setOpen(!open)}
      >
        Preview server as <bdi>{label}</bdi>
      </button>
      {open && (
        <div id={previewId} className="le-preview-panel">
          {rows ? (
            <ServerPreview
              rows={rows}
              subject={label}
              revision={state.revision}
              close={() => {
                setOpen(false);
                toggle.current?.focus();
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
                <p>Not listed in the sidebar: <bdi>{saved.hiddenBy}</bdi> is hidden.</p>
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

export function LayoutEditor({ state, roles, save, inspect, dirty }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, choose] = useState("");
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
  const category =
    categories.find((c) => c.id === selected || c.channels.some((ch) => ch.id === selected)) ??
    categories[0];
  const channel = category?.channels.find((c) => c.id === selected);
  const room = channel ?? category;
  if (!room)
    return (
      <div className="le-editor">
        <p>No categories to edit yet.</p>
      </div>
    );
  const stale =
    state.revision === conflict || (!!draft && isStale(draft.base, draft.directory, state, roles));
  const locked = stale || saving;
  const directory = draft?.directory ?? roles;
  const labels = new Map([[everyone, everyone]]);
  for (const role of directory.roles) {
    if (![everyone,'Guest','Member','Recruit'].includes(role.id))
      labels.set(role.id, role.id === role.name ? role.name : `${role.name} (${role.id})`);
  }
  for (const member of directory.members) labels.set(member.account, member.account);
  const subject = labels.has(who) ? who : everyone;
  const privileged =
    subject !== everyone &&
    (directory.members.some((m) => m.account === subject) ||
      directory.roles.some((r) => r.id === subject && r.permissions.length > 0));
  const rules = channel?.synced ? category.rules : room.rules;
  const unknown = Object.entries(rules).flatMap(([id, rights]) =>
    Object.entries(rights)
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
  function editRule(id: string, right: ChannelRight, value: boolean | undefined) {
    if (channel?.synced) return;
    const next = setRule(rules, id, right, value);
    if (channel) replaceChannel({ ...channel, rules: next });
    else change(categories.map((c) => (c === category ? { ...c, rules: next } : c)));
  }
  async function commit() {
    if (!draft || !review || locked) return;
    setSaving(true);
    setError("");
    try {
      await save(draft.categories);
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
          Layout or roles changed.{" "}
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
          choose={choose}
          change={change}
          locked={locked}
        />
        <section className="le-detail" key={room.id} aria-label="Room permissions">
          <h4>{channel ? `${category.name} / ${channel.kind} channel` : "Category"}</h4>
          <h3>
            <bdi>{room.name}</bdi>
          </h3>
          <small>
            <bdi>{room.id}</bdi>
          </small>
          {channel ? (
            <div className="le-sync">
              <p>
                {channel.synced
                  ? "Synced with the category. Make a copy to edit this channel alone."
                  : "Independent rules replace the category’s. Syncing clears every channel override."}
              </p>
              <button
                type="button"
                disabled={locked}
                onClick={() => replaceChannel(setSync(category, channel, !channel.synced))}
              >
                {channel.synced ? "Make independent copy" : "Sync with category"}
              </button>
            </div>
          ) : (
            <p>Changes apply to synced channels only.</p>
          )}
          {!channel?.synced && (
            <div className="le-sync">
              <button
                type="button"
                disabled={locked || rules[everyone]?.view === false}
                onClick={() => {
                  selectSubject(everyone);
                  editRule(everyone, "view", false);
                }}
              >
                {rules[everyone]?.view === false ? "Private" : "Make private"}
              </button>
              <p>Deny View for @everyone. Role and member exceptions stay in place.</p>
            </div>
          )}
          <p>
            Rules can only restrict Matrix permissions. Allow never joins a room. Losing View can
            evict members.
          </p>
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
                  {directory.roles
                    .filter((r) => labels.has(r.id) && r.id !== everyone)
                    .map((r) => (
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
            {!stale && (
              <Inspector
                key={JSON.stringify([
                  room.id,
                  subject,
                  state.revision,
                  roles.revision,
                  state.actor,
                ])}
                room={room.id}
                subject={subject}
                label={labels.get(subject) ?? subject}
                state={state}
                roles={roles}
                inspect={inspect}
              />
            )}
          </div>
          {unknown.length > 0 && (
            <p className="le-warning">Unrecognized rules (read-only): {unknown.join("; ")}</p>
          )}
          <p>Inherit removes this override. Base shows the starting value, not effective access. Starter labels cannot grant channel rights; use a custom role.</p>
          {!privileged && (
            <p>
              Only members and roles with server permissions can be allowed to moderate or manage
              channels.
            </p>
          )}
          <RuleGrid
            privileged={privileged}
            rules={rules}
            subject={subject}
            locked={locked || !!channel?.synced}
            change={(right, value) => editRule(subject, right, value)}
          />
        </section>
      </div>
      {error && <p role="alert">{error} Your draft is intact.</p>}
      <div className="le-actions">
        <small role="status">
          {saving ? "Saving…" : draft ? "Unsaved changes" : `Saved revision ${state.revision}`}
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
