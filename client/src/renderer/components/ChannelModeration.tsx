import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MatrixEventEvent, RoomEvent, RoomStateEvent, type MatrixEvent } from "matrix-js-sdk";
import {
  confirmModeration, managedRoom, removableMessages, reviewModeration,
  type ModerationContext, type ModerationRequest, type ModerationReview,
} from "../matrix/channelModeration";
import { decision } from "../matrix/layoutEdit";
import "./channelModeration.css";

type Props = ModerationContext & { dirty: (flag: boolean) => void };
const labels = {
  kick: "Kick", ban: "Ban", unban: "Unban", invite: "Invite", move: "Suggest a move",
  mute: "Mute", deafen: "Deafen", unmute: "Undo mute", undeafen: "Undo deafen", redact: "Remove message",
};
const memberActions = ["invite", "kick", "ban", "unban", "mute", "unmute", "deafen", "undeafen"] as const;
const time = (ms: number) => new Date(ms).toLocaleString();

function Summary({ review: r }: { review: ModerationReview }) {
  return <>
    <dl>
      <dt>Acting as</dt><dd><bdi>{r.actor}</bdi></dd>
      <dt>Channel</dt><dd><bdi>{r.category} / {r.name}</bdi> · <bdi>{r.roomId}</bdi></dd>
      <dt>{r.eventId ? "Sender" : "Member"}</dt><dd><bdi>{r.target}</bdi></dd>
      {r.destination && <><dt>Invite to</dt><dd><bdi>{r.destinationName}</bdi> · <bdi>{r.destination}</bdi></dd></>}
      {r.eventId && <><dt>Message</dt><dd>{time(r.timestamp!)} · <bdi>{r.eventId}</bdi></dd></>}
    </dl>
    {r.eventId && <p>Redact this message for everyone in this channel. This cannot be undone. Copies may remain elsewhere.</p>}
    {r.action === "kick" && <p>Remove this member from this channel only. This does not ban them.</p>}
    {r.action === "ban" && <p>Remove this member and prevent rejoining this channel until unbanned.</p>}
    {r.action === "unban" && <p>Lift the channel ban. No invitation or automatic join.</p>}
    {(r.action === "invite" || r.action === "move") && <p>Send one Matrix invitation. The member can decline. No one is moved, connected or unmuted. Room history follows Matrix settings.</p>}
    {r.right && <p>Member rule · {r.right}: {decision(r.previous)} → {decision(r.next)}.
      {" "}Only this rule changes. No microphone or playback controls are switched on.</p>}
  </>;
}

