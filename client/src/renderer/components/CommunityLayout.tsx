import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { RoleState } from "../matrix/communityRoles";
import { registration, type RegistrationServer } from "../matrix/registration";
import {
  channelRights,
  type LayoutState,
  type LayoutPreview,
  type Category,
  type ChannelAccess,
  type Rules,
} from "../matrix/layoutTypes";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import { parseLayout, exportLayout, discordCode } from "../matrix/layoutImport";
import {
  provision,
  createLayoutRoom,
  linkLayoutRoom,
} from "../matrix/layoutApply";
import { accessChanges } from "../matrix/channelAccess";
import { ManagedVoice } from "./ManagedVoice";
import { setupManagedVoice } from "../matrix/managedVoice";
import { ChannelOrganizer } from "./ChannelOrganizer";
import { reviewImport, snapshot, type ImportMode } from "../matrix/layoutMerge";
import { LayoutEditor } from "./LayoutEditor";
import { ChannelModeration } from "./ChannelModeration";
import "./communityLayout.css";

const pages = [
  "Channels",
  "Create",
  "Permissions",
  "Moderation",
  "Voice setup",
  "Import & export",
] as const;
type Page = (typeof pages)[number];
export type LayoutStart =
  "channels" | "Voice setup" | "Create" | "discord" | "Permissions" | "Moderation" | "backup";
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
function Review({
  plan,
  actions,
}: {
  plan: LayoutPreview;
  actions: ReturnType<typeof reviewImport>;
}) {
  const { warnings, source } = plan;
  const { layout, targets, kept, keepRoles } = actions;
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
            {keepRoles.has(r.id) ? (
              <small>
                {" "}
                · Reuse · <bdi>{keepRoles.get(r.id)}</bdi>
              </small>
            ) : (
              " · New"
            )}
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
          {targets.has(c.id) ? (
            <p>
              Keep category · <bdi>{targets.get(c.id)!.id}</bdi>
            </p>
          ) : (
            <>
              <small>New category</small>
              <RuleSummary rules={readable(c.rules)} />
            </>
          )}
          {c.channels.map((h) => (
            <div key={h.id} className="cl-row">
              <span>{h.kind === "text" ? "#" : "◖))"}</span>
              <bdi>{h.name}</bdi>
              <small>
                {h.kind} ·{" "}
                {kept.has(h.id)
                  ? "Keep existing"
                  : actions.recover.has(h.id)
                    ? "Recover · Independent"
                    : h.synced
                      ? "New · Synced"
                      : "New · Independent"}
              </small>
              {!kept.has(h.id) && <RuleSummary rules={readable(h.rules)} />}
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
  connected,
  start,
  startDiscord,
  initialPlan,
  openRoles,
  close,
  changed,
}: {
  client: MatrixClient;
  server: RegistrationServer;
  nodes: HierarchyNode[];
  connected: boolean;
  start?: LayoutStart;
  startDiscord?: boolean;
  initialPlan?: LayoutPreview;
  openRoles: () => void;
  close: () => void;
  changed: (state: LayoutState) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const busyRef = useRef(false);
  const inVoice = useRef(connected);
  useLayoutEffect(() => { inVoice.current = connected; }, [connected]);
  const alive = useRef(false);
  const importController = useRef<AbortController | null>(null);
  const [state, setState] = useState<LayoutState>();
  const [roles, setRoles] = useState<RoleState>();
  const latestLoad = useRef(0);
  const [confirmed, setConfirmed] = useState<{
    client: MatrixClient; server: RegistrationServer; url: string; actor: string;
  }>();
  const roleSidebar = confirmed?.client === client && confirmed.server === server &&
    confirmed.url === server.url && confirmed.url === client.getHomeserverUrl() &&
    confirmed.actor === state?.actor && confirmed.actor === client.getUserId();
  const [page, tab] = useState<Page>(
    startDiscord || initialPlan || start === "discord" || start === "backup"
      ? "Import & export"
      : start === "Voice setup" || start === "Permissions" || start === "Moderation" || start === "Create"
        ? start
        : "Channels",
  );
  const [busy, lock] = useState(false);
  const [dirty, mark] = useState(false);
  const [discard, ask] = useState(false);
  const [message, setMessage] = useState("");
  const [unfinished, setUnfinished] = useState<{
    layout: LayoutState;
    client: MatrixClient;
    server: RegistrationServer;
    ids: Set<string>;
    unconfirmed: number;
  }>();
  const [error, setError] = useState("");
  const [partial, stop] = useState(false);
  const [source, input] = useState("");
  const [code, link] = useState("");
  const [plan, preview] = useState<LayoutPreview | undefined>(initialPlan);
  const [submitted, submit] = useState<ReturnType<typeof reviewImport>>();
  const [mode, setMode] = useState<ImportMode>("new");
  const [reviewed, check] = useState<string>();
  const [approvedNets, approveNets] = useState<string>();
  const [approvedLinked, approveLinked] = useState<string>();
  function chooseMode(value: ImportMode) {
    submit(undefined);
    setMode(value);
    check(undefined);
    approveNets(undefined);
    approveLinked(undefined);
  }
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
    chooseMode("new");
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
    const request = ++latestLoad.current;
    const active = () => request === latestLoad.current && alive.current && !signal?.aborted;
    setConfirmed(undefined);
    // Listings alone don't prove category View enforcement. Never block editing on info.
    const url = server.url;
    const support = registration({ url }, { action: "info" }, signal).then(
      (info) => info.roleSidebar === true,
      () => false,
    );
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
    if (active()) {
      setState(current);
      setRoles(policy);
      if (policy) void support.then((supported) => {
        if (supported && active()) setConfirmed({ client, server, url, actor: current.actor });
      });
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
  }, [client, server, server.url]);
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
  async function saveAccess(access: ChannelAccess) {
    if (
      !alive.current ||
      !state?.owner ||
      !state.channelAccess ||
      !roles ||
      busyRef.current ||
      client.getUserId() !== state.actor
    )
      throw Error("Reopen channel settings.");
    busyRef.current = true;
    lock(true);
    notice();
    try {
      const next = await registration(server, {
        action: "layoutAccess",
        revision: state.revision,
        ...access,
      });
      if (
        !next.owner ||
        next.actor !== state.actor ||
        client.getUserId() !== state.actor ||
        next.revision !== state.revision + 1 ||
        !next.channelAccess ||
        snapshot(state.categories) !== snapshot(next.categories) ||
        accessChanges(state.categories, access, next.channelAccess).length
      )
        throw Error("Could not confirm channel access.");
      accepted(next, roles, "Channel access saved.");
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
  const actions =
    submitted ??
    (plan && state && roles
      ? reviewImport(client, plan.layout, state, roles, mode)
      : null);
  const issues = actions?.issues ?? [];
  const checked = !!actions && reviewed === actions.key;
  const manageNets = !!actions && approvedNets === actions.key;
  const recoverLinked = !!actions && approvedLinked === actions.key;
  const needsApproval =
    (!!actions?.adopt.length && !manageNets) ||
    (!!actions?.recover.size && !recoverLinked);
  const collides = issues.some((s) => s.includes("already exists:"));
  async function setupCalls(
    layout: LayoutState,
    ids: Set<string>,
    mode: "create" | "import" | "repair" | "resume",
    previousPending = 0,
  ) {
    const fresh = mode !== "repair";
    if (!ids.size) return "";
    const unsent = new Set<string>();
    const generation = latestLoad.current;
    const { prepared, ready, pending: remaining } = await setupManagedVoice(client, layout, ids, {
      fresh,
      // A just-created, owner-only room cannot be the existing call. Keep
      // the disconnect requirement for repairs, which can rotate a live key.
      allowed: () => alive.current && generation === latestLoad.current &&
        server.url === client.getHomeserverUrl() && (fresh || !inVoice.current),
      unsent: id => unsent.add(id),
      refresh: () => registration(server, { action: "layoutState" }),
      progress: setMessage,
    });
    // A resumed batch must not turn an unrelated unconfirmed send into success.
    const pending = previousPending + remaining;
    if (fresh && alive.current && generation === latestLoad.current) {
      setUnfinished(unsent.size ? {
        layout, client, server, ids: unsent, unconfirmed: pending - unsent.size,
      } : undefined);
      if (!pending) return mode === "import" ? "" : "Encrypted voice ready.";
    }
    return `Voice: ${prepared} prepared · ${ready} already ready · ${pending} pending.` +
      (pending > unsent.size ? " Check Voice setup after sync. Don’t recreate rooms." : "");
  }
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
      const setup = !adopt && kind === "voice" ? await setupCalls(saved, new Set([id]), "create") : "";
      accepted(saved, roles, adopt ? "Net added to channel settings." : `Private room created. ${setup}`.trim());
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
    if (
      !state ||
      !roles ||
      !plan ||
      !checked ||
      needsApproval ||
      issues.length ||
      partial
    )
      return;
    if (!actions) return;
    submit(actions);
    const controller = new AbortController();
    importController.current = controller;
    let latest = roles;
    try {
      const createdVoice = new Set<string>();
      const result = await provision(plan.layout, {
        createdVoice,
        mode,
        reviewedKey: reviewed,
        importRoom: (room) =>
          registration(
            server,
            { action: "layoutCreate", ...room },
            controller.signal,
          ),
        manageNets,
        recoverLinked,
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
      const setup = await setupCalls(result, createdVoice, "import");
      const success = mode === "merge" ? "Layout merged." : "Layout imported.";
      accepted(result, latest, `${success} ${setup}`.trim());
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
    chooseMode("new");
    input("");
    link("");
    output("");
  }
  const owner = state?.owner && roles;
  const native = start === "backup";
  const discord = (
    <>
      <h3>Import from Discord</h3>
      <DiscordTemplateForm
        code={code}
        link={link}
        focus={!native}
        disabled={busy || !!source || partial}
        onPending={(flag) => {
          busyRef.current = flag;
          lock(flag);
          if (flag) notice();
        }}
        onPreview={showPlan}
      />
    </>
  );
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
                if (p === "Voice setup") setUnfinished(undefined);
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
      {unfinished && !busy && state === unfinished.layout && client === unfinished.client &&
        server === unfinished.server && (page === "Create" || page === "Import & export") && (
        <section className="cl-notice">
          <p>Saved. Finish encryption for {unfinished.ids.size} new voice {unfinished.ids.size === 1 ? "channel" : "channels"} here.
            This won’t create another room or repeat the import.</p>
          <button disabled={hasDraft()} onClick={() => void act(async () => {
            const status = await setupCalls(unfinished.layout, unfinished.ids, "resume", unfinished.unconfirmed);
            notice(status);
          })}>Finish encrypted setup</button>
        </section>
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
          <div className="cl-grid">
            <section className="cl-empty">
              <h3>Looking for Discord import?</h3>
              <p>
                Only the community owner can edit channels or import a Discord
                template. If no owner is set, a server administrator can choose
                one in Community roles. The owner will then see Import from
                Discord under Server settings → Channels.
              </p>
              <button disabled={busy || hasDraft()} onClick={openRoles}>
                Open Community roles
              </button>
            </section>
          </div>
        )}
        {owner &&
          state &&
          roles &&
          (page === "Permissions" ? (
            <LayoutEditor
              state={state}
              roles={roles}
              roleSidebar={roleSidebar}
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
          ) : page === "Voice setup" ? (
            <ManagedVoice
              key={`${state.actor}:${state.revision}`}
              client={client} state={state} busy={busy} connected={connected}
              prepare={ids => act(async () => notice(await setupCalls(state, new Set(ids), "repair")))}
            />
          ) : page === "Channels" ? (
            <ChannelOrganizer
              key={`${state.actor}:${state.revision}`}
              state={state}
              roles={roles}
              roleSidebar={roleSidebar}
              dirty={mark}
              busy={busy}
              saveOrder={edit}
              saveAccess={saveAccess}
            />
          ) : page === "Create" ? (
            <div className="cl-grid">
              <section>
                <h3>Managed categories</h3>
                <p>
                  Choose Channels to reorder, archive or list rooms. Choose
                  Permissions to edit View and other rights.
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
                      aria-label="Type"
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
                        aria-label="Category"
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
                      No member is automatically invited or joined. New voice
                      channels get encrypted setup after saving.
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
                    {native ? <h3>Restore a layout backup</h3> : discord}
                    <details className="cl-files" open={native}>
                      <summary>Import a JSON file or paste JSON</summary>
                      <fieldset disabled={busy || partial || !!code}>
                        <p>
                          {native
                            ? "Preview your Hailing Frequency backup. Merge missing rooms or add separate copies. Existing rooms are not replaced."
                            : "Use a Discord template response or Hailing Frequency backup. Clear the link above to use a file instead."}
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
                {plan && partial && mode === "merge" && (
                  <section className="cl-warnings">
                    <p>
                      Wait for Matrix to sync. Check the IDs above before
                      continuing. Unlinked rooms cannot be recovered here.
                    </p>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await load();
                          chooseMode("merge");
                          stop(false);
                          setMessage(error);
                        })
                      }
                    >
                      Refresh for a new review
                    </button>
                  </section>
                )}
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
                      Managed categories, active rooms, roles and compatible
                      rules only. Excludes archived rooms and directory
                      listings. Not messages, keys, accounts, assignments,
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
                            categories: managed.map((c) => ({
                              ...c,
                              channels: c.channels.filter(
                                (h) =>
                                  !state.channelAccess?.archived.includes(h.id),
                              ),
                            })),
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
                    {native && discord}
                  </>
                )}
              </section>
              <section>
                {plan && actions ? (
                  <>
                    {(collides || mode !== "new") && (
                      <article className="cl-resolve">
                        <h3>Some names are already in use</h3>
                        <p>
                          Keep your existing rooms, or import a separate set
                          with numbered names. Neither option deletes rooms or
                          replaces history.
                        </p>
                        <div
                          className="cl-buttons"
                          role="group"
                          aria-label="Resolve matching names"
                        >
                          <button
                            disabled={busy || partial}
                            aria-pressed={mode === "merge"}
                            onClick={() => chooseMode("merge")}
                          >
                            Merge missing rooms
                          </button>
                          <button
                            disabled={busy || partial}
                            aria-pressed={mode === "copy"}
                            onClick={() => chooseMode("copy")}
                          >
                            Import separate copies
                          </button>
                        </div>
                        {mode === "merge" && (
                          <>
                            <p>
                              Match channels by category, name and type. Keep
                              existing permissions and order. New channels
                              inside a matched category use independent template
                              rules, not the existing category’s rules.
                            </p>
                            {!!actions.keepRoles.size && (
                              <p>
                                Matching roles keep their members and
                                privileges. Template rules for these roles will
                                apply to new rooms. Check who holds each role.
                              </p>
                            )}
                            {!!actions.recover.size && (
                              <section className="cl-warnings">
                                <strong>
                                  Linked channels outside Channel settings
                                </strong>
                                <p>
                                  Only recover rooms you created during an
                                  interrupted import. Compare the exact IDs.
                                  Independent template rules will apply,
                                  including any access granted to existing
                                  roles. Nobody will be invited.
                                </p>
                                {[...actions.recover.values()].map((h) => (
                                  <p key={h.id}>
                                    Parent <bdi>{h.parentId}</bdi> · {h.kind} ·{" "}
                                    <bdi>{h.name}</bdi> · <bdi>{h.id}</bdi>
                                  </p>
                                ))}
                                <label>
                                  <input
                                    type="checkbox"
                                    disabled={
                                      busy || partial || !!issues.length
                                    }
                                    checked={recoverLinked}
                                    onChange={(e) => {
                                      approveLinked(
                                        e.target.checked
                                          ? actions.key
                                          : undefined,
                                      );
                                      check(undefined);
                                    }}
                                  />
                                  Recover the listed linked channels with
                                  template rules
                                </label>
                              </section>
                            )}
                            {!!actions.adopt.length && (
                              <section className="cl-warnings">
                                <strong>
                                  Existing nets outside Channel settings
                                </strong>
                                {actions.adopt.map((net) => (
                                  <p key={net.id}>
                                    <bdi>{net.name}</bdi> · <bdi>{net.id}</bdi>{" "}
                                    ·{" "}
                                    {net.channels
                                      .map((ch) => ch.name)
                                      .join(", ")}
                                  </p>
                                ))}
                                <p>
                                  First, manage these nets and their listed
                                  rooms using default channel rules. This can
                                  restrict invitations and moderation. Their
                                  main voice calls stay on the net. Management
                                  remains in effect even if a later step fails.
                                </p>
                                <label>
                                  <input
                                    type="checkbox"
                                    disabled={
                                      busy || partial || !!issues.length
                                    }
                                    checked={manageNets}
                                    onChange={(e) => {
                                      approveNets(
                                        e.target.checked
                                          ? actions.key
                                          : undefined,
                                      );
                                      check(undefined);
                                    }}
                                  />
                                  Manage the listed existing nets
                                </label>
                              </section>
                            )}
                          </>
                        )}
                        {mode === "copy" && (
                          <p>
                            Matching categories and roles are renamed below. All
                            template rooms will be created, including matches.
                          </p>
                        )}
                      </article>
                    )}
                    {(!collides || mode !== "new") && !issues.length && (
                      <strong role="status">
                        To add: {actions.newCategories} categories ·{" "}
                        {actions.newChannels} channels ·{" "}
                        {actions.newRoles.length} roles
                        {mode === "merge" &&
                          ` · Keep: ${actions.kept.size} channels`}
                        {!!actions.recover.size &&
                          ` · Recover: ${actions.recover.size} channels`}
                      </strong>
                    )}
                    {issues.map((issue) => (
                      <p role="alert" key={issue}>
                        {issue}
                      </p>
                    ))}
                    <Review plan={plan} actions={actions} />
                    <div className="cl-confirm">
                      <p>
                        New rooms are private. New voice channels get encrypted setup after saving. No messages or
                        users are copied. Nothing is overwritten. If
                        interrupted, completed steps remain. Keep this window
                        open.
                        {actions.total > 0 &&
                          (state?.importRooms
                            ? " Paced server import · about one new room per second, plus server processing time."
                            : " Standard Matrix import · this server may take about a minute per room after the initial burst. The template is already loaded.")}
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          disabled={
                            busy || partial || needsApproval || !!issues.length
                          }
                          checked={checked}
                          onChange={(e) =>
                            check(e.target.checked ? actions.key : undefined)
                          }
                        />{" "}
                        I reviewed the layout and warnings
                      </label>
                      <button
                        className="cl-primary"
                        disabled={
                          busy ||
                          partial ||
                          needsApproval ||
                          !checked ||
                          !!issues.length
                        }
                        onClick={() => void act(importPlan)}
                      >
                        {mode === "merge"
                          ? actions.recover.size
                            ? "Recover channels and apply merge"
                            : actions.total
                              ? "Add missing rooms"
                              : "Add missing roles"
                          : "Import as new rooms"}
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
