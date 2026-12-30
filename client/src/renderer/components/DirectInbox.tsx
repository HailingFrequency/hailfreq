import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { filterPeople, knownPeople, localAccount } from "../matrix/invitePeople";
import {
  answerDirect, conversations, directHistory, directPreference, markDirectRead,
  sendDirect, setDirectPreference, startDirect, subscribeDirect, type DirectThread,
} from "../matrix/directMessages";
import "./directInbox.css";

type Props = { client: MatrixClient; initialPeer?: string; close: () => void };
type Filter = "Recent" | "Unread" | "Message requests" | "Blocked";
const filters: Filter[] = ["Recent", "Unread", "Message requests", "Blocked"];

function useInbox(client: MatrixClient) {
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const off = subscribeDirect(client, refresh);
    refresh();
    return off;
  }, [client]);
  const threads = useMemo(() => conversations(client), [client, version]);
  return { threads, refresh };
}

export function MessagesButton({ client, open, disabled, hint }: {
  client: MatrixClient;
  open: () => void;
  disabled: boolean;
  hint?: string;
}) {
  const { threads } = useInbox(client);
  const total = threads.reduce((n, t) => n + (t.blocked || t.muted ? 0 : t.state === "request" ? 1 : t.unread), 0);
  const partial = threads.some(t => !t.muted && !t.blocked && (t.olderUnread || t.pendingDecryption));
  const badge = total > 99 ? "99+" : partial ? total ? `${total}+` : "…" : total;
  const status = total ? `${total} unread messages or requests` : "";
  const description = [client.getDomain(), status, partial && "Checking earlier messages", hint].filter(Boolean).join(" · ");
  return (
    <button
      className="dm-trigger"
      type="button"
      disabled={disabled}
      aria-label="Messages"
      aria-description={description}
      aria-haspopup="dialog"
      title={`Messages · ${description}`}
      onClick={() => {
        if (!document.querySelector("dialog[open], [role=dialog]")) open();
      }}
    >
      <svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="3" /><path d="m4 7 8 6 8-6" />
      </svg>
      {(total > 0 || partial) && <span className="dm-badge" aria-hidden="true">{badge}</span>}
    </button>
  );
}

function includes(t: DirectThread, tab: Filter) {
  if (t.blocked) return tab === "Blocked";
  if (t.state === "request") return tab === "Message requests";
  return tab === "Recent" || (tab === "Unread" && (t.unread > 0 || t.olderUnread || t.pendingDecryption));
}

function DirectLog({ client, thread, refresh }: {
  client: MatrixClient; thread: DirectThread; refresh: () => void;
}) {
  const messages = directHistory(client, thread.id);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const last = messages.at(-1)?.id;
  const [loading, setLoading] = useState(false);
  const [historyNote, note] = useState("");
  const [end, setEnd] = useState(false);
  const read = useRef<string | undefined>(undefined);
  const prepend = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = feed.current;
    if (!el) return;
    if (prepend.current !== undefined && !loading) {
      el.scrollTop = el.scrollHeight - prepend.current;
      prepend.current = undefined;
    } else if (follow.current) el.scrollTop = el.scrollHeight;
  }, [last, loading, messages.length]);
  useEffect(() => {
    function seen() {
      if (!last || !thread.unread || thread.olderUnread || thread.pendingDecryption ||
          read.current === last || document.hidden || !document.hasFocus() || !follow.current) return;
      read.current = last;
      void markDirectRead(client, thread.id, messages).then(sent => {
        if (!sent && read.current === last) read.current = undefined;
      }).catch(() => { if (read.current === last) read.current = undefined; });
    }
    const el = feed.current;
    seen();
    window.addEventListener("focus", seen);
    el?.addEventListener("scroll", seen);
    return () => {
      window.removeEventListener("focus", seen);
      el?.removeEventListener("scroll", seen);
    };
  }, [client, thread.id, thread.unread, thread.olderUnread, thread.pendingDecryption, last, messages]);
  async function earlier() {
    const room = client.getRoom(thread.id);
    if (!room || loading) return;
    note("");
    setLoading(true);
    follow.current = false;
    prepend.current = feed.current?.scrollHeight;
    try {
      await client.scrollback(room, 30);
      setEnd(!room.oldState.paginationToken);
      refresh();
    } catch {
      note("Could not load earlier messages.");
    } finally { setLoading(false); }
  }
  return (
    <div className="dm-log" role="region" aria-label="Private history" tabIndex={0} ref={feed}
      onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 44; }}>
      {(!end || thread.olderUnread) && <button className="dm-older" disabled={loading} onClick={() => void earlier()}>{loading ? "Loading…" : "Load earlier messages"}</button>}
      {historyNote && <p role="status">{historyNote}</p>}
      {!messages.length && <p className="dm-note">No readable messages yet. Only encrypted text is shown here.</p>}
      {messages.map((m) => (
        <article key={m.id} data-own={m.sender === client.getUserId()}>
          <header><bdi>{m.sender === client.getUserId() ? "You" : m.sender}</bdi> <time>{new Date(m.ts).toLocaleString()}</time></header>
          <p dir="auto">{m.body}</p>
        </article>
      ))}
    </div>
  );
}

