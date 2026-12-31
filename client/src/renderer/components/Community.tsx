/// <reference types="vite/client" />
import { useLayoutEffect, useState, useRef, useSyncExternalStore, useId, type CSSProperties } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import type { Operation } from "../matrix/operationTypes";
import { readRollCall } from "../matrix/rollCall";
import { canAddChannel } from "../matrix/loungeSetup";
import { OperationStart } from "./OperationCalendar";
import { channelMenu } from "../matrix/roleSidebar";
import { useRoleJoin } from "./RoleChannelJoin";
import type { ChannelRefresh } from "../matrix/layoutRefresh";
import type { Listings, LoungeLayout } from "../matrix/layoutTypes";
import { StationInvites } from "./StationSetup";
import { OpsIcon } from "./OperationsNav";
import { LoungeDialog } from "./LoungeDialog";
import type { Transmission } from "../voice/transmission";
import type { useCommunityRadio } from "../voice/useCommunityRadio";
import { routeLabel, type Route } from "./communityModel";
import type { LoungePanes } from "./LoungePanes";
import "./community.css";

// Optional local art. The standard source build works without guild artwork.
const art = import.meta.glob("../../../radio/rpk/{mark,hull,bezel,rail}.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
export function skinArt(): CSSProperties {
  const fields: Record<string, string> = {};
  for (const [path, url] of Object.entries(art)) {
    const name = path.split("/").pop()!.split(".")[0];
    fields[name === "rail" ? "--hf-rail-art" : `--hf-${name}`] =
      `url("${url}")`;
  }
  return fields as CSSProperties;
}
export function Initial({ name }: { name: string }) {
  return (
    <span className="hf-initial" aria-hidden="true">
      {Array.from(name.replace(/^@/, ""))[0]?.toUpperCase() || "·"}
    </span>
  );
}
const noMeter = () => null;
const noUpdates = () => () => {};
const inputName = { hold: "Push to talk", toggle: "Toggle", open: "Open mic", voice: "Voice activation" };
const txLabels = {
  starting: "Starting TX", sending: "Transmitting", quiet: "No mic signal",
  failed: "TX failed", unknown: "TX unverified", ready: "Talk · PTT ready",
  muted: "Talk · muted", listen: "Listen only", busy: "Updating voice",
};
interface RadioProps {
  meter?: Transmission;
  radio: ReturnType<typeof useCommunityRadio>;
  rooms: Route[];
  tx: boolean;
  participants: ReadonlyMap<string, readonly string[]>;
  speakers: ReadonlyMap<string, ReadonlySet<string>>;
  me: string;
  display: (id: string) => string;
}
function Members({ id, info }: { id: string; info: RadioProps }) {
  const { participants, display, speakers, me, radio } = info;
  const people = participants.get(id) ?? [];
  const primary = radio.state.primary === id;
  const source = primary && !radio.state.muted ? info.meter : undefined;
  const localPhase = () => {
    const current = source?.snapshot();
    return current?.room === id ? current.phase : null;
  };
  // Only re-render the roster when the state changes, not on every level sample.
  const phase = useSyncExternalStore(source?.subscribe ?? noUpdates, localPhase, localPhase);
  if (!people.length)
    return (
      <p className="hf-note">
        {primary || radio.state.listeners.includes(id)
          ? "Connecting…"
          : "Talk or listen to see who’s here."}
      </p>
    );
  return (
    <ul className="hf-attendees">
      {people.map((uid) => {
        const self = me === uid,
          speaking = self ? phase === "sending" : speakers.get(id)?.has(uid);
        const status = speaking
          ? "Speaking"
          : !self
            ? "Connected"
            : !primary
              ? "Listen only"
              : radio.state.muted
                ? "Muted"
                : phase ? txLabels[phase] : radio.mode === "voice" ? "Listening for voice" : radio.mode === "open" ? "Open mic ON" : "PTT ready";
        return (
          <li key={uid} data-speaking={!!speaking} title={uid}>
            <Initial name={display(uid)} />
            <bdi>
              {display(uid)}
              {self ? " · you" : ""}
            </bdi>
            <small>
              {speaking && <span className="hf-speaking-bars" aria-hidden="true"><i /><i /><i /><i /></span>}
              {status}
            </small>
          </li>
        );
      })}
    </ul>
  );
}
function VoiceRow({ room, info }: { room: Route; info: RadioProps }) {
  const [expanded, toggle] = useState(true);
  const {
    radio: { controller, state },
    rooms,
  } = info;
  const { id, name, priority } = room;
  const isTalk = state.primary === id,
    listen = state.listeners.includes(id);
  const label =
    rooms.filter((r) => r.name === name).length > 1
      ? routeLabel(rooms, id)
      : name;
  return (
    <section className="hf-voice" aria-label={routeLabel(rooms, id)}>
      <div>
        <button
          className="hf-fold"
          title={label}
          aria-label={label}
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            stroke="currentColor"
            fill="none"
          >
            <path d={expanded ? "M2 4l4 4 4-4" : "M4 2l4 4-4 4"} />
          </svg>
          <bdi>{name}</bdi>
          {(listen || isTalk) && <i aria-label="Connected" />}
        </button>
        {isTalk ? (
          <button
            className="hf-small hf-chosen"
            onClick={() => void controller.current?.leave(id)}
            aria-label={`Leave talk room ${label}`}
            disabled={state.busy}
            title="Leave this talk room"
          >
            Talk net ×
          </button>
        ) : (
          <>
            <button
              className="hf-small"
              aria-label={`Talk in ${label}`}
              disabled={state.busy || !controller.current}
              onClick={() => void controller.current?.talk(id, priority)}
            >
              Talk
            </button>
            <button
              className="hf-small"
              data-listen={listen}
              aria-label={
                listen ? `Stop listening to ${label}` : `Listen to ${label}`
              }
              disabled={state.busy || !controller.current}
              onClick={() =>
                void (listen
                  ? controller.current?.leave(id)
                  : controller.current?.listen(id, priority))
              }
            >
              {listen ? "Stop" : "Listen"}
            </button>
          </>
        )}
      </div>
      {expanded && <Members info={info} id={id} />}
    </section>
  );
}
interface NavProps {
  profile?: import("../matrix/communityProfile").CommunityProfile | null;
  chooseInterests?: () => void;
  showSettings: () => void;
  showLayout: (start?: "channels" | "Create") => void;
  browse: () => void;
  listings?: Listings;
  channelRefresh?: ChannelRefresh;
  refreshChannels: () => void;
  layout?: LoungeLayout;
  hasInvite: boolean;
  client: MatrixClient;
  server: string;
  nodes: HierarchyNode[];
  selected: string | null;
  info: RadioProps;
  operations: Operation[];
  event: Operation | null;
  open: (id: string) => void;
  select: (net: string, id: string) => void;
  openJoinedText?: (id: string) => void;
  calendar: () => void;
  hangar: () => void;
  organizations: () => void;
  ops: () => void;
  create: () => void;
  newNet: () => void;
  add: (net: string) => void;
  invite: (net: HierarchyNode) => void;
  guide: () => void;
  drawer: boolean;
  close: () => void;
}
const refreshMessage = {
  refreshing: "Refreshing channels…",
  delayed: "Channel refresh delayed. The server is busy. Retrying automatically within about a minute.",
  error: "Could not refresh channels. Check your connection and try Refresh.",
  ready: "",
};

// A withdrawn directory is not a confirmed empty one. Keep the separate,
// authenticated Browse action available while the sidebar is backing off.
export function pendingChannelGuide(state: ChannelRefresh, browse?: () => void) {
  return (
    <div className="lg-scroll">
      <section className="lg-welcome">
        <h2>Welcome to the Lounge</h2>
        <p role="status">{refreshMessage[state]}</p>
        {browse && <button className="community-action" aria-label="Find a channel" onClick={browse}>
          Find a channel
        </button>}
      </section>
    </div>
  );
}

export function CommunityNav(p: NavProps) {
  const [folded, fold] = useState<string[]>([]);
  const listings = p.listings && p.layout?.channelAccess && p.layout.enrolled && !p.layout.owner &&
    p.listings.available.actor === p.client.getUserId() && p.layout.actor === p.listings.available.actor &&
    p.listings.available.revision === p.layout.revision ? p.listings : undefined;
  const menu = channelMenu(p.nodes, listings);
  const message = refreshMessage[p.channelRefresh ?? "ready"];
  const offers = menu.some(group => group.listed && (!group.joined || group.children.some(c => "kind" in c)));
  const join = useRoleJoin(p.client, listings?.available, p.refreshChannels, p.openJoinedText, p.drawer);
  return (
    <aside
      className="hf-rooms"
      data-open={p.drawer}
      aria-label="Community navigation"
      onKeyDown={(e) => {
        if (e.key === "Escape") p.close();
      }}
    >
      <div className="hf-server">
        <button
          className="hf-server-settings"
          aria-label={`${p.server} — Server settings`}
          aria-haspopup="dialog"
          aria-description={p.hasInvite ? "Invitation pending" : undefined}
          title={`${p.server} — Server settings${p.hasInvite ? " · Invitation pending" : ""}`}
          onClick={p.showSettings}
        >
          <OpsIcon name="home" />
          <span>
            <strong>
              <bdi>{p.server}</bdi>
            </strong>
            <small>
              Server settings
              {p.hasInvite && <span aria-hidden="true"> · Invite</span>}
            </small>
          </span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
          >
            <path d="m3 5 4 4 4-4" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>
        <button className="hf-small" title="New net" onClick={p.newNet}>
          <OpsIcon name="plus" /> New net
        </button>
      </div>
      <div className="hf-roomscroll">
        <StationInvites client={p.client} />
        {(listings || message || p.layout?.enrolled === false) && (
          <div className="hf-overline">
            Channels
            <button type="button" aria-label="Refresh channels" onClick={p.refreshChannels}
              disabled={!!join.pending || p.channelRefresh === "refreshing" || p.channelRefresh === "delayed"}>
              Refresh
            </button>
          </div>
        )}
        {message ? <p className="hf-note" role="status">{message}</p> : offers ? (
          <p className="hf-note">
            Available for your roles. {menu.some(group => !group.joined && group.listed?.channels.length)
              ? "Join both adds only the category and selected channel."
              : "Choose Join to add a room."} Joining never starts audio.
          </p>
        ) : p.layout?.enrolled === false ? (
          <p className="hf-note">Role-based channels require community membership. Check Invitations or refresh after enrollment.</p>
        ) : listings && !listings.available.categories.length ? (
          <p className="hf-note">No channels listed for your roles yet. Check Invitations or refresh after a role change.</p>
        ) : null}
        {p.layout?.channelAccess && !p.layout.owner && p.layout.enrolled !== false && (
          <button className="hf-link" aria-haspopup="dialog" disabled={!!join.pending} onClick={p.browse}>
            <span className="hf-hash" aria-hidden="true">
              #
            </span>
            Browse channels
          </button>
        )}
        {(p.profile?.welcome || p.chooseInterests) && (
          <div className="hf-welcome-note">
            {p.profile?.welcome && <bdi>{p.profile.welcome}</bdi>}
            {p.chooseInterests && <button onClick={p.chooseInterests}><bdi>{p.profile?.question || "Choose your roles"}</bdi> →</button>}
          </div>
        )}
        {p.profile?.hangar !== false && <button className="hf-link" onClick={p.hangar}>
          <OpsIcon name="hangar" />
          My hangar
        </button>}
        {p.profile?.fleet !== false && <button className="hf-link" onClick={p.organizations}>
          <OpsIcon name="org" />
          Fleet organizations
        </button>}
        {p.profile?.events !== false && <>
        <button className="hf-link" onClick={p.calendar}>
          <OpsIcon name="calendar" />
          Operations calendar
        </button>
        <div className="hf-overline">
          Events
          <button
            title="Create operation"
            aria-label="Create an operation"
            onClick={p.create}
          >
            <OpsIcon name="plus" />
          </button>
        </div>
        <button className="hf-link" title="Operations" onClick={p.ops}>
          <OpsIcon name="fleet" />
          Operations
        </button>
        {p.operations.map((o) => (
          <button
            key={o.id}
            className="hf-link"
            title={o.id}
            onClick={() => p.open(o.id)}
          >
            <OpsIcon name="event" />
            <bdi>
              {o.name}
              {p.operations.some(
                (other) => other.id !== o.id && other.name === o.name,
              )
                ? ` · ${o.id}`
                : ""}
            </bdi>
          </button>
        ))}
        </>}
        {join.note && <p role="status" className="hf-note">{join.note}</p>}
        {!menu.length && (
          <>
            <div className="hf-overline">Text rooms</div>
            <button className="hf-link" onClick={p.guide}>
              <OpsIcon name="brief" />
              Getting started
            </button>
            <div className="hf-overline">In voice</div>
            <p className="hf-note">Your voice rooms will appear here.</p>
          </>
        )}
        {menu.map((n) => {
          const managed = p.layout?.categories.find((c) => c.id === n.id);
          const collapsed = folded.includes(n.id);
          const can = n.joined && canAddChannel(p.client, n.id);
          const group = p.info.rooms.filter((r) => r.net === n.id);
          return (
            <section key={n.id} className="hf-net">
              <div className="hf-netname">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  aria-label={`${collapsed ? "Expand" : "Collapse"} ${n.name}`}
                  className="hf-small"
                  onClick={() =>
                    fold((old) =>
                      old.includes(n.id)
                        ? old.filter((id) => id !== n.id)
                        : [...old, n.id],
                    )
                  }
                >
                  {collapsed ? "▸" : "▾"}
                </button>
                <bdi title={n.id}>
                  {n.name}
                  {menu.some((m) => m.id !== n.id && m.name === n.name)
                    ? ` · ${n.id}`
                    : ""}
                </bdi>
                {can && (
                  <>
                    <button
                      className="hf-small"
                      aria-label={`Invite to ${n.name}`}
                      onClick={() => p.invite(n.joined!)}
                    >
                      Invite
                    </button>
                    <button
                      className="hf-small"
                      aria-label={`Add channel to ${n.name}`}
                      onClick={() =>
                        managed ? p.showLayout("Create") : p.add(n.id)
                      }
                    >
                      + Channel
                    </button>
                  </>
                )}
              </div>
              {!collapsed && n.listed && !n.joined && !n.children.length && join.entry(n.listed)}
              {!collapsed &&
                (managed || n.listed ? (
                  n.children.map((c) => {
                    if ("kind" in c) return join.entry(n.listed!, c);
                    if (c.type === "voice") {
                      const route = group.find(
                        (r) => r.id === (c.voiceRoomId ?? n.id),
                      );
                      return route ? (
                        <VoiceRow key={route.id} room={route} info={p.info} />
                      ) : null;
                    }
                    return c.type === "text" ? (
                      <button
                        key={c.id}
                        className="hf-link"
                        title={c.id}
                        aria-label={c.name}
                        aria-current={p.selected === c.id ? "page" : undefined}
                        onClick={() => p.select(n.id, c.id)}
                      >
                        <span className="hf-hash" aria-hidden="true">
                          #
                        </span>
                        <bdi>{c.name}</bdi>
                      </button>
                    ) : null;
                  })
                ) : (
                  <>
                    <div className="hf-overline">Text rooms</div>
                    {n.joined?.children
                      .filter((c) => c.type === "text")
                      .map((c) => (
                        <button
                          className="hf-link"
                          key={c.id}
                          title={c.id}
                          aria-label={c.name}
                          aria-current={
                            p.selected === c.id ? "page" : undefined
                          }
                          onClick={() => p.select(n.id, c.id)}
                        >
                          <span className="hf-hash" aria-hidden="true">
                            #
                          </span>
                          <bdi>{c.name}</bdi>
                        </button>
                      ))}
                    <div className="hf-overline">
                      In voice <OpsIcon name="radio" />
                    </div>
                    {group.map((r) => (
                      <VoiceRow key={r.id} room={r} info={p.info} />
                    ))}
                  </>
                ))}
            </section>
          );
        })}
      </div>
    </aside>
  );
}

function FoldHeading({
  name,
  expanded,
  toggle,
  count,
}: {
  name: "Room members" | "Operations";
  expanded: boolean;
  toggle: () => void;
  count?: number;
}) {
  return (
    <h3>
      <button
        className="hf-section-toggle"
        aria-label={name}
        aria-expanded={expanded}
        aria-description={count === undefined ? undefined : `${count} joined`}
        onClick={toggle}
      >
        <OpsIcon name={name === "Operations" ? "calendar" : "org"} />
        {name}
        {count !== undefined && <span className="hf-count">{count}</span>}
        <OpsIcon name="chevron" />
      </button>
    </h3>
  );
}

export function CommunityContext({
  showEvents = true,
  panes,
  update,
  message,
  client,
  event,
  open,
  calendar,
  info,
  channelId,
  showMembers,
}: {
  showEvents?: boolean;
  panes: LoungePanes;
  update: (change: Partial<LoungePanes>) => void;
  client: MatrixClient;
  event: Operation | null;
  open: (id: string) => void;
  calendar: () => void;
  info: RadioProps;
  channelId: string | null;
  showMembers: () => void;
  message: (peer: string) => void;
}) {
  const members = channelId
    ? client.getRoom(channelId)?.getJoinedMembers()
    : undefined;
  const id = info.radio.state.primary;
  const roll =
    panes.operations && event ? readRollCall(client, event) : undefined;
  const mine = roll?.rows.find((r) => r.id === info.me);
  const groups = new Map<string, number>();
  for (const row of roll?.rows ?? [])
    if (row.ship) groups.set(row.ship, (groups.get(row.ship) ?? 0) + 1);
  return (
    <aside aria-label="Community details" className="hf-context">
      {id && (
        <section>
          <h3>
            <OpsIcon name="radio" />
            Talk audience
          </h3>
          <bdi>{routeLabel(info.rooms, id)}</bdi>
          <Members id={id} info={info} />
          <p className="hf-note">
            Connected accounts, not proof of who can hear or decrypt.
          </p>
        </section>
      )}
      {showEvents && <section>
        <FoldHeading
          name="Operations"
          expanded={panes.operations}
          toggle={() => update({ operations: !panes.operations })}
        />
        {panes.operations &&
          (event ? (
            <>
              <h4>
                <bdi>{event.name}</bdi>
              </h4>
              <OperationStart start={event.scheduledStart} />
              <div className="hf-overline">Your assignment</div>
              <p>
                {mine?.ship
                  ? [mine.ship, mine.role].filter(Boolean).join(" · ")
                  : "No assignment"}
              </p>
              {roll?.enabled && (
                <p className="hf-note">RSVP · {mine?.rsvp ?? "No reply"}</p>
              )}
              {!!groups.size && (
                <>
                  <div className="hf-overline">Assigned crews</div>
                  {[...groups].map(([ship, count]) => (
                    <div className="hf-ship" key={ship}>
                      <Initial name={ship} />
                      <bdi>{ship}</bdi>
                      <span>{count} crew</span>
                    </div>
                  ))}
                </>
              )}
              <button
                className="community-action"
                onClick={() => open(event.id)}
              >
                <OpsIcon name="calendar" />
                Open fleet signup
              </button>
            </>
          ) : (
            <button className="hf-plain" onClick={calendar}>
              View calendar
            </button>
          ))}
      </section>}
      {channelId && (
        <section>
          <FoldHeading
            name="Room members"
            count={members?.length}
            expanded={panes.members}
            toggle={() => update({ members: !panes.members })}
          />
          {panes.members && (
            <>
              {members?.slice(0, 6).map((m) => (
                <div key={m.userId} className="hf-ship" title={m.userId}>
                  <Initial name={m.name} />
                  {m.userId === info.me ? (
                    <bdi>{m.name}</bdi>
                  ) : (
                    <button
                      aria-label={`Message ${m.userId}`}
                      onClick={() => message(m.userId)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        message(m.userId);
                      }}
                    >
                      <bdi>{m.name}</bdi>
                    </button>
                  )}
                </div>
              ))}
              <button className="community-action" onClick={showMembers}>
                All room members
              </button>
            </>
          )}
        </section>
      )}
    </aside>
  );
}
export function CommunityConsole({
  personal,
  voiceSettings,
  info,
  guide,
  enabled,
}: {
  personal?: () => void;
  voiceSettings?: () => void;
  info: RadioProps;
  guide: () => void;
  enabled: boolean;
}) {
  const {
    rooms,
    tx,
    radio: { state, controller, shortcut, bindingError, mode, keys, talk },
  } = info;
  const { primary, listeners, muted, busy, error } = state;
  const [review, setReview] = useState(false);
  const owner = useRef<number | "key" | null>(null);
  const active = !!primary || !!listeners.length;
  const label = (id: string) => routeLabel(rooms, id);
  const disabled = busy || !primary || muted || !enabled || review || !!keys?.pending;
  const status = state.deafened ? "Deafened" : muted ? "Muted" : mode === "open" ? "Open mic ON" : mode === "voice" ? "Listening for voice" : "PTT ready";
  // A shortcut can still be transmitting while Listen changes disable the dock.
  const source = primary && !muted ? info.meter : undefined;
  const sample = useSyncExternalStore(source?.subscribe ?? noUpdates,
    source?.snapshot ?? noMeter, source?.snapshot ?? noMeter);
  const reading = sample?.room === primary ? sample : null;
  const phase = reading?.phase ?? (busy ? "busy" : !primary ? "listen" : muted ? "muted" : "ready");
  const diagnostics = useId();
  function stop() {
    if (owner.current !== null) {
      owner.current = null;
      void controller.current?.release();
    }
  }
  // Removing a captured button can send lostpointercapture to the document,
  // not the removed element. Release only a gesture owned by this dock.
  useLayoutEffect(() => {
    if (disabled) return;
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [controller, disabled, primary]);
  return (
    <>
      <footer className="hf-console" data-tx={phase === "sending"} data-phase={phase} aria-label="Lounge radio">
        {active && (
          <div className="hf-call">
            <div className="hf-route">
              <span className="hf-tx-label" role="status">
                <OpsIcon name="radio" />
                {state.deafened ? "Deafened" : phase === "ready" && (mode === "voice" || mode === "open") ? status : txLabels[phase]}
              </span>
              {primary && (
                <strong title={label(primary)}>
                  <bdi>{label(primary)}</bdi>
                </strong>
              )}
              {busy && reading && !personal && <small role="status">{txLabels.busy}</small>}
              {!!listeners.length && (
                <div
                  className="hf-monitors"
                  title={listeners.map(label).join(", ")}
                >
                  <OpsIcon name="phones" />
                  <span>{listeners.map(label).join(" · ")}</span>
                </div>
              )}
            </div>
            <button
              className="hf-tool hf-leave"
              aria-label="Disconnect from channel"
              title="Leave all Lounge rooms"
              onClick={() => {
                stop();
                void controller.current?.leaveAll();
              }}
            >
              <OpsIcon name="leave" />
            </button>
            {primary && (
              <div className="hf-signal" tabIndex={0} role="group" aria-label="Transmission details"
                aria-describedby={diagnostics}>
                <div role="meter" aria-label="Outgoing microphone level" aria-valuemin={0}
                  aria-valuemax={24} aria-valuenow={reading?.level ?? 0}>
                  <i style={{width: `${(reading?.level ?? 0) / 24 * 100}%`}} />
                </div>
                <div id={diagnostics} role="tooltip" className="hf-tx-details">
                  <b>Destination</b><bdi>{label(primary)}</bdi>
                  <span>Mic signal</span><b>{reading?.signal ? "Detected" : phase === "quiet" ? "None detected" : reading ? "Unconfirmed" : "Idle"}</b>
                  <span>Outgoing audio</span><b>{reading?.packets ? "Sending" : !reading ? "Idle" : phase === "starting" ? "Checking…" : "Not confirmed"}</b>
                  <span>Encryption</span><b>{reading?.encrypted ? "Active" : reading ? "Unconfirmed" : "Not sending"}</b>
                  <small>Local checks only. This does not confirm anyone heard you.</small>
                </div>
              </div>
            )}
            {voiceSettings && (
              <div className="hf-input-actions">
                <button type="button" title="Change microphone mode or key" aria-label="Voice & Audio" onClick={voiceSettings}>
                  {inputName[mode]} <span aria-hidden="true">⌄</span>
                </button>
                {keys?.hasBindings && <button type="button" disabled={!enabled || busy}
                  aria-label={keys.pending ? "Cancel global shortcuts" : keys.labels ? "Disable global shortcuts" : "Enable global shortcuts"}
                  title={keys.labels ? Object.entries(keys.labels).map(([a,k]) => `${a}: ${k}`).join(" · ") : keys.linux ? "Choose shortcuts on your desktop. Applies outside Hailfreq." : "Enable your shortcuts outside Hailfreq"}
                  aria-pressed={!!keys.labels} onClick={() => void keys.toggleGlobal()}>
                  {keys.pending ? "Cancel" : keys.labels ? "Global on" : "Enable global"}
                </button>}
              </div>
            )}
            {primary && (mode === "voice" || mode === "open") && (
              <button type="button" className="community-action hf-transmit hf-auto-input" data-open={!muted}
                disabled={!enabled || !!state.deafened || (muted && (busy || keys?.pending))}
                onClick={() => void controller.current?.toggleMute(talk)}>
                {muted ? `Unmute · ${inputName[mode]}` : mode === "open" ? "Open mic ON · Mute" : "Voice active · Mute"}
              </button>
            )}
            {primary && mode === "toggle" && (
              <button type="button" aria-label="Toggle talk" aria-pressed={tx} disabled={disabled && !tx}
                className="community-action hf-transmit" onClick={() => void controller.current?.togglePress()}>
                <OpsIcon name="radio" />{tx ? "Stop talking" : "Tap to talk"}{shortcut && <kbd>{shortcut}</kbd>}
              </button>
            )}
            {primary && (!mode || mode === "hold") && (
              <button
                className="community-action hf-transmit"
                aria-label="Push to talk"
                aria-pressed={tx}
                disabled={disabled}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (disabled || e.button !== 0 || owner.current !== null)
                    return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  owner.current = e.pointerId;
                  void controller.current?.press();
                }}
                onPointerUp={stop}
                onPointerCancel={stop}
                onLostPointerCapture={stop}
                onBlur={stop}
                onKeyDown={(e) => {
                  if (!["Enter", " "].includes(e.key)) return;
                  e.preventDefault();
                  if (!disabled && !e.repeat && owner.current === null) {
                    owner.current = "key";
                    void controller.current?.press();
                  }
                }}
                onKeyUp={(e) => {
                  if (owner.current === "key" && ["Enter", " "].includes(e.key))
                    stop();
                }}
              >
                <OpsIcon name="radio" />
                Hold to talk
                {!muted && shortcut && (
                  <kbd>
                    {shortcut}
                  </kbd>
                )}
              </button>
            )}
          </div>
        )}
        <div className="hf-account">
          {personal && (
            <button
              className="hf-profile"
              title={info.me}
              aria-label={`Account · ${info.me}`}
              aria-haspopup="dialog"
              onClick={personal}
            >
              <Initial name={info.display(info.me)} />
              <span>
                <bdi>{info.display(info.me)}</bdi>
                <small>
                  {busy
                    ? "Updating voice"
                    : !active
                      ? "Voice disconnected"
                      : !primary
                        ? "Listening"
                        : reading ? txLabels[phase] : status}
                </small>
              </span>
            </button>
          )}
          {primary ? (
            <button
              disabled={!!state.deafened || (muted && (busy || keys?.pending))}
              className="hf-tool"
              data-muted={muted}
              title={muted ? "Unmute microphone" : "Mute microphone"}
              aria-label={muted ? "Unmute microphone" : "Mute microphone"}
              onClick={() => {
                stop();
                void controller.current?.toggleMute(talk);
              }}
            >
              <OpsIcon name={muted ? "muted" : "mic"} />
            </button>
          ) : (
            personal && (
              <button
                className="hf-tool"
                disabled
                aria-label="Microphone off"
                title="Choose a Talk room to use your microphone"
              >
                <OpsIcon name="muted" />
              </button>
            )
          )}
          {active && <button className="hf-tool hf-deafen" type="button" aria-pressed={!!state.deafened}
            title={state.deafened ? "Undeafen · stays muted" : "Deafen and mute"}
            aria-label={state.deafened ? "Undeafen" : "Deafen"} data-muted={!!state.deafened}
            onClick={() => controller.current?.deafen()}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M3 13V11a9 9 0 0 1 18 0v2M3 13h4v8H5a2 2 0 0 1-2-2zM21 13h-4v8h2a2 2 0 0 0 2-2z"/>
              {state.deafened && <path d="M2 2l20 20"/>}
            </svg>
          </button>}
          <button
            className="hf-tool"
            disabled={!enabled}
            title={
              active
                ? "In voice · review talk and listening rooms"
                : "Voice guide"
            }
            aria-label={active ? "In voice" : "Voice guide"}
            aria-haspopup="dialog"
            onClick={active ? () => { controller.current?.suspend(); setReview(true); } : guide}
          >
            <OpsIcon name="phones" />
          </button>
          {personal && (
            <button
              className="hf-tool"
              title="Personal settings"
              aria-label="Personal settings"
              aria-haspopup="dialog"
              onClick={personal}
            >
              <OpsIcon name="gear" />
            </button>
          )}
        </div>
        {(error || bindingError) && (
          <div role="alert" className="hf-error">
            {error || bindingError}
          </div>
        )}
      </footer>
      {review && (
        <LoungeDialog title="In voice" close={() => setReview(false)}>
          <div className="lg-stack">
            {[...(primary ? [primary] : []), ...listeners].map((id) => (
              <section key={id}>
                <strong>
                  {primary === id ? "Talk" : "Listen only"} · {label(id)}
                </strong>
                <Members info={info} id={id} />
              </section>
            ))}
            <p>
              These are connected accounts, not a list of verified devices. A
              connected player may have their sound off.
            </p>
            <button
              className="community-action"
              onClick={() => setReview(false)}
            >
              Close
            </button>
          </div>
        </LoungeDialog>
      )}
    </>
  );
}