export function ChannelModeration({ client, state, roles, save, dirty }: Props) {
  const ctx = { client, state, roles, save };
  const [roomId, setRoom] = useState("");
  const [target, setTarget] = useState("");
  const [destination, setDestination] = useState("");
  const [eventId, setEvent] = useState("");
  const [review, setReview] = useState<ModerationReview>();
  const [copy, setCopy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [, update] = useState(0);
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (review) heading.current?.focus(); }, [review]);
  useEffect(() => {
    const refresh = () => update(n => n + 1);
    const timeline = (event: MatrixEvent) => { if (roomId && event.getRoomId() === roomId) refresh(); };
    client.on(RoomStateEvent.Events, refresh);
    client.on(RoomEvent.MyMembership, refresh);
    client.on(RoomEvent.Timeline, timeline);
    client.on(RoomEvent.Redaction, timeline);
    client.on(MatrixEventEvent.Decrypted, timeline);
    return () => {
      client.off(RoomStateEvent.Events, refresh);
      client.off(RoomEvent.MyMembership, refresh);
      client.off(RoomEvent.Timeline, timeline);
      client.off(RoomEvent.Redaction, timeline);
      client.off(MatrixEventEvent.Decrypted, timeline);
    };
  }, [client, roomId]);

  const rooms = state.categories.flatMap(c => c.channels).map(ch => managedRoom(ctx, ch.id)).filter(r => !!r);
  const selected = rooms.find(r => r.channel.id === roomId);
  const people = roles.members.filter(m => !m.owner && m.account !== state.actor);
  const messages = selected ? removableMessages(selected) : [];
  const message = messages.find(m => m.eventId === eventId);
  const request = (action: ModerationRequest["action"]) => reviewModeration(ctx, { action, roomId, target, destination });
  const actions = target ? memberActions.map(request).filter(r => !!r) : [];
  const move = target && destination ? request("move") : undefined;
  const redact = message && reviewModeration(ctx, { action: "redact", roomId, ...message });
  const stale = review && !busy && JSON.stringify(reviewModeration(ctx, review)) !== JSON.stringify(review);

  function begin(r: ModerationReview) {
    setNotice(""); setReview(r); setCopy(false); dirty(true);
  }
  function cancel() {
    if (sending.current) return;
    setReview(undefined); dirty(false);
  }
  async function submit() {
    if (sending.current || !review || stale || (review.copyCategory && !copy)) return;
    sending.current = true;
    setBusy(true);
    try {
      await confirmModeration(ctx, review, copy);
      setNotice(review.right ? "Member rule saved." : "Request sent. Check channel sync before taking another action.");
      setTarget(""); setDestination(""); setEvent("");
    } catch {
      setNotice("Could not confirm the change. Check access and refresh before retrying.");
    } finally {
      sending.current = false;
      setBusy(false); cancel();
    }
  }
  const options = (voiceOnly: boolean) => rooms.map(({ category, channel: ch }) =>
    voiceOnly && (ch.kind !== "voice" || ch.id === roomId) ? null :
      <option key={ch.id} value={ch.id}>{category.name} / {ch.name} · {ch.kind} · {ch.id}</option>);

  return <section className="hf-channel-mod" aria-label="Channel moderation">
    {review ? <div className="hcm-card" aria-busy={busy}>
      <h3 tabIndex={-1} ref={heading}>Review: {labels[review.action]}</h3>
      <Summary review={review} />
      {review.copyCategory && <label className="hcm-copy">
        <input type="checkbox" disabled={busy || stale} checked={copy} onChange={e => setCopy(e.target.checked)} />
        <span>Copy all rules from <bdi>{review.category}</bdi> and stop syncing this channel. Undo will not restore sync.</span>
      </label>}
      {stale && <p role="alert">Channel or access changed. Cancel and review again.</p>}
      <div className="hcm-buttons">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" className="hcm-confirm" disabled={busy || stale || (review.copyCategory && !copy)} onClick={submit}>
          {busy ? "Submitting…" : `Confirm: ${labels[review.action]}`}
        </button>
      </div>
    </div> : <>
      <h3>Channel moderation</h3>
      <p>Only joined, managed channels. Matrix permissions are checked again at confirmation.</p>
      {notice && <p role="status">{notice}</p>}
      {!rooms.length ? <p>No eligible channels. Check ownership and room sync.</p> :
        <label>Channel<select value={selected ? roomId : ""} onChange={e => {
          setRoom(e.target.value); setTarget(""); setDestination(""); setEvent(""); setNotice("");
        }}><option value="">Choose a channel</option>{options(false)}</select></label>}
      {selected && <>
        <div className="hcm-card">
          <label>Community member<select value={target} onChange={e => { setTarget(e.target.value); setDestination(""); setNotice(""); }}>
            <option value="">Choose a member</option>
            {people.map(m => <option key={m.account} value={m.account}>{m.account} · {selected.room.getMember(m.account)?.membership ?? "not joined"}</option>)}
          </select></label>
          {target && (actions.length ? <div className="hcm-buttons">{actions.map(r =>
            <button type="button" key={r.action} onClick={() => begin(r)}>{labels[r.action]}</button>)}</div> :
            <p>No available member actions. Check membership, channel rules and Matrix power.</p>)}
          {selected.channel.kind === "voice" && selected.room.getMember(target)?.membership === "join" && <>
            <p>Mute denies speaking. Deafen denies listening. Undo is available for changes made here until another editor changes the layout.</p>
            <label>Suggest a move · invitation only<select value={destination} onChange={e => setDestination(e.target.value)}>
              <option value="">Choose a voice destination</option>{options(true)}
            </select></label>
            {move ? <button type="button" onClick={() => begin(move)}>Review destination invitation</button> :
              destination && <p>Cannot invite this member to that destination. Check access and existing membership.</p>}
          </>}
        </div>
        {selected.channel.kind === "text" && <div className="hcm-card">
          <h4>Remove a message</h4>
          {messages.length ? <>
            <label>Loaded messages · newest first<select value={message ? eventId : ""} onChange={e => setEvent(e.target.value)}>
              <option value="">Choose a message</option>
              {messages.map(m => <option key={m.eventId} value={m.eventId}>{time(m.timestamp)} · {m.target} · {m.eventId}</option>)}
            </select></label>
            <button type="button" disabled={!redact} onClick={() => redact && begin(redact)}>Review message removal</button>
          </> : <p>No loaded messages you can redact.</p>}
        </div>}
      </>}
    </>}
  </section>;
}