export function DirectInbox({ client, initialPeer, close }: Props) {
  const { threads, refresh } = useInbox(client);
  const ref = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [tab, filter] = useState<Filter>("Recent");
  const [query, search] = useState("");
  const [newChat, create] = useState(!!initialPeer);
  const [person, choose] = useState(initialPeer ?? "");
  const [selection, select] = useState<string>();
  const [error, warn] = useState("");
  const [blocking, confirm] = useState(false);
  const [discard, ask] = useState(false);
  // Never serialize drafts or reuse them for another recipient, even on a sync race.
  const [drafts, write] = useState(new Map<string, string>());
  const existing = newChat && person ? threads.find(t => t.peer === person && t.state !== "unsafe") : undefined;
  const thread = selection ? threads.find(t => t.id === selection) : existing;
  const peer = thread?.peer ?? person;
  const draft = thread ? drafts.get(thread.id) ?? "" : "";
  const matches = threads.filter(t => includes(t, tab) && t.peer.toLowerCase().includes(query.trim().toLowerCase()));
  const preferences = peer ? directPreference(client, peer) : undefined;
  const blocked = thread?.blocked || preferences?.blocked;
  const usable = thread && !blocked && thread.state === "ready";
  const target = localAccount(client, query);
  const people = newChat && !person ? filterPeople(knownPeople(client), query, client.getUserId())
    .filter(p => localAccount(client, p.userId) === p.userId).slice(0, 20) : [];
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  function reset() {
    if (pending.current) return;
    create(false); select(undefined); search(""); choose(""); warn(""); confirm(false);
  }
  function dismiss() {
    if (pending.current) return;
    if (discard) ask(false);
    else if (blocking) confirm(false);
    else if (drafts.size) ask(true);
    else close();
  }
  async function act(fn: () => Promise<void>, failure: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); warn(""); confirm(false);
    try { await fn(); }
    catch { warn(failure); }
    finally { pending.current = false; setBusy(false); refresh(); }
  }
  function update(id: string, body: string) {
    write(prev => {
      const next = new Map(prev);
      if (body) next.set(id, body); else next.delete(id);
      return next;
    });
  }
  function send() {
    if (!usable || !draft.trim() || !thread) return;
    void act(async () => {
      await sendDirect(client, thread.id, draft);
      update(thread.id, "");
    }, "Delivery not confirmed. Check this conversation before retrying. Your draft is still here.");
  }
  function toggle(key: "muted" | "blocked", value: boolean) {
    void act(() => setDirectPreference(client, peer, key, value), "Could not change message preferences. Check your connection.");
  }
  function answer(accept: boolean) {
    if (!thread) return;
    void act(async () => {
      await answerDirect(client, thread.id, accept);
      filter("Recent");
      if (!accept) { select(undefined); choose(""); create(false); }
    }, "Could not confirm the request. Check your inbox again before retrying.");
  }
  return (
    <dialog ref={ref} className="dm-inbox" aria-label="Private messages" data-detail={!!selection || newChat}
      onCancel={e => { e.preventDefault(); dismiss(); }}>
      <header className="dm-bar">
        <div><small>PRIVATE · <bdi>{client.getDomain()}</bdi></small><h2>Messages</h2></div>
        <button disabled={busy} aria-label="Close messages" onClick={dismiss}>Close</button>
      </header>
      {discard && <div className="dm-warning" role="alert">
        Discard unsent private drafts?
        <button onClick={() => ask(false)}>Keep writing</button><button onClick={close}>Discard drafts</button>
      </div>}
      <div className="dm-split" inert={discard || undefined}>
        <nav aria-label="Message inbox">
          <button className="dm-primary" disabled={busy} onClick={() => { reset(); create(true); }}>+ New conversation</button>
          <div className="dm-tabs">{filters.map(f => (
            <button key={f} disabled={busy} aria-label={f} aria-pressed={tab === f && !newChat}
              onClick={() => { reset(); filter(f); }}>{f}{f === "Message requests" && ` (${threads.filter(t => includes(t, f)).length})`}</button>
          ))}</div>
          <input type="search" disabled={busy || newChat} aria-label="Filter conversations" placeholder="Filter by account" value={newChat ? "" : query} onChange={e => search(e.target.value)} />
          {matches.length === 0 && <p className="dm-note">No conversations in this view.</p>}
          {matches.map(t => (
            <button className="dm-item" key={t.id} disabled={busy} aria-current={thread?.id === t.id ? "page" : undefined}
              aria-label={`Open ${t.peer}`} onClick={() => { reset(); select(t.id); }}>
              <bdi>{t.peer}</bdi>
              <span>{t.blocked ? "Blocked" : t.state === "request" ? "Request" : t.state === "waiting" ? "Pending" : t.state === "unsafe" ? "Unavailable" : t.muted ? "Muted" : t.updated ? new Date(t.updated).toLocaleDateString() : "Encrypted"}</span>
              {!t.blocked && (t.unread > 0 || t.olderUnread || t.pendingDecryption) && (
                <strong>{t.unread ? `${t.unread}${t.olderUnread || t.pendingDecryption ? "+" : ""} unread` : "Checking history"}</strong>
              )}
            </button>
          ))}
        </nav>
        <section className="dm-detail">
          <div className="dm-tools">
            <button disabled={busy} className="dm-back" onClick={reset}>← Inbox</button>
            {peer && <strong><bdi>{peer}</bdi></strong>}
            {thread && !blocked && <button disabled={busy} onClick={() => toggle("muted", !thread.muted)}>{thread.muted ? "Unmute" : "Mute"}</button>}
            {(thread || blocked) && <button disabled={busy} onClick={() => blocked ? toggle("blocked", false) : confirm(true)}>{blocked ? "Unblock" : "Block"}</button>}
          </div>
          {blocking && <div role="alert" className="dm-warning">
            Hide this account’s messages and requests in Hailing Frequency? This does not erase history or remove anyone from shared channels.
            <button onClick={() => confirm(false)}>Cancel</button><button onClick={() => toggle("blocked", true)}>Confirm block</button>
          </div>}
          {error && <p className="dm-warning" role="alert">{error}</p>}
          {blocked ? <p className="dm-note">Blocked. Messages and requests from this account are hidden.</p>
          : thread?.state === "request" ? <div className="dm-card">
            <h3>Message request</h3><p>Check the sender before joining. Accepting lets this person send you private messages.</p>
            <small>Room · <bdi>{thread.id}</bdi></small>
            <button disabled={busy} className="dm-primary" onClick={() => answer(true)}>Accept request</button>
            <button disabled={busy} onClick={() => answer(false)}>Decline</button>
          </div> : thread?.state === "waiting" ? <p className="dm-note" role="status">Waiting for acceptance</p>
          : usable && thread ? <>
            <small className="dm-security">End-to-end encrypted · Verify the account ID above</small>
            {thread.olderUnread ? <p role="status" className="dm-security">Earlier messages may be unread. Load more at the top to catch up.</p>
              : thread.pendingDecryption && <p role="status" className="dm-security">Waiting for message keys. Unread count is incomplete.</p>}
            <DirectLog key={thread.id} client={client} thread={thread} refresh={refresh} />
            <form className="dm-compose" onSubmit={e => { e.preventDefault(); send(); }}>
              <textarea key={thread.id} rows={2} maxLength={4000} aria-label="Private message" placeholder="Write a private message…" value={draft}
                readOnly={busy} onChange={e => update(thread.id, e.target.value)} onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) send(); }
                }} />
              <button className="dm-primary" disabled={busy || !draft.trim()}>Send</button>
            </form>
          </> : selection || thread ? <p className="dm-note" role="status">Conversation unavailable. Waiting for sync or a verified two-person room. Sending is disabled.</p>
          : newChat ? <div className="dm-card">
            <h3>New conversation</h3>
            {person ? <><p>Send a private request to <bdi>{person}</bdi>? You can write after they accept.</p>
              <button className="dm-primary" disabled={busy} onClick={() => void act(async () => {
                const id = await startDirect(client, person);
                select(id); create(false); choose(""); filter("Recent"); search("");
              }, "Request not confirmed. Check Recent before trying again.")}>Send message request</button>
              <button disabled={busy} onClick={() => { choose(""); search(""); warn(""); confirm(false); }}>Choose someone else</button></>
            : <><label>Username or full account ID<input type="search" maxLength={255} placeholder="Search shared rooms or type a username" value={query} onChange={e => search(e.target.value)} /></label>
              {target && !people.some(p => p.userId === target) && <button onClick={() => choose(target)}>Review spelling · <bdi>{target}</bdi></button>}
              {people.map(p => <button key={p.userId} onClick={() => choose(p.userId)}><bdi>{p.displayName}</bdi> · <bdi>{p.userId}</bdi></button>)}
              <p>Only other accounts on <bdi>{client.getDomain()}</bdi> can be contacted here.</p></>}
          </div> : <div className="dm-card"><h3>Private conversations</h3><p>Open a thread or choose New conversation. Check Message requests for new senders. Private messages never go to your active channel.</p></div>}
        </section>
      </div>
    </dialog>
  );
}