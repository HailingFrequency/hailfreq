import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { RoleState } from "../matrix/communityRoles";
import { registration, type RegistrationServer } from "../matrix/registration";
import {
  channelRights,
  type LayoutState,
  type LayoutPreview,
  type Category,
  type Rules,
} from "../matrix/layoutTypes";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import { parseLayout, exportLayout, discordCode } from "../matrix/layoutImport";
import {
  conflicts,
  provision,
  createLayoutRoom,
  linkLayoutRoom,
} from "../matrix/layoutApply";
import { LayoutEditor } from "./LayoutEditor";
import { ChannelModeration } from "./ChannelModeration";
import "./communityLayout.css";

const pages = [
  "Channels",
  "Permissions",
  "Moderation",
  "Import & export",
] as const;
type Page = (typeof pages)[number];
const note = (e: unknown) =>
  e instanceof Error
    ? e.message
    : "Could not confirm the change. Refresh before retrying.";
const noOverrides = (rules: Rules) => !Object.keys(rules).length;
function RuleSummary({ rules }: { rules: Rules }) {
  return noOverrides(rules) ? null : (
    <details>
      <summary>Review overrides ({Object.keys(rules).length})</summary>
      {Object.entries(rules).map(([id, values]) => (
        <p key={id}>
          <bdi>{id}</bdi>:{" "}
          {channelRights
            .filter((k) => k in values)
            .map((k) => `${values[k] ? "Allow" : "Deny"} ${k}`)
            .join(" · ")}
        </p>
      ))}
    </details>
  );
}
function Review({ plan }: { plan: LayoutPreview }) {
  const { layout, warnings, source } = plan;
  const channels = layout.categories.reduce((n, c) => n + c.channels.length, 0);
  const readable = (rules: Rules) =>
    Object.fromEntries(
      Object.entries(rules).map(([id, values]) => [
        layout.roles.find((r) => r.id === id)?.name ?? id,
        values,
      ]),
    );
  return (
    <div className="cl-review">
      <h3>
        {source === "discord" ? "Discord" : "Hailing Frequency"} ·{" "}
        <bdi>{layout.name}</bdi>
      </h3>
      <p>
        {layout.categories.length}{" "}
        {layout.categories.length === 1 ? "category" : "categories"} ·{" "}
        {channels} {channels === 1 ? "channel" : "channels"} ·{" "}
        {layout.roles.length} {layout.roles.length === 1 ? "role" : "roles"}
      </p>
      <div className="cl-chips">
        {layout.roles.map((r) => (
          <span key={r.id}>
            <i style={{ background: r.color }} />
            <bdi>{r.name}</bdi>
            {r.permissions.length ? " · " + r.permissions.join(", ") : ""}
          </span>
        ))}
      </div>
      {warnings.length > 0 && (
        <section className="cl-warnings">
          <strong>Review before importing</strong>
          <ul>
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </section>
      )}
      {layout.categories.map((c) => (
        <article key={c.id}>
          <strong>
            <bdi>{c.name}</bdi>
          </strong>
          <RuleSummary rules={readable(c.rules)} />
          {c.channels.map((h) => (
            <div key={h.id} className="cl-row">
              <span>{h.kind === "text" ? "#" : "◖))"}</span>
              <bdi>{h.name}</bdi>
              <small>
                {h.kind} · {h.synced ? "Synced" : "Independent"}
              </small>
              <RuleSummary rules={readable(h.rules)} />
            </div>
          ))}
        </article>
      ))}
    </div>
  );
}
function download(text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "hailfreq-layout.json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function DiscordTemplateForm({
  code,
  link,
  disabled,
  focus,
  onPending,
  onPreview,
}: {
  code: string;
  link: (value: string) => void;
  disabled: boolean;
  focus?: boolean;
  onPending: (pending: boolean) => void;
  onPreview: (template: LayoutPreview) => Promise<void> | void;
}) {
  const [pending, wait] = useState(false);
  const [failure, fail] = useState("");
  const ready = !disabled && !pending && !!code.trim();
  return (
    <form
      className="cl-discord"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        fail("");
        wait(true);
        onPending(true);
        try {
          const token = discordCode(code);
          const text = await window.hailfreq.invoke("layout:discord", token);
          await onPreview(parseLayout(text));
        } catch (error) {
          fail(note(error));
        } finally {
          wait(false);
          onPending(false);
        }
      }}
    >
      <label>
        Discord template link or code
        <input
          autoFocus={focus}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled || pending}
          value={code}
          placeholder="https://discord.new/…"
          onChange={(e) => {
            fail("");
            link(e.target.value);
          }}
        />
      </label>
      <button className="cl-primary" disabled={!ready}>
        {pending ? "Reading template…" : "Preview Discord layout"}
      </button>
      {failure && <p role="alert">{failure}</p>}
      <p>
        Preview contacts Discord without signing in. Nothing is imported until
        you confirm.
      </p>
      <details>
        <summary>Where do I find the link?</summary>
        <p>
          In Discord, open Server Settings → Server Template. Create or sync
          your template, then copy its link. An invite link won’t work.
        </p>
      </details>
    </form>
  );
}
export function CommunityLayout({
  client,
  server,
  nodes,
  startDiscord,
  initialPlan,
  close,
  changed,
}: {
  client: MatrixClient;
  server: RegistrationServer;
  nodes: HierarchyNode[];
  startDiscord?: boolean;
  initialPlan?: LayoutPreview;
  close: () => void;
  changed: (state: LayoutState) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const busyRef = useRef(false);
  const alive = useRef(false);
  const importController = useRef<AbortController | null>(null);
  const [state, setState] = useState<LayoutState>();
  const [roles, setRoles] = useState<RoleState>();
  const [page, tab] = useState<Page>(
    startDiscord || initialPlan ? "Import & export" : "Channels",
  );
  const [busy, lock] = useState(false);
  const [dirty, mark] = useState(false);
  const [discard, ask] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [partial, stop] = useState(false);
  const [source, input] = useState("");
  const [code, link] = useState("");
  const [plan, preview] = useState<LayoutPreview | undefined>(initialPlan);
  const [checked, check] = useState(false);
  const [backup, output] = useState("");
  const [name, title] = useState("");
  const [kind, chooseKind] = useState<"category" | "text" | "voice">(
    "category",
  );
  const [parent, chooseParent] = useState("");
  const [hidden, restrict] = useState(false);
  const [confirm, review] = useState(false);
  const [adopt, selectExisting] = useState("");
  function hasDraft() {
    return !!(
      dirty ||
      plan ||
      source ||
      code ||
      name ||
      confirm ||
      adopt ||
      parent ||
      hidden ||
      kind !== "category"
    );
  }
  function dismiss() {
    if (busyRef.current) return;
    if (hasDraft()) {
      ask(true);
      return;
    }
    close();
  }
  function reset() {
    input("");
    link("");
    preview(undefined);
    check(false);
    title("");
    chooseKind("category");
    chooseParent("");
    restrict(false);
    review(false);
    selectExisting("");
    mark(false);
    ask(false);
  }
  function notice(s = "") {
    setError("");
    setMessage(s);
  }
  async function load(signal?: AbortSignal) {
    const current = await registration(
      server,
      { action: "layoutState" },
      signal,
    );
    if (current.actor !== client.getUserId())
      throw Error("Account changed. Reopen channel settings.");
    const policy = current.owner
      ? await registration(server, { action: "roleState" }, signal)
      : undefined;
    if (
      policy &&
      (!policy.owner ||
        policy.actor !== current.actor ||
        policy.revision !== current.revision)
    )
      throw Error("Server changed. Refresh and try again.");
    if (!signal?.aborted && alive.current) {
      setState(current);
      setRoles(policy);
    }
  }
  useLayoutEffect(() => {
    alive.current = true;
    const d = ref.current!;
    d.showModal();
    return () => {
      alive.current = false;
      importController.current?.abort();
      d.close();
    };
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    void load(ctl.signal).catch((e) => {
      if (!ctl.signal.aborted) setError(note(e));
    });
    return () => ctl.abort();
  }, [server]);
  async function act(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    lock(true);
    notice();
    try {
      await work();
    } catch (e) {
      setError(note(e));
      setMessage("");
    } finally {
      busyRef.current = false;
      lock(false);
    }
  }
  async function save(revision: number, categories: Category[]) {
    if (!alive.current || !state?.owner || client.getUserId() !== state.actor)
      throw Error("Account changed.");
    const result = await registration(server, {
      action: "layoutSave",
      revision,
      categories,
    });
    if (
      result.actor !== state.actor ||
      !result.owner ||
      result.revision !== revision + 1
    )
      throw Error("Could not confirm the saved layout. Refresh to check.");
    return result;
  }
  function accepted(next: LayoutState, updated: RoleState, success: string) {
    if (!alive.current) return;
    reset();
    setState(next);
    setRoles({ ...updated, revision: next.revision });
    changed(next);
    notice(success);
  }
  async function edit(categories: Category[]) {
    if (!state || !roles || busyRef.current)
      throw Error("Wait for the current request.");
    busyRef.current = true;
    lock(true);
    notice();
    try {
      const saved = await save(state.revision, categories);
      accepted(saved, roles, "Channel settings saved.");
    } finally {
      busyRef.current = false;
      lock(false);
    }
  }
  const managed = state?.categories ?? [];
  const other = nodes.filter(
    (n) =>
      n.type === "net" && !n.isBroadcast && !managed.some((c) => c.id === n.id),
  );
  const selected = other.find((n) => n.id === adopt);
  const duplicate =
    kind === "category"
      ? [...nodes, ...managed].some(
          (c) => c.name.toLowerCase() === name.trim().toLowerCase(),
        )
      : managed
          .find((c) => c.id === parent)
          ?.channels.some(
            (h) => h.name.toLowerCase() === name.trim().toLowerCase(),
          );
  const issues =
    plan && state && roles
      ? conflicts(
          plan.layout,
          state,
          roles,
          nodes.map((n) => n.name),
        )
      : [];
  async function create() {
    if (!state || !roles || !confirm || partial) return;
    const live = await registration(server, { action: "layoutState" });
    if (
      live.actor !== state.actor ||
      !live.owner ||
      live.revision !== state.revision
    )
      throw Error("Refresh before changing the layout.");
    const clean = name.trim();
    const rules: Rules = hidden ? { "@everyone": { view: false } } : {};
    let id = "";
    let next = [...managed];
    try {
      if (adopt) {
        if (!selected) throw Error("Net is no longer available.");
        next.push({
          name: selected.name,
          id: selected.id,
          rules: {},
          channels: selected.children.flatMap((c) =>
            c.type === "text" || (c.type === "voice" && c.voiceRoomId === c.id)
              ? [
                  {
                    id: c.id,
                    name: c.name,
                    kind: c.type as "text" | "voice",
                    rules: {},
                    synced: true,
                  },
                ]
              : [],
          ),
        });
      } else {
        if (!clean || duplicate || (!parent && kind !== "category"))
          throw Error("Check the room name and parent.");
        id = await createLayoutRoom(client, clean, kind);
        if (kind === "category")
          next.push({ id, name: clean, rules, channels: [] });
        else {
          await linkLayoutRoom(client, parent, id);
          next = managed.map((c) =>
            c.id === parent
              ? {
                  ...c,
                  channels: [
                    ...c.channels,
                    {
                      id,
                      name: clean,
                      kind,
                      rules: hidden
                        ? {
                            ...c.rules,
                            "@everyone": {
                              ...c.rules["@everyone"],
                              view: false,
                            },
                          }
                        : {},
                      synced: !hidden,
                    },
                  ],
                }
              : c,
          );
        }
      }
      const saved = await save(state.revision, next);
      accepted(
        saved,
        roles,
        adopt ? "Net added to channel settings." : "Private room created.",
      );
    } catch (e) {
      if (!adopt) {
        stop(true);
        throw Error(
          `Creation not fully confirmed. ${id ? "Private room: " + id : ""} Check the room list before retrying. No invitations were sent.`,
        );
      }
      throw e;
    }
  }
  async function importPlan() {
    if (!state || !roles || !plan || !checked || issues.length || partial)
      return;
    const controller = new AbortController();
    importController.current = controller;
    let latest = roles;
    try {
      const result = await provision(plan.layout, {
        client,
        state,
        roles,
        progress: setMessage,
        signal: controller.signal,
        refresh: () => registration(server, { action: "layoutState" }),
        save,
        add: async (revision, role) => {
          if (!alive.current) throw Error("Settings closed");
          latest = await registration(server, {
            action: "roleEdit",
            revision,
            op: "create",
            role,
          });
          return latest;
        },
      });
      accepted(result, latest, "Layout imported.");
      output("");
    } catch (e) {
      stop(true);
      throw e;
    } finally {
      importController.current = null;
    }
  }
  function showPlan(text: string | LayoutPreview) {
    preview(typeof text === "string" ? parseLayout(text) : text);
    check(false);
    input("");
    link("");
    output("");
  }
  const owner = state?.owner && roles;
  return (
    <dialog
      ref={ref}
      className="cl-panel"
      aria-label="Channel settings"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <header className="cl-header">
        <div>
          <small>COMMUNITY · {new URL(server.url).host}</small>
          <h2>Channel settings</h2>
        </div>
        <div className="cl-buttons">
          <button
            disabled={busy || hasDraft()}
            onClick={() =>
              void act(async () => {
                await load();
                stop(false);
              })
            }
          >
            Refresh
          </button>
          <button
            disabled={busy}
            aria-label="Close channel settings"
            onClick={dismiss}
          >
            ✕
          </button>
        </div>
      </header>
      {owner && (
        <nav className="cl-tabs">
          {pages.map((p) => (
            <button
              disabled={busy || hasDraft()}
              key={p}
              aria-current={page === p ? "page" : undefined}
              onClick={() => {
                tab(p);
                notice();
                output("");
              }}
            >
              {p}
            </button>
          ))}
        </nav>
      )}
      {(message || error) && (
        <p className="cl-status" role={error ? "alert" : "status"}>
          {error || message}
        </p>
      )}
      {discard && (
        <section className="cl-notice">
          <strong>Discard the unsaved draft and close?</strong>
          <div className="cl-buttons">
            <button onClick={() => ask(false)}>Keep editing</button>
            <button onClick={close}>Discard and close</button>
          </div>
        </section>
      )}
      <div className="cl-content" inert={discard || undefined}>
        {!state && !error && <p>Loading your server…</p>}
        {state && !owner && (
          <p>
            Only the community owner can edit the server layout. Open Community
            roles to check ownership.
          </p>
        )}
        {owner &&
          state &&
          roles &&
          (page === "Permissions" ? (
            <LayoutEditor
              state={state}
              roles={roles}
              dirty={mark}
              save={edit}
              inspect={(roomId, subject) =>
                registration(server, {
                  action: "layoutInspect",
                  roomId,
                  subject,
                })
              }
            />
          ) : page === "Moderation" ? (
            <ChannelModeration
              client={client}
              state={state}
              roles={roles}
              dirty={mark}
              save={edit}
            />
          ) : page === "Channels" ? (
            <div className="cl-grid">
              <section>
                <h3>Managed categories</h3>
                <p>
                  Each category is a private Matrix Space. Choose Permissions to
                  change order and access.
                </p>
                {!managed.length && (
                  <p className="cl-empty">
                    Create a category, bring in an existing net or import a
                    Discord template.
                  </p>
                )}
                {managed.map((c) => (
                  <article key={c.id}>
                    <strong>
                      <bdi>{c.name}</bdi>
                    </strong>
                    <small> · {c.channels.length} channels</small>
                    {c.channels.map((h) => (
                      <div className="cl-row" key={h.id}>
                        <span>{h.kind === "text" ? "#" : "◖))"}</span>
                        <bdi>{h.name}</bdi>
                        <small>{h.synced ? "Synced" : "Independent"}</small>
                      </div>
                    ))}
                  </article>
                ))}
              </section>
              <section>
                <fieldset disabled={busy || partial || confirm}>
                  <h3>New category or channel</h3>
                  <label>
                    Type
                    <select
                      value={kind}
                      disabled={!!adopt}
                      onChange={(e) =>
                        chooseKind(e.target.value as typeof kind)
                      }
                    >
                      <option value="category">Category</option>
                      <option value="text">Text channel</option>
                      <option value="voice">Voice channel</option>
                    </select>
                  </label>
                  {kind !== "category" && (
                    <label>
                      Category
                      <select
                        value={parent}
                        onChange={(e) => chooseParent(e.target.value)}
                      >
                        <option value="">Select a category</option>
                        {managed.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Name
                    <input
                      aria-label="New room name"
                      maxLength={80}
                      disabled={!!adopt}
                      value={name}
                      onChange={(e) => title(e.target.value)}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      disabled={!!adopt}
                      checked={hidden}
                      onChange={(e) => restrict(e.target.checked)}
                    />{" "}
                    Deny View to @everyone
                  </label>
                  <p>
                    Invite only, even with View enabled. Denying View makes a
                    new channel independent and keeps any role-specific
                    exceptions copied from its category.
                  </p>
                  {duplicate && (
                    <p role="alert">That name is already in use.</p>
                  )}
                  <button
                    className="cl-primary"
                    disabled={
                      !name.trim() ||
                      !!adopt ||
                      duplicate ||
                      (kind !== "category" && !parent)
                    }
                    onClick={() => review(true)}
                  >
                    Review creation
                  </button>
                  {other.length > 0 && (
                    <>
                      <hr />
                      <h3>Manage an existing net</h3>
                      <label>
                        Net
                        <select
                          value={adopt}
                          disabled={!!name || hidden || !!parent}
                          onChange={(e) => selectExisting(e.target.value)}
                        >
                          <option value="">Choose an existing net</option>
                          {other.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} · {c.id}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p>
                        Includes joined text and independent voice rooms. Legacy
                        voice shares the category call. Only adopt private,
                        encrypted rooms you control.
                      </p>
                      <button disabled={!adopt} onClick={() => review(true)}>
                        Review net
                      </button>
                    </>
                  )}
                </fieldset>
                {confirm && (
                  <article>
                    <strong>
                      {adopt
                        ? "Manage " + selected?.name
                        : "Create " + kind + ": " + name}
                      ?
                    </strong>
                    <p>
                      No member is automatically invited or joined. After
                      creation, use the channel guide for voice key setup.
                    </p>
                    <button
                      className="cl-primary"
                      disabled={busy || partial}
                      onClick={() => void act(create)}
                    >
                      Confirm
                    </button>
                  </article>
                )}
                {hasDraft() && (
                  <button disabled={busy} onClick={reset}>
                    Cancel
                  </button>
                )}
              </section>
            </div>
          ) : (
            <div className={plan ? "cl-grid cl-planned" : "cl-grid"}>
              <section>
                {!plan && (
                  <>
                    <h3>Import from Discord</h3>
                    <DiscordTemplateForm
                      code={code}
                      link={link}
                      focus
                      disabled={busy || !!source || partial}
                      onPending={(flag) => {
                        busyRef.current = flag;
                        lock(flag);
                        if (flag) notice();
                      }}
                      onPreview={showPlan}
                    />
                    <details className="cl-files">
                      <summary>Import a JSON file or paste JSON</summary>
                      <fieldset disabled={busy || partial || !!code}>
                        <p>
                          Use a Discord template response or Hailing Frequency
                          backup. Clear the link above to use a file instead.
                        </p>
                        <label>
                          Template JSON
                          <textarea
                            aria-label="Template JSON"
                            rows={4}
                            value={source}
                            maxLength={1048577}
                            onChange={(e) => input(e.target.value)}
                          />
                        </label>
                        <input
                          type="file"
                          accept="application/json,.json"
                          aria-label="Open layout file"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file)
                              void act(async () => {
                                if (file.size > 1048576)
                                  throw Error("File exceeds 1 MiB.");
                                showPlan(await file.text());
                              });
                          }}
                        />
                        <button
                          className="cl-primary"
                          disabled={!source.trim() || !!code}
                          onClick={() => void act(async () => showPlan(source))}
                        >
                          Preview layout
                        </button>
                      </fieldset>
                    </details>
                  </>
                )}
                {plan && <h3>Review your layout</h3>}
                {hasDraft() && (
                  <button disabled={busy} onClick={reset}>
                    Discard preview
                  </button>
                )}
                {!plan && (
                  <>
                    <hr />
                    <h3>Save a layout backup</h3>
                    <p>
                      Managed categories, rooms, roles and compatible rules
                      only. Not messages, keys, accounts, assignments,
                      privileged grants or external rooms. Member and
                      starter-role overrides must be resolved before export.
                    </p>
                    <button
                      disabled={busy || !!plan}
                      onClick={() =>
                        void act(async () => {
                          const data = exportLayout({
                            version: 1,
                            name: "Community",
                            categories: managed,
                            roles: roles.roles,
                          });
                          output(data);
                        })
                      }
                    >
                      Export layout
                    </button>
                    {backup && (
                      <>
                        <textarea
                          aria-label="Layout backup"
                          value={backup}
                          readOnly
                          rows={5}
                          onFocus={(e) => e.target.select()}
                        />
                        <button onClick={() => download(backup)}>
                          Download JSON
                        </button>
                      </>
                    )}
                  </>
                )}
              </section>
              <section>
                {plan ? (
                  <>
                    <Review plan={plan} />
                    {issues.map((issue) => (
                      <p role="alert" key={issue}>
                        {issue}
                      </p>
                    ))}
                    <div className="cl-confirm">
                      <p>
                        Creates new roles and private, encrypted rooms. No
                        messages or users are copied. Nothing is overwritten. If
                        interrupted, completed steps remain. Large imports can
                        take several minutes. If the server rate-limits room
                        creation, keep this window open while the importer
                        waits.
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          disabled={busy || !!issues.length}
                          checked={checked}
                          onChange={(e) => check(e.target.checked)}
                        />{" "}
                        I reviewed the layout and warnings
                      </label>
                      <button
                        className="cl-primary"
                        disabled={
                          busy || partial || !checked || !!issues.length
                        }
                        onClick={() => void act(importPlan)}
                      >
                        Import as new rooms
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h3>Review before applying</h3>
                    <p className="cl-empty">
                      Preview the category tree, role colors, permission
                      mappings and warnings here. No changes until you confirm.
                    </p>
                  </>
                )}
              </section>
            </div>
          ))}
      </div>
    </dialog>
  );
}
