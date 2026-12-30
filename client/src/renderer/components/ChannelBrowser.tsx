import { useEffect, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { registration, type RegistrationServer } from "../matrix/registration";
import type { ChannelDirectory } from "../matrix/layoutTypes";
import { joinListed } from "../matrix/channelAccess";
import { LoungeDialog } from "./LoungeDialog";
import "./channelOrganizer.css";

interface Props {
  client: MatrixClient;
  server: RegistrationServer;
  close: () => void;
  changed: () => void;
}
export function ChannelBrowser({ client, server, close, changed }: Props) {
  const [directory, setDirectory] = useState<ChannelDirectory>();
  const [search, filter] = useState("");
  const [version, refresh] = useState(0);
  const [progress, report] = useState("");
  const [error, fail] = useState("");
  const [pending, wait] = useState(false);
  const writing = useRef(false);
  const ctl = useRef<AbortController | null>(null);
  const actor = client.getUserId();
  useEffect(() => {
    const request = new AbortController();
    ctl.current = request;
    setDirectory(undefined);
    fail("");
    registration(server, { action: "layoutDirectory" }, request.signal)
      .then((data) => {
        if (request.signal.aborted) return;
        if (data.actor !== client.getUserId() || actor !== data.actor)
          throw Error("Account changed. Reopen the channel list.");
        setDirectory(data);
      })
      .catch((e) => {
        if (!request.signal.aborted)
          fail(
            e instanceof Error
              ? e.message
              : "Could not load available channels.",
          );
      });
    return () => request.abort();
  }, [actor, server, version, client]);
  const joined = (id: string) =>
    client.getRoom(id)?.getMyMembership() === "join";
  const query = search.toLowerCase().trim();
  const groups =
    directory?.actor === actor
      ? directory.categories.flatMap((c) => {
          if (c.name.toLowerCase().includes(query)) return [c];
          const channels = c.channels.filter((h) =>
            h.name.toLowerCase().includes(query),
          );
          return channels.length ? [{ ...c, channels }] : [];
        })
      : [];
  async function join(ids: string[], name: string) {
    const signal = ctl.current?.signal;
    if (!directory || !signal || signal.aborted || writing.current || error)
      return;
    writing.current = true;
    wait(true);
    report(`Joining ${name}…`);
    try {
      await joinListed(
        client,
        directory,
        ids,
        (id) =>
          registration(
            server,
            {
              action: "layoutRequest",
              revision: directory.revision,
              roomId: id,
            },
            signal,
          ),
        signal,
      );
      if (!signal.aborted)
        report(`Joined ${name}. Allow a moment for the Lounge to sync.`);
    } catch {
      if (!signal.aborted) {
        report("");
        fail(
          "Join not confirmed. A category or invitation may already be in the Lounge. Check your rooms and refresh before trying again.",
        );
        setDirectory(undefined);
      }
    } finally {
      writing.current = false;
      if (!signal.aborted) {
        wait(false);
        changed();
      }
    }
  }
  return (
    <LoungeDialog title="Browse channels" busy={pending} close={close}>
      <div className="lg-stack cb-directory">
        <p>
          Your roles and View permissions determine what’s listed. Joining adds
          room membership, not a voice connection. This does not turn on your
          microphone.
        </p>
        <div className="cb-controls">
          <input
            type="search"
            data-initial
            value={search}
            aria-label="Filter channels"
            placeholder="Find a category or channel"
            onChange={(e) => filter(e.target.value)}
          />
          <button
            className="community-action"
            disabled={pending}
            onClick={() => {
              report("");
              refresh((v) => v + 1);
            }}
          >
            Refresh
          </button>
          <button
            className="community-action"
            disabled={pending}
            onClick={close}
          >
            Close
          </button>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : progress ? (
          <p role="status">{progress}</p>
        ) : !directory ? (
          <p role="status">Checking available channels…</p>
        ) : !groups.length ? (
          <p>
            {query
              ? "No matches."
              : "No channels listed for you yet. Ask the owner to check your community membership, channel listings and View permissions."}
          </p>
        ) : null}
        {groups.map((g) => {
          const inGroup = joined(g.id);
          return (
            <section key={g.id}>
              <div className="cb-row">
                <h3>
                  <bdi>{g.name}</bdi>
                </h3>
                {inGroup ? (
                  <small>Joined</small>
                ) : (
                  <button
                    className="community-action"
                    disabled={pending}
                    aria-label={`Join category ${g.name}`}
                    onClick={() => void join([g.id], g.name)}
                  >
                    Join category
                  </button>
                )}
              </div>
              <small>
                <bdi>{g.id}</bdi>
              </small>
              {g.channels.map((h) => {
                const inChannel = joined(h.id);
                const ids = [
                  ...(!inGroup ? [g.id] : []),
                  ...(!inChannel ? [h.id] : []),
                ];
                return (
                  <div className="cb-row" key={h.id}>
                    <div>
                      <span>{h.kind === "voice" ? "Voice · " : "# "}</span>
                      <bdi>{h.name}</bdi>
                      <small>
                        <bdi>{h.id}</bdi>
                      </small>
                    </div>
                    {!ids.length ? (
                      <small>Joined</small>
                    ) : (
                      <button
                        className="community-action"
                        disabled={pending}
                        aria-label={
                          inGroup
                            ? `Join channel ${g.name} / ${h.name}`
                            : inChannel
                              ? `Join category ${g.name} for ${h.name}`
                              : `Join both ${g.name} / ${h.name}`
                        }
                        onClick={() =>
                          void join(ids, inChannel ? g.name : h.name)
                        }
                      >
                        {inGroup
                          ? "Join"
                          : inChannel
                            ? "Join category"
                            : "Join both"}
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
        {!!groups.length && (
          <p>
            Join both adds the category and selected channel only. Voice may
            also need key setup by a manager.
          </p>
        )}
      </div>
    </LoungeDialog>
  );
}
