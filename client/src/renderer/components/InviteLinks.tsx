import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";
import { Input } from "./Input";
import { LoungeDialog } from "./LoungeDialog";
import { registration, type RegistrationServer } from "../matrix/registration";
import {
  inviteURL,
  parseInvite,
  type Received,
  type Invite,
  type History,
  type Starter,
  type Claims,
} from "../matrix/inviteLinks";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import "./inviteLinks.css";

function expires(value: number) {
  return value ? new Date(value).toLocaleString() : "Never";
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Could not confirm this action.";
}
export function InviteSummary({ link }: { link: Invite }) {
  return (
    <div className="reg-box invite-summary">
      <div className="lg-kicker">COMMUNITY INVITATION</div>
      <strong>Invited by {link.issuer}</strong>
      <p>
        {link.review
          ? "Administrator approval required"
          : "Preapproved · anyone with this link can claim a use"}
        {link.role ? ` · ${link.role}` : ""}
      </p>
      {link.rooms.length > 0 && (
        <p>
          Room invitations: {link.rooms.map((r) => r.name).join(" · ")}. Accept
          separately after sign-in.
        </p>
      )}
      {!link.rooms.length && <p>Community access only. After approval and sign-in, use Browse channels to join eligible listed rooms.</p>}
      <small>Expires: {expires(link.expires)}</small>
    </div>
  );
}
export function InviteField({
  url,
  choose,
}: {
  url: string;
  choose: (result: Received) => void;
}) {
  const [input, setInput] = useState("");
  const previewRequest = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      previewRequest.current?.abort();
      previewRequest.current = null;
    },
    [url],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function preview() {
    if (previewRequest.current) return;
    const controller = new AbortController();
    previewRequest.current = controller;
    setBusy(true);
    setError("");
    try {
      const parsed = parseInvite(url, input);
      if (!parsed.code) throw Error("Enter the invitation.");
      const link = await registration(
        { url: parsed.url },
        { action: "preview", code: parsed.code },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      choose({ ...parsed, link });
      setInput("");
    } catch (e) {
      if (!controller.signal.aborted) setError(message(e));
    } finally {
      if (previewRequest.current === controller) {
        previewRequest.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <form
      className="lg-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void preview();
      }}
    >
      <Input
        label="Invitation link or code"
        aria-label="Invitation link or code"
        type="password"
        maxLength={512}
        required
        autoComplete="off"
        disabled={busy}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Paste link or HF2-…"
      />
      <Button disabled={busy || !input.trim()}>
        {busy ? "Checking…" : "Preview invitation"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
export function MyInvitations({
  server,
  initial,
  close,
}: {
  server: RegistrationServer;
  initial?: Received;
  close: () => void;
}) {
  const [selected, setSelected] = useState(
    initial?.url === new URL(server.url).origin ? initial : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [mine, setMine] = useState<Claims>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    registration(server, { action: "mine" }, ctl.signal)
      .then((data) => {
        if (!ctl.signal.aborted) setMine(data);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setMine(undefined);
      });
    return () => ctl.abort();
  }, [server, refresh]);
  async function accept() {
    if (busy || !selected) return;
    setBusy(true);
    setError("");
    try {
      const result = await registration(server, {
        action: "redeem",
        code: selected.code,
      });
      setSelected(undefined);
      setSubmitted(result.state === "pending" ? result.id : "");
      setNote(
        result.state === "pending"
          ? "Request sent for approval."
          : result.delivery === "incomplete"
            ? "Accepted. Ask the inviter to finish room invitations."
            : result.delivery === "none"
              ? "Invitation accepted. Open Browse channels to find eligible rooms and choose Join."
              : "Invitation accepted. Check the Lounge for any room invitations.",
      );
      setRefresh((v) => v + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <LoungeDialog
      title="Community invitations"
      kicker={new URL(server.url).host}
      busy={busy}
      close={close}
    >
      <div className="lg-stack">
        {selected ? (
          <>
            <InviteSummary link={selected.link} />
            <Button disabled={busy} onClick={() => void accept()}>
              {selected.link.review ? "Request access" : "Accept invitation"}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setSelected(undefined);
                setError("");
              }}
            >
              Use a different code
            </Button>
          </>
        ) : (
          <InviteField
            url={server.url}
            choose={(v) => {
              setSelected(v);
              setSubmitted("");
              setNote("");
              setError("");
            }}
          />
        )}
        {note && <p role="status">{note}</p>}
        {submitted && !mine?.claims.some((c) => c.requestId === submitted) && (
          <strong>Reference: {submitted.slice(0, 10)}</strong>
        )}
        {error && <p role="alert">{error}</p>}
        {mine && (
          <>
            <p>Starting roles: {mine.roles.join(", ") || "None"}</p>
            {mine.claims.map((c) => (
              <small key={c.id}>
                <strong>Reference: {c.requestId.slice(0, 10)}</strong> ·{" "}
                {c.state === "created" ? "accepted" : c.state}
                {c.delivery === "incomplete"
                  ? " · ask inviter to finish room invitations"
                  : ""}
              </small>
            ))}
          </>
        )}
        <div className="reg-line">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setRefresh((v) => v + 1)}
          >
            Refresh
          </Button>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Close
          </Button>
        </div>
      </div>
    </LoungeDialog>
  );
}
function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div>
      <label className="text-sm">
        {label}
        <input
          className="invite-copy"
          aria-label={label}
          readOnly
          onClick={(e) => e.currentTarget.select()}
          value={value}
        />
      </label>
      <button
        className="invite-copy-btn"
        onClick={() =>
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(value))
            .then(() => setCopied("Copied"))
            .catch(() => setCopied("Select and copy manually"))
        }
      >
        {copied || `Copy ${label.toLowerCase()}`}
      </button>
    </div>
  );
}
export function LinkManager({
  server,
  nodes,
  listedChannels,
  close,
  back,
  busy,
  setBusy,
}: {
  server: RegistrationServer;
  nodes: HierarchyNode[];
  listedChannels?: number;
  close: () => void;
  back: () => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const [hours, setHours] = useState(24);
  const [limit, setLimit] = useState(1);
  const [role, setRole] = useState<Starter>("Recruit");
  const [review, setReview] = useState(true);
  const [net, setNet] = useState("");
  const [children, setChildren] = useState<string[]>([]);
  const initialLoad = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<History>();
  const [code, setCode] = useState("");
  const [issuedId, setIssuedId] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [armed, setArmed] = useState(false);
  const nets = nodes.filter((n) => n.type === "net" && !n.isBroadcast);
  const parent = nets.find((n) => n.id === net);
  const options =
    parent?.children.filter((c) => c.type === "voice" || c.type === "text") ??
    [];
  const rooms = parent
    ? [parent, ...options.filter((c) => children.includes(c.id))].map(
        ({ id, name }) => ({ id, name }),
      )
    : [];
  const danger = !review || !hours || !limit;
  async function act(mode: "create" | "load" | "revoke") {
    if (busy) return;
    setBusy(true);
    setError("");
    setConfirm("");
    initialLoad.current?.abort();
    try {
      if (mode === "create") {
        if (net && (!parent || rooms.length !== children.length + 1))
          throw Error("Room selection changed. Review the rooms.");
        const created = await registration(server, {
          action: "issue",
          hours,
          limit,
          role,
          review,
          rooms,
        });
        setIssuedId(created.id);
        setCode(created.code);
        setArmed(false);
      } else if (mode === "revoke") {
        await registration(server, { action: "revoke", id: confirm });
        setCode("");
      }
      setHistory(await registration(server, { action: "links" }));
    } catch (e) {
      setHistory(undefined);
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    initialLoad.current = controller;
    registration(server, { action: "links" }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setHistory(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [server]);
  return (
    <div className="lg-stack invite-manager">
      <div className="reg-line">
        <Button variant="ghost" disabled={busy} onClick={back}>
          Requests
        </Button>
        <Button variant="ghost" disabled={busy} onClick={close}>
          Close
        </Button>
      </div>
      {code ? (
        <div className="reg-box">
          <h3>Invitation ready</h3>
          <strong>Link ID: {issuedId.slice(0, 8)}</strong>
          <p>
            Save now. You can revoke this link later, but cannot retrieve the
            code again.
          </p>
          <CopyValue
            label="Invitation link"
            value={inviteURL(server.url, code)}
          />
          <CopyValue label="Invitation code" value={code} />
          <Button variant="ghost" disabled={busy} onClick={() => setCode("")}>
            Done
          </Button>
        </div>
      ) : (
        <>
          <fieldset
            className="lg-stack"
            disabled={busy}
            onChange={() => setArmed(false)}
          >
            <div className="invite-settings">
              <label>
                Expires after
                <select
                  value={hours}
                  onChange={(e) => setHours(+e.target.value)}
                >
                  {[
                    [1, "1 hour"],
                    [24, "24 hours"],
                    [168, "7 days"],
                    [720, "30 days"],
                    [0, "Never"],
                  ].map(([v, title]) => (
                    <option key={v} value={v}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Maximum uses
                <select
                  value={limit}
                  onChange={(e) => setLimit(+e.target.value)}
                >
                  {[1, 2, 5, 10, 25, 50, 100, 0].map((v) => (
                    <option key={v} value={v}>
                      {v || "Unlimited"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Starting role
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Starter)}
              >
                {["", "Guest", "Recruit", "Member"].map((r) => (
                  <option key={r} value={r}>
                    {r || "None"}
                  </option>
                ))}
              </select>
            </label>
            <small>
              Starting roles label members. They do not grant administrative
              privileges or access to private channels.
            </small>
            <label>
              <input
                type="checkbox"
                checked={review}
                onChange={(e) => setReview(e.target.checked)}
              />{" "}
              Require administrator approval
            </label>
            <div className="reg-box" aria-label="Joining channels">
              <strong>Browse channels</strong>
              <p>Members choose Join for each listed channel they can view. No need to invite them room by room.</p>
              {listedChannels === 0 ? (
                <p className="invite-warn"><strong>No channels listed.</strong> Use Server settings → Channels → New member preview to review and list rooms. A community link alone won’t put them in the sidebar.</p>
              ) : listedChannels !== undefined ? (
                <small>{listedChannels} listed across the server. Each person’s View rules determine which ones appear.</small>
              ) : <small>Ask the community owner to check listings and View permissions first. Older servers may require individual invitations.</small>}
              {role === "Member" && <small>For restricted channels the owner must assign a channel role under Role assignments. The Member label alone won’t grant access.</small>}
            </div>
            <label>
              Optional direct invitations
              <select
                value={net}
                onChange={(e) => {
                  setNet(e.target.value);
                  setChildren([]);
                }}
              >
                <option value="">Community only · choose channels after sign-in</option>
                {nets.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} · {n.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            {parent && (
              <div className="reg-box">
                <strong>{parent.name} · includes main voice membership</strong>
                <p>
                  {rooms.length} of 5 direct invitations, including the category.
                  Anyone with the link can preview these names. For more channels,
                  list them by permissions instead of sending more invitations.
                </p>
                {options.map((c) => (
                  <label key={c.id}>
                    <input
                      type="checkbox"
                      checked={children.includes(c.id)}
                      disabled={
                        children.length >= 4 && !children.includes(c.id)
                      }
                      onChange={(e) =>
                        setChildren(
                          e.target.checked
                            ? [...children, c.id]
                            : children.filter((id) => id !== c.id),
                        )
                      }
                    />{" "}
                    {c.type === "text" ? "#" : "Voice ·"} {c.name} ·{" "}
                    {c.id.slice(0, 8)}
                  </label>
                ))}
                <small>
                  Recipients must accept direct invitations. If encrypted voice
                  is not ready after joining, use Finish voice setup in Channel guide.
                </small>
              </div>
            )}
          </fieldset>
          <small>
            A use is spent when someone submits, even if denied. Previewing is
            free.
          </small>
          {danger && (
            <label className="invite-warn">
              <input
                disabled={busy}
                type="checkbox"
                checked={armed}
                onChange={(e) => setArmed(e.target.checked)}
              />{" "}
              I understand this link{" "}
              {review
                ? "requires review"
                : "allows account creation without review"}
              {!hours ? " and never expires" : ""}
              {!limit ? " and allows unlimited uses" : ""}.
            </label>
          )}
          <Button
            disabled={busy || !!confirm || (danger && !armed)}
            onClick={() => void act("create")}
          >
            Generate invitation
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="reg-line">
        <h3>Issued links</h3>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void act("load")}
        >
          Refresh links
        </Button>
      </div>
      {history?.links.length === 0 && <p>No invitations yet.</p>}
      {history?.links.map((l) => (
        <article className="reg-box" key={l.id}>
          <strong>
            {l.id.slice(0, 8)} ·{" "}
            {l.revoked
              ? "Revoked"
              : l.expires && l.expires <= Date.now()
                ? "Expired"
                : l.limit && l.used >= l.limit
                  ? "Used up"
                  : l.review
                    ? "Approval required"
                    : "Preapproved"}
          </strong>
          <small>
            {l.issuer} · {l.used}/{l.limit || "∞"} used · {l.role || "No role"}
          </small>
          <small>Expires: {expires(l.expires)}</small>
          <small>{l.rooms.map((r) => r.name).join(" · ") || "No rooms"}</small>
          {!l.revoked &&
            (confirm === l.id ? (
              <>
                <p>
                  Cancel this link and its unactivated requests? Existing
                  accounts and room invitations stay intact.
                </p>
                <div className="reg-line">
                  <Button disabled={busy} onClick={() => void act("revoke")}>
                    Confirm revocation
                  </Button>
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() => setConfirm("")}
                  >
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <Button
                disabled={busy}
                variant="ghost"
                onClick={() => setConfirm(l.id)}
              >
                Revoke
              </Button>
            ))}
        </article>
      ))}
      {history && (
        <details>
          <summary>Invitation history</summary>
          {history.events.map((e, i) => (
            <div className="reg-event" key={i}>
              {e.actor} · {e.event} · {e.id.slice(0, 8)}
              <small>{new Date(e.at).toLocaleString()}</small>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
