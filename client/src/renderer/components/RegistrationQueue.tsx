import { useEffect, useState, type ReactNode } from "react";
import {
  registration,
  RegistrationError,
  type Review,
  type RegistrationServer,
  type RequestEntry,
} from "../matrix/registration";
import { InviteSummary, LinkManager } from "./InviteLinks";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import { Button } from "./Button";
import { LoungeDialog } from "./LoungeDialog";
import "./registration.css";

const pollMs = 30_000;
const maxRetryMs = 300_000;

function shouldRetryCount(error: unknown) {
  if (!(error instanceof RegistrationError)) return false;
  const { status } = error;
  return (
    status === "network" ||
    (typeof status === "number" &&
      [408, 429, 500, 502, 503, 504].includes(status))
  );
}

function RegistrationHistory({ audit }: Pick<Review, "audit">) {
  if (!audit.length) return <p>No registration history yet.</p>;
  return (
    <>
      {audit.map((a, i) => (
        <div key={i} className="reg-event">
          <strong>
            {a.username} · {a.action}
          </strong>
          <small>
            {a.actor} · {new Date(a.at).toLocaleString()}
          </small>
        </div>
      ))}
    </>
  );
}

export type QueuePage = "requests" | "links" | "history";
export function RegistrationQueue({
  server,
  nodes = [],
  listedChannels,
  open,
  setOpen,
  settings,
}: {
  server: RegistrationServer;
  nodes?: HierarchyNode[];
  listedChannels?: number;
  open: boolean;
  setOpen: (value: boolean) => void;
  settings?: (open: ((page: QueuePage) => void) | undefined) => ReactNode;
}) {
  const [view, setView] = useState<QueuePage>("requests");
  const [count, setCount] = useState<number | "?" | null>(null);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [choice, setChoice] = useState<{
    entry: RequestEntry;
    decision: "approve" | "deny";
  }>();
  useEffect(() => {
    if (open) return;
    const abort = new AbortController();
    let timer: number;
    let delay = pollMs;
    async function update() {
      try {
        const data = await registration(
          server,
          { action: "count" },
          abort.signal,
        );
        if (abort.signal.aborted) return;
        setCount(data.pending);
        delay = pollMs;
      } catch (e) {
        if (abort.signal.aborted) return;
        if (!shouldRetryCount(e)) {
          setCount(null);
          return;
        }
        // Only keep a manual refresh path if this session already proved access.
        setCount((previous) => (previous === null ? null : "?"));
        delay = Math.min(delay * 2, maxRetryMs);
      }
      timer = window.setTimeout(update, delay);
    }
    void update();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [open, server]);
  function show(page: QueuePage) {
    if (count === null || busy) return;
    setOpen(true);
    void load(false, page);
  }
  async function load(decide = false, page: QueuePage = "requests") {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (decide && choice) {
        const { entry, decision } = choice;
        const result = await registration(server, {
          action: "decide",
          id: entry.id,
          decision,
        });
        setMessage(
          `${entry.username}: ${result.state}.${result.delivery === "incomplete" ? " Room delivery incomplete. Invite manually." : ""}`,
        );
      }
      setChoice(undefined);
      setReview(undefined);
      const updated = await registration(server, { action: "queue" });
      setReview(updated);
      setCount(updated.requests.length);
      setView(page);
    } catch (e) {
      setReview(undefined);
      setChoice(undefined);
      if (
        e instanceof RegistrationError &&
        ["signed-out", 401, 403, 404].includes(e.status)
      ) {
        setCount(null);
        setMessage("");
      }
      setError(e instanceof Error ? e.message : "Refresh before continuing.");
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (!busy) {
      setChoice(undefined);
      setReview(undefined);
      setError("");
      setMessage("");
      setView("requests");
      setOpen(false);
    }
  }
  return (
    <>
      {count !== null && (
        <button
          className="reg-badge"
          aria-label={`Registration requests (${count === "?" ? "count unavailable" : count})`}
          title="Registration requests"
          onClick={() => show("requests")}
        >
          <span aria-hidden="true">♙</span>
          <span className="reg-caption">Requests</span> <b>{count}</b>
        </button>
      )}
      {settings?.(count === null ? undefined : show)}
      {open && (
        <LoungeDialog
          title={
            view === "links" ? "Invite links" :
            view === "history" ? "Registration history" : "Registration requests"
          }
          close={close}
          busy={busy}
          kicker="SERVER ADMINISTRATION"
        >
          {view === "links" ? (
            <LinkManager
              server={server}
              nodes={nodes}
              listedChannels={listedChannels}
              close={close}
              back={() => {
                setView("requests");
                void load();
              }}
              busy={busy}
              setBusy={setBusy}
            />
          ) : view === "history" && review ? (
            <div className="lg-stack reg-admin">
              <div className="reg-line">
                <Button variant="ghost" onClick={() => setView("requests")}>Requests</Button>
                <Button variant="ghost" onClick={close}>Close</Button>
              </div>
              <RegistrationHistory audit={review.audit} />
            </div>
          ) : (
            <div className="lg-stack reg-admin">
              <p>
                {new URL(server.url).host} · Check the applicant’s reference. An
                invitation may include a starting role and room invitations.
              </p>
              {message && <p role="status">{message}</p>}
              {error && <p role="alert">{error}</p>}
              {choice ? (
                <div className="reg-box">
                  <h3>
                    {choice.decision === "approve" ? "Approve" : "Deny"} access
                    for <bdi>{choice.entry.username}</bdi>?
                  </h3>
                  <small>Reference: {choice.entry.id.slice(0, 10)}</small>
                  {choice.entry.source && (
                    <InviteSummary link={choice.entry.source} />
                  )}
                  <p>
                    {choice.entry.existing
                      ? "This is an existing account. The decision only affects this invitation."
                      : choice.decision === "approve"
                        ? "Verify the reference with the person you know. Never ask for their private code. Approval lets its holder set a password."
                        : "This request will close without creating an account."}
                  </p>
                  <div className="reg-line">
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setChoice(undefined)}
                    >
                      Cancel
                    </Button>
                    <Button disabled={busy} onClick={() => void load(true)}>
                      {choice.decision === "approve"
                        ? "Confirm approval"
                        : "Confirm denial"}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="reg-line">
                    <Button
                      disabled={busy || !review}
                      onClick={() => setView("links")}
                    >
                      Invite links
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void load()}
                    >
                      Refresh
                    </Button>
                    <Button
                      data-initial
                      variant="ghost"
                      disabled={busy}
                      onClick={close}
                    >
                      Close
                    </Button>
                  </div>
                  {busy && <p role="status">Loading requests…</p>}
                  {review && !busy && (
                    <>
                      {!review.requests.length && <p>No pending requests.</p>}
                      {review.requests.map((entry) => (
                        <article className="reg-box" key={entry.id}>
                          <h3>
                            <bdi>{entry.username}</bdi>
                          </h3>
                          <small>Reference: {entry.id.slice(0, 10)}</small>
                          {entry.source && (
                            <>
                              <small>
                                {entry.existing
                                  ? "Existing account"
                                  : "New account"}{" "}
                                · {entry.source.id.slice(0, 8)}
                              </small>
                              <InviteSummary link={entry.source} />
                            </>
                          )}
                          {entry.display && (
                            <p>
                              Display name: <bdi>{entry.display}</bdi>
                            </p>
                          )}
                          <small>
                            Expires {new Date(entry.expires).toLocaleString()}
                          </small>
                          {entry.note && (
                            <blockquote>
                              <bdi>{entry.note}</bdi>
                            </blockquote>
                          )}
                          <div className="reg-line">
                            <Button
                              onClick={() =>
                                setChoice({ entry, decision: "approve" })
                              }
                            >
                              Approve
                            </Button>
                            <Button
                              variant="ghost"
                              onClick={() =>
                                setChoice({ entry, decision: "deny" })
                              }
                            >
                              Deny
                            </Button>
                          </div>
                        </article>
                      ))}
                      <details>
                        <summary>Registration history</summary>
                        <RegistrationHistory audit={review.audit} />
                      </details>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </LoungeDialog>
      )}
    </>
  );
}
