import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { ChannelType, type Channel } from "../matrix/channelTypes";
import { sendTextMessage, timelineToMessages, type ChatMessage } from "../matrix/messages";
import { OperationState, type Operation } from "../matrix/operationTypes";
import { startInstant } from "../matrix/operationTime";
import { OpsIcon } from "./OperationsNav";
import { filterMessages, initials, watchChat } from "./communityChatModel";
import "./communityChat.css";

interface Props {
  client: MatrixClient;
  channel: Channel;
  netName: string;
  operation: Operation | null;
  open: (id: string) => void;
  showEvents?: boolean;
  calendar: () => void;
  members: () => void;
  message?: (peer: string) => void;
}

export function CommunityChat(props: Props) {
  const { client, channel } = props;
  const me = client.getUserId();
  if (channel.type !== ChannelType.TEXT || !me) return null;
  // Remount before paint: no previous timeline, draft, filter or pending send
  // belongs in a newly selected room, even when both are named #general.
  return <RoomChat key={JSON.stringify([me, channel.netId, channel.id])} {...props} me={me} />;
}

function RoomChat(props: Props & { me: string }) {
  const { client, channel, me } = props;
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => watchChat(client, channel.id, refresh), [client, channel.id]);
  const room = client.getRoom(channel.id);
  const joined = room?.getMyMembership() === "join";
  const messages = useMemo(
    () => joined && room ? timelineToMessages(room, me) : [],
    [room, joined, me, version],
  );
  if (!joined) return <p role="status">This channel is unavailable. Check your membership.</p>;
  return <Conversation {...props} messages={messages} />;
}

const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  mine: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-1a8 6 0 0 1 16 0v1",
  bell: "M5 10a7 7 0 0 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7M10 20q2 3 4 0",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  send: "M3 3l19 9-19 9 4-9-4-9ZM7 12h14",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

function Message({ message, open }: { message: ChatMessage; open?: (peer: string) => void }) {
  const { senderId, senderName, body, timestamp } = message;
  const date = new Date(timestamp);
  return (
    <article className="cc-message" data-own={message.isOwn}>
      <span className="cc-avatar" aria-hidden="true">{initials(senderName, senderId)}</span>
      <div className="cc-byline">
        <strong title={senderId}><bdi>{senderName || senderId}</bdi></strong>
        {Number.isFinite(+date) ? (
          <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
        ) : "Time unknown"}
        <details>
          <summary><span aria-hidden="true">··· </span>More</summary>
          <bdi>{senderId}</bdi>
          {open && !message.isOwn && (
            <button className="hf-small" aria-label={`Message ${senderId}`} onClick={() => open(senderId)}>Message</button>
          )}
        </details>
      </div>
      <p dir="auto">{body}</p>
    </article>
  );
}

function SignupCard({ operation, open }: { operation: Operation; open: Props["open"] }) {
  const start = startInstant(operation.scheduledStart, true);
  return (
    <aside className="cc-card" aria-label="Selected operation">
      <div className="cc-sky">
        <div className="cc-kicker"><span>{operation.state}</span> Operations</div>
        <h3><bdi>{operation.name}</bdi></h3>
        <div className="cc-date">
          <OpsIcon name="calendar" />
          {start ? (
            <time dateTime={start.toISOString()}>
              {start.toLocaleString(undefined, {
                weekday: "short", month: "short", day: "numeric", year: "numeric",
                hour: "numeric", minute: "2-digit", timeZoneName: "short",
              })}
            </time>
          ) : "Time TBD"}
        </div>
      </div>
      <div className="cc-card-actions">
        <span>Commander · <bdi>{operation.commanderId}</bdi></span>
        <button type="button" onClick={() => open(operation.id)}>
          <Icon name="arrow" /> Fleet signup
        </button>
      </div>
    </aside>
  );
}

