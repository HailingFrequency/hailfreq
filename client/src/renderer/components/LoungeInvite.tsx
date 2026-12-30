import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { inviteReceipts } from "../matrix/loungeInviteReceipts";
import { RoomStateEvent, type MatrixClient } from "matrix-js-sdk";
import { localAccount } from "../matrix/invitePeople";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import {
  inviteIdentity,
  inviteToLounge,
  leaveEvent,
} from "../matrix/loungeSetup";
import { finishVoiceSetup, type ManualVoiceAccess } from "../voice/manualVoiceSetup";
import { LoungeDialog } from "./LoungeDialog";
import { LoungeInvitePicker } from "./LoungeInvitePicker";
import { Button } from "./Button";

const labels = {
  join: "Joined",
  invite: "Invitation pending",
  ban: "Not eligible",
  sent: "Sent · awaiting sync",
  sending: "Sending…",
  waiting: "Rate limited",
  limited: "Rate limited",
  refused: "Refused",
  unconfirmed: "Not confirmed",
  withdrawn: "Declined, withdrawn or left",
  missing: "Not invited",
};

export function LoungeInvite({
  client,
  net,
  close,
  connected,
  layout,
  idleForVoiceSetup,
  legacyVoiceVerified,
}: ManualVoiceAccess & {
  client: MatrixClient;
  net: HierarchyNode;
  close: () => void;
  connected: boolean;
}) {
  const [user, setUser] = useState("");
  const defaults = net.children.filter(c => c.name === "general" && c.type === "text")
    .slice(0, 1).map(c => c.id);
  const [selected, select] = useState(defaults);
  const [sent, setSent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, fail] = useState(""),
    [done, finish] = useState(false);
  const id = localAccount(client, user);
  const active = useRef<AbortController | null>(null);
  const closed = useRef(false);
  const identity = inviteIdentity(client);
  const opening = useRef({ client, net, identity });
  const sawLayout = useRef(!!layout);
  const voice = useRef<(ManualVoiceAccess & { id?: string; selected: string[]; connected: boolean }) | null>(null);
  useLayoutEffect(() => {
    if (layout) sawLayout.current = true;
    const start = opening.current;
    if (start.client !== client || start.net !== net || start.identity !== identity) {
      closed.current = true;
      voice.current = null;
      active.current?.abort();
      close();
    } else voice.current = { id, selected, connected, layout, idleForVoiceSetup,
      legacyVoiceVerified: sawLayout.current ? undefined : legacyVoiceVerified };
  }, [client, net, connected, identity, close, id, selected, layout, idleForVoiceSetup, legacyVoiceVerified]);
  useLayoutEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      voice.current = null;
      active.current?.abort();
    };
  }, []);
  const [, refresh] = useState(0);
  const changed = useMemo(() => () => {
    if (!closed.current) refresh(n => n + 1);
  }, []);
  useEffect(() => {
    client.on(RoomStateEvent.Members, changed);
    return () => { client.off(RoomStateEvent.Members, changed); };
  }, [client, changed]);
  const children = net.children.filter(
    (c) => c.id !== `${net.id}#voice` && (c.type === "voice" || c.type === "text"),
  );
  // The original voice call belongs to the net. Its child only supplies a label.
  const channels = children
    .filter(
      (c) => (c.type === "voice" && !c.voiceRoomId) || selected.includes(c.id),
    )
    .map((c) => c.id);
  const rooms = [net.id, ...channels];
  const receipts = useMemo(() => id ? inviteReceipts(client, identity, id, net.id) : undefined,
    [client, identity, id, net.id]);
  useLayoutEffect(() => receipts?.subscribe(changed), [receipts, changed]);
  const resuming = !!receipts?.get(net.id);
  const until = receipts?.cooldown();
  const seconds = until ? Math.ceil((until - Date.now()) / 1000) : 0;
  const countdown = seconds < 60 ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  const waiting = busy && !!until;
  const autoResume = waiting && rooms.some(room => {
    const receipt = receipts?.get(room);
    return receipt?.state === "waiting" && receipt.until === until;
  });
  const locked = busy && !waiting;
  const updatingVoice = busy && sent;
  useEffect(() => {
    if (!until) return;
    const delay = Math.max(0, until - Date.now() - (seconds - 1) * 1000);
    const timer = setTimeout(changed, delay);
    return () => clearTimeout(timer);
  }, [until, seconds, changed]);
  function status(room: string) {
    if (!id) return "missing";
    const member = client.getRoom(room)?.getMember(id);
    const membership = member?.membership;
    if (membership === "join" || membership === "invite" || membership === "ban")
      return membership;
    const receipt = receipts?.get(room);
    if (receipt && (receipt.existing ||
      (membership === "leave" && leaveEvent(member) !== receipt.initialLeave)))
      return "withdrawn";
    const state = receipt?.state;
    // Aborting stops the queue, not a POST already handed to the SDK.
    if (state === "sending" && !busy) return "unconfirmed";
    if ((state === "waiting" || state === "limited") && !until) return "missing";
    return state ?? "missing";
  }
  const states = rooms.map(status);
  const joined = states.every(state => state === "join");
  const count = (...keys: (keyof typeof labels)[]) => states.filter(s => keys.includes(s)).length;
  const covered = count("join", "invite", "sent");
  const voiceStep = sent || covered === rooms.length;
  const breakdown = [
    `${count("join")} joined`, `${count("invite")} pending`, `${count("sent")} sent awaiting sync`,
    `${count("unconfirmed")} unconfirmed`, `${count("sending")} sending`,
    `${count("waiting", "limited")} rate limited`, `${count("missing")} not invited`,
    `${count("refused")} refused`,
    `${count("ban")} not eligible`, `${count("withdrawn")} withdrawn`,
  ].filter((text, i) => i < 3 || !text.startsWith("0 "));
  const withdrawn = states.includes("withdrawn");
  const blockedExceptCooldown = withdrawn || states.includes("ban") || states.includes("unconfirmed");
  const blocked = !!until || blockedExceptCooldown;
  const canResume = resuming && !voiceStep && !blockedExceptCooldown;
  function badge(room: string) {
    return id && (
      <span className="ml-auto text-xs text-[var(--skin-sub,#b9c8da)]">
        {labels[status(room)]}
      </span>
    );
  }
  function stop() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    fail("");
  }
  function dismiss() {
    closed.current = true;
    stop();
    close();
  }
  async function send() {
    if (closed.current || !id || busy || blocked || active.current || inviteIdentity(client) !== identity) return;
    if (voiceStep && (voice.current?.id !== id || voice.current.selected !== selected)) return;
    const ctl = new AbortController();
    active.current = ctl;
    setBusy(true);
    fail("");
    let limited = false;
    try {
      if (!voiceStep) {
        if (!receipts || receipts.cooldown()) return;
        if (rooms.some((room, i) => status(room) !== states[i])) {
          fail("Membership changed. Check with the player and review the rooms before sending.");
          return;
        }
        if (!receipts.review(rooms)) {
          fail("Too many invitations in this session. Check membership and use Browse channels for listed rooms.");
          return;
        }
        const result = await inviteToLounge(client, net, id, channels, {
          signal: ctl.signal,
          cooldownUntil: receipts.cooldown,
          refused: receipts.refused,
          confirmed: new Set(rooms.filter(room => status(room) === "sent")),
          progress: update => {
            limited = update.state === "limited";
            receipts.record(update);
            refresh(n => n + 1);
          },
        });
        if (ctl.signal.aborted || result === "deferred") return;
        setSent(true);
      } else if (joined && !connected) {
        setSent(true);
        await finishVoiceSetup(client, net, id, channels, identity, ctl.signal, () => {
          const live = voice.current;
          if (active.current !== ctl || live?.id !== id || live.selected !== selected || live.connected)
            throw Error("Voice changed");
          return live;
        });
        if (!ctl.signal.aborted) finish(true);
      }
    } catch {
      if (!ctl.signal.aborted && !limited) fail(
        voiceStep
          ? "Could not refresh voice access. Check membership and try again."
          : "Not all invitations were confirmed. Check room access and allow time for sync before trying again.",
      );
    } finally {
      if (active.current === ctl) {
        active.current = null;
        if (!ctl.signal.aborted) setBusy(false);
      }
    }
  }
  return (
    <LoungeDialog title={`Invite to ${net.name}`} close={dismiss} busy={updatingVoice}>
      <div className="lg-stack">
        <p>
          For listed rooms, eligible community members can use Browse channels → Join
          without an invitation. Otherwise, invite them to this net, its main voice
          channel and the checked rooms. They accept each in Lounge → Invitations.
        </p>
        <LoungeInvitePicker
          client={client}
          user={user}
          change={value => {
            stop();
            const next = localAccount(client, value);
            const prior = next ? inviteReceipts(client, identity, next, net.id) : undefined;
            if (prior?.get(net.id)) {
              select(children.filter(c => {
                const room = prior.get(c.id);
                return room?.net === net.id && room.selected;
              }).map(c => c.id));
            } else if (resuming) select(defaults);
            setUser(value);
          }}
          disabled={locked || sent}
        />
        {user && !id && (
          <p role="alert">Enter another player’s username on this server.</p>
        )}
        <div className="space-y-2">
          <div className="flex gap-2 items-center">
            <strong>{net.name} · main voice included</strong>
            {badge(net.id)}
          </div>
          {children.map((c) => {
            const required = c.type === "voice" && !c.voiceRoomId;
            return (
              <label className="flex gap-2 items-center" key={c.id}>
                <input
                  type="checkbox"
                  checked={required || selected.includes(c.id)}
                  disabled={required || locked || sent}
                  onChange={(e) => {
                    stop();
                    select(
                      e.target.checked
                        ? [...selected, c.id]
                        : selected.filter((x) => x !== c.id),
                    );
                  }}
                />
                <bdi>
                  {c.type === "text" ? "# " : "Voice · "}
                  {c.name}
                </bdi>
                {badge(c.id)}
              </label>
            );
          })}
        </div>
        {id && !done && (
          <p role="status">
            Joined or invited: {covered} of {rooms.length}. {breakdown.join(" · ")}.
            {locked && !sent && " Sending one at a time. Stopping won’t undo an invitation in progress."}
            {!busy && canResume &&
              " Review the checked rooms. Resume sends only missing invitations."}
          </p>
        )}
        {until && !withdrawn && (
          <p role="status">
            Rate limited. {autoResume
              ? "Invitations will resume automatically in "
              : waiting ? "No new invitations for "
                : "Invitations will not resume automatically. Review and resume in "}
            <span aria-live="off">{countdown}</span>.
            {autoResume && " Cancel or change the selection to stop. To resume later in this session, reopen and select the same player."}
          </p>
        )}
        {voiceStep && !withdrawn && (
          <p role="status">
            {done
              ? "Voice access updated."
              : !joined
                ? "Waiting for all invitations to be accepted. You can come back later and enter the same username."
                : connected
                  ? "Disconnect from voice before finishing setup."
                  : "All rooms joined. If voice still needs access, use Finish voice setup."}
          </p>
        )}
        {withdrawn ? (
          <p role="alert">Invitations stopped. Check with the player before inviting them again.</p>
        ) : states.includes("unconfirmed") ? (
          <p role="alert">Wait for sync and check Invitations with the player. Unconfirmed rooms won’t be resent.
            {children.some(c => selected.includes(c.id) && (c.type === "text" || c.voiceRoomId) &&
              status(c.id) === "unconfirmed") && " Uncheck optional rooms marked Not confirmed to continue without them."}
          </p>
        ) : states.includes("refused") ? (
          <p role="alert">The server refused an invitation. Check room access and review the selected rooms before resuming.</p>
        ) : error && <p role="alert">{error}</p>}
        <div className="lg-actions">
          {busy && !sent ? (
            <Button variant="ghost" onClick={stop}>Stop remaining</Button>
          ) : !done && (
            <Button
              disabled={busy || !id || blocked || (voiceStep && (!joined || connected))}
              onClick={send}
            >
              {busy
                ? "Working…"
                : voiceStep
                  ? "Finish voice setup"
                  : id
                    ? canResume ? `Resume invitations for ${id}` : `Invite ${id}`
                    : "Send invitations"}
            </Button>
          )}
          <Button disabled={updatingVoice} variant="ghost" onClick={dismiss}>
            {sent ? "Done" : "Cancel"}
          </Button>
        </div>
      </div>
    </LoungeDialog>
  );
}
