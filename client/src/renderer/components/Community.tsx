/// <reference types="vite/client" />
import { useState, useRef, type CSSProperties } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import type { Operation } from "../matrix/operationTypes";
import { readRollCall } from "../matrix/rollCall";
import { canAddChannel } from "../matrix/loungeSetup";
import { OperationStart } from "./OperationCalendar";
import { StationInvites } from "./StationSetup";
import { OpsIcon } from "./OperationsNav";
import { LoungeDialog } from "./LoungeDialog";
import type { useCommunityRadio } from "../voice/useCommunityRadio";
import { routeLabel, type Route } from "./communityModel";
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
interface RadioProps {
  radio: ReturnType<typeof useCommunityRadio>;
  rooms: Route[];
  tx: boolean;
  participants: ReadonlyMap<string, readonly string[]>;
  speakers: ReadonlyMap<string, ReadonlySet<string>>;
  me: string;
  display: (id: string) => string;
}
function Members({ id, info }: { id: string; info: RadioProps }) {
  const { participants, display, speakers, me, radio, tx } = info;
  const people = participants.get(id) ?? [];
  const primary = radio.state.primary === id;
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
          speaking = self ? primary && tx : speakers.get(id)?.has(uid);
        const status = speaking
          ? "Speaking"
          : !self
            ? "Connected"
            : !primary
              ? "Listen only"
              : radio.state.muted
                ? "Muted"
                : "PTT ready";
        return (
          <li key={uid} data-speaking={!!speaking} title={uid}>
            <Initial name={display(uid)} />
            <bdi>
              {display(uid)}
              {self ? " · you" : ""}
            </bdi>
            <small>{status}</small>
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
  showLayout: (start?: "channels" | "discord") => void;
  layout?: import("../matrix/layoutTypes").LayoutState;
  showLinks: () => void;
  hasInvite: boolean;
  showRoles: () => void;
  showServerMembers: () => void;
  client: MatrixClient;
  server: string;
  nodes: HierarchyNode[];
  selected: string | null;
  info: RadioProps;
  operations: Operation[];
  event: Operation | null;
  open: (id: string) => void;
  select: (net: string, id: string) => void;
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
export function CommunityNav(p: NavProps) {
  const [folded, fold] = useState<string[]>([]);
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
        <OpsIcon name="home" />
        <strong>{p.server}</strong>
        <button className="hf-small" title="New net" onClick={p.newNet}>
          <OpsIcon name="plus" /> New net
        </button>
      </div>
      <div className="hf-roomscroll">
        <StationInvites client={p.client} />
        {p.layout?.owner && (
          <button className="hf-link hf-import-discord" onClick={() => p.showLayout("discord")}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
            </svg>
            Import from Discord
          </button>
        )}
        <button className="hf-link" onClick={p.showLinks}>
          <OpsIcon name="org" />
          {p.hasInvite ? "Review invitation" : "Community invitations"}
        </button>
        <button className="hf-link" onClick={p.showServerMembers}>
          <OpsIcon name="org" />
          Server members
        </button>
        <button className="hf-link" onClick={() => p.showLayout()}>
          <OpsIcon name="fleet" />
          Channel settings
        </button>
        <button className="hf-link" onClick={p.showRoles}>
          <OpsIcon name="org" />
          Community roles
        </button>
        <button className="hf-link" onClick={p.hangar}>
          <OpsIcon name="hangar" />
          My hangar
        </button>
        <button className="hf-link" onClick={p.organizations}>
          <OpsIcon name="org" />
          Fleet organizations
        </button>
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
        {!p.nodes.length && (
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
        {p.nodes.map((n) => {
          const managed = p.layout?.categories.find((c) => c.id === n.id);
          const collapsed = folded.includes(n.id);
          const can = canAddChannel(p.client, n.id);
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
                  {p.nodes.some((m) => m.id !== n.id && m.name === n.name)
                    ? ` · ${n.id}`
                    : ""}
                </bdi>
                {can && (
                  <>
                    <button
                      className="hf-small"
                      aria-label={`Invite to ${n.name}`}
                      onClick={() => p.invite(n)}
                    >
                      Invite
                    </button>
                    <button
                      className="hf-small"
                      aria-label={`Add channel to ${n.name}`}
                      onClick={() => (managed ? p.showLayout() : p.add(n.id))}
                    >
                      + Channel
                    </button>
                  </>
                )}
              </div>
              {!collapsed &&
                (managed ? (
                  n.children.map((c) => {
                    if (c.type === "voice") {
                      const route = group.find((r) => r.id === c.voiceRoomId);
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
                    {n.children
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

export function CommunityContext({
  client,
  event,
  open,
  calendar,
  info,
  channelId,
  showMembers,
}: {
  client: MatrixClient;
  event: Operation | null;
  open: (id: string) => void;
  calendar: () => void;
  info: RadioProps;
  channelId: string | null;
  showMembers: () => void;
}) {
  const id = info.radio.state.primary;
  const roll = event ? readRollCall(client, event) : undefined;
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
      {event ? (
        <section>
          <h3>
            <OpsIcon name="calendar" />
            Selected operation
          </h3>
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
          <button className="community-action" onClick={() => open(event.id)}>
            <OpsIcon name="calendar" />
            Open fleet signup
          </button>
        </section>
      ) : (
        <section>
          <h3>
            <OpsIcon name="calendar" />
            Operations
          </h3>
          <p>No active or planned events.</p>
          <button className="community-action" onClick={calendar}>
            View calendar
          </button>
        </section>
      )}
      {channelId && (
        <section>
          <h3>
            <OpsIcon name="org" />
            Room members
          </h3>
          {client
            .getRoom(channelId)
            ?.getJoinedMembers()
            .slice(0, 6)
            .map((m) => (
              <div key={m.userId} className="hf-ship" title={m.userId}>
                <Initial name={m.name} />
                <bdi>{m.name}</bdi>
              </div>
            ))}
          <button className="community-action" onClick={showMembers}>
            All room members
          </button>
        </section>
      )}
    </aside>
  );
}
export function CommunityConsole({
  info,
  guide,
  enabled,
}: {
  info: RadioProps;
  guide: () => void;
  enabled: boolean;
}) {
  const {
    rooms,
    tx,
    radio: { state, controller, shortcut, bindingError, mode },
  } = info;
  const { primary, listeners, muted, busy, error } = state;
  const [review, setReview] = useState(false);
  const owner = useRef<number | "key" | null>(null);
  const active = !!primary || !!listeners.length;
  const label = (id: string) => routeLabel(rooms, id);
  const disabled = busy || !primary || muted || !enabled || review;
  function stop() {
    if (owner.current !== null) {
      owner.current = null;
      void controller.current?.release();
    }
  }
  return (
    <>
      <footer className="hf-console" data-tx={tx} aria-label="Lounge radio">
        <div className="hf-route">
          <span>
            <OpsIcon name="radio" />
            {busy
              ? "Updating voice"
              : !primary
                ? listeners.length
                  ? "Listen only"
                  : "Voice disconnected"
                : tx
                  ? "Transmitting"
                  : muted
                    ? "Talk · muted"
                    : "Talk · PTT ready"}
          </span>
          <strong title={primary ? label(primary) : undefined}>
            {primary
              ? label(primary)
              : listeners.length
                ? "No talk room"
                : "Choose Talk or Listen"}
          </strong>
        </div>
        {!!listeners.length && (
          <div className="hf-route hf-monitor">
            <span>Also listening</span>
            <strong title={listeners.map(label).join(", ")}>
              {listeners.map(label).join(" · ")}
            </strong>
          </div>
        )}
        <div className="hf-buttons">
          {!active ? (
            <button
              className="community-action"
              disabled={!enabled}
              onClick={guide}
            >
              <OpsIcon name="brief" />
              Voice guide
            </button>
          ) : (
            <>
              <button
                className="community-action"
                onClick={() => setReview(true)}
              >
                <OpsIcon name="org" />
                In voice
              </button>
              {primary && (
                <>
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
                      if (
                        owner.current === "key" &&
                        ["Enter", " "].includes(e.key)
                      )
                        stop();
                    }}
                  >
                    <OpsIcon name="radio" />
                    Hold to talk
                    {!muted && shortcut && (
                      <kbd>
                        {shortcut}
                        {mode === "toggle" ? " · toggle" : ""}
                      </kbd>
                    )}
                  </button>
                  <button
                    disabled={busy && muted}
                    className="community-action"
                    aria-label={muted ? "Unmute microphone" : "Mute microphone"}
                    onClick={() => {
                      stop();
                      void controller.current?.toggleMute();
                    }}
                  >
                    {muted ? "Unmute" : "Mute"}
                  </button>
                </>
              )}
              <button
                className="community-action hf-leave"
                aria-label="Disconnect from channel"
                title="Leave all Lounge rooms"
                onClick={() => {
                  stop();
                  void controller.current?.leaveAll();
                }}
              >
                Leave
              </button>
            </>
          )}
        </div>
        {(error || bindingError) && (
          <div role="alert" className="hf-error">
            {error ?? "Shortcut unavailable. Use Hold to talk."}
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