function Conversation({
  client, channel, messages, operation, open, calendar, showEvents = true, members, netName, me, message: openDM,
}: Props & { messages: ChatMessage[]; me: string }) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"All" | "Mine" | "Mentions">("All");
  const filtered = !!query.trim() || scope !== "All";
  const visible = useMemo(() => {
    const matches = filterMessages(messages, query);
    if (scope === "Mine") return matches.filter((m) => m.isOwn);
    if (scope === "Mentions") return matches.filter((m) => m.body.includes(me));
    return matches;
  }, [messages, me, query, scope]);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (feed.current && follow.current && !filtered) feed.current.scrollTop = feed.current.scrollHeight;
  }, [messages, filtered, operation?.id]);
  function clearSearch() {
    setQuery("");
    setSearching(false);
  }
  const active = operation?.state === OperationState.PLANNING || operation?.state === OperationState.ACTIVE;
  // Anchor once, so new messages arrive below the card instead of moving it.
  const [anchor] = useState(() => (messages.at(-2) ?? messages[0])?.eventId);
  const split = filtered ? 0 : visible.findIndex((m) => m.eventId === anchor) + 1;

  return (
    <section className="cc-chat">
      <header className="cc-head">
        <h2 title={netName}><span aria-hidden="true">#</span> <bdi>{channel.name}</bdi></h2>
        {showEvents && <button type="button" className="cc-event" onClick={active ? () => open(operation.id) : calendar}>
          <OpsIcon name="calendar" />{active ? "Fleet signup" : "Calendar"}
        </button>}
        <button type="button" aria-label="Members" title="Members" onClick={members}>
          <OpsIcon name="org" />
        </button>
      </header>
      <div className="cc-tools">
        {searching ? (
          <>
            <Icon name="search" />
            <input type="search" autoFocus aria-label="Search loaded messages"
              placeholder="Search messages or senders" value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") clearSearch(); }} />
            <button type="button" onClick={clearSearch}>Close</button>
          </>
        ) : (
          <button type="button" onClick={() => setSearching(true)}><Icon name="search" /> Search</button>
        )}
        {(["Mine", "Mentions"] as const).map((name) => (
          <button type="button" key={name} aria-pressed={scope === name}
            title={name === "Mine" ? "My messages" : `Messages containing ${me}`}
            onClick={() => setScope(scope === name ? "All" : name)}>
            <Icon name={name === "Mine" ? "mine" : "bell"} /> {name}
          </button>
        ))}
      </div>
      <div className="cc-feed" ref={feed} aria-label="Messages" role="region" tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          if (!filtered) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}>
        {filtered && !visible.length ? (
          <div className="cc-empty">
            <strong>No matching messages</strong>
            <button type="button" onClick={() => { clearSearch(); setScope("All"); }}>Clear filters</button>
          </div>
        ) : !messages.length && (
          <div className="cc-empty">
            <strong>No messages yet in #<bdi>{channel.name}</bdi></strong>
            <p>{channel.topic || "Say hello or share a meeting point with the crew."}</p>
          </div>
        )}
        {visible.slice(0, split).map((message) => <Message key={message.eventId} message={message} open={openDM} />)}
        {active && !filtered && <SignupCard operation={operation} open={open} />}
        {visible.slice(split).map((message) => <Message key={message.eventId} message={message} open={openDM} />)}
      </div>
      <Composer client={client} channel={channel} me={me} />
    </section>
  );
}

function Composer({ client, channel, me }: Pick<Props, "client" | "channel"> & { me: string }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  async function send() {
    if (!draft.trim() || sending) return;
    if (client.getUserId() !== me || client.getRoom(channel.id)?.getMyMembership() !== "join") {
      setFailed(true);
      return;
    }
    setSending(true);
    setFailed(false);
    input.current?.focus();
    try {
      await sendTextMessage(client, channel.id, draft);
      setDraft("");
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="cc-compose">
      {failed && <p role="alert">Send not confirmed. Check the chat before retrying.</p>}
      {picking && (
        <div className="cc-picker" role="group" aria-label="Insert a member ID">
          {client.getRoom(channel.id)?.getJoinedMembers().map(({ name, userId }) => (
            <button type="button" key={userId} onClick={() => {
              setDraft(`${draft}${draft && !/\s$/.test(draft) ? " " : ""}${userId} `);
              setPicking(false);
              input.current?.focus();
            }}>
              <bdi>{name}</bdi> <bdi>{userId}</bdi>
            </button>
          ))}
        </div>
      )}
      <div className="cc-entry">
        {channel.encrypted && <span title="Room encryption enabled"><Icon name="lock" /></span>}
        <button type="button" aria-label="Mention a member" title="Insert member ID"
          aria-expanded={picking} disabled={sending} onClick={() => setPicking(!picking)}>@</button>
        <textarea
          onFocus={() => setPicking(false)}
          ref={input} rows={1} readOnly={sending}
          aria-label={`Message input for ${channel.name}`}
          placeholder={`Message #${channel.name}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!e.repeat) void send();
            }
          }}
        />
        <button type="button" aria-label={sending ? "Sending" : "Send"} title="Send"
          disabled={sending || !draft.trim()} onClick={() => void send()}>
          <Icon name="send" />
        </button>
      </div>
    </div>
  );
}
