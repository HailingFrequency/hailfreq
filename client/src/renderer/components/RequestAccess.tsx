import { useState, useLayoutEffect, useRef, useId } from "react";
import { InviteSummary } from "./InviteLinks";
import type { Received } from "../matrix/inviteLinks";
import { Button } from "./Button";
import { Input } from "./Input";
import { requestName } from "./requestName";
import {
  registration,
  validReceipt,
  type Policy,
  type RequestStatus,
} from "../matrix/registration";
import "./loungeGuide.css";
import "./registration.css";

// Owned above the server router. A notification must not unmount the only
// copy of the receipt. The explicit Back button handles the saved-code guard.
export function ApplicationDialog(props: Parameters<typeof RequestAccess>[0]) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Account request"
      className="reg-modal"
      onCancel={(event) => event.preventDefault()}
    >
      <RequestAccess {...props} />
    </dialog>
  );
}

export function RequestAccess({
  url,
  policy,
  invitation,
  back,
}: {
  url: string;
  policy: Policy;
  invitation?: Received;
  back: (username?: string) => void;
}) {
  const [deliveryWarning, setDeliveryWarning] = useState(false);
  const [resume, setResume] = useState(false);
  const [username, setUsername] = useState("");
  const [display, setDisplay] = useState("");
  const [note, setNote] = useState("");
  const [draftCode, setDraftCode] = useState("");
  const [reveal, setReveal] = useState(false);
  const [result, setResult] = useState<RequestStatus & { receipt: string }>();
  const receipt = result?.receipt ?? draftCode;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const usernameHint = useId();
  const draft = requestName(username, display);
  const nameError = username && draft.error;
  const canApply = !draft.error && (!policy.requireNote || !!note.trim());
  const server = { url };
  const state = result?.state;
  const active =
    state === "pending" || state === "approved" || state === "creating";
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check your connection.");
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!canApply) return;
    const data = await registration(server, {
      action: "apply",
      ...(invitation ? { invite: invitation.code } : {}),
      username: draft.username,
      display: draft.display,
      note: note.trim(),
    });
    if (
      data.username !== draft.username ||
      (!invitation && data.state !== "pending")
    )
      throw Error("Unexpected account name. Contact a server administrator.");
    setResult({
      receipt: data.receipt,
      id: data.id,
      username: data.username,
      state: data.state,
      expires: data.expires,
    });
    setNote("");
    setDisplay("");
  }
  async function check() {
    const status = await registration(server, { action: "status", receipt });
    if (
      result &&
      (status.id !== result.id || status.username !== result.username)
    )
      throw Error("This request changed. Check the original server and code.");
    if (!result) setSaved(true);
    setResult({ ...status, receipt });
    setDraftCode("");
    setReveal(false);
  }
  async function finish() {
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    if (
      password.trim().length < 12 ||
      new TextEncoder().encode(password.normalize("NFKC")).length > 72
    ) {
      setError("Use at least 12 characters and at most 72 bytes.");
      return;
    }
    if (!result || state !== "approved") return;
    try {
      const created = await registration(server, {
        action: "finish",
        receipt: result.receipt,
        password,
      });
      if (created.username !== result.username)
        throw Error("Account name changed. Check status before continuing.");
      setDeliveryWarning(created.delivery === "incomplete");
      setResult({ ...result, state: "created", receipt: "" });
    } finally {
      setPassword("");
      setConfirm("");
    }
  }
  return (
    <div className="reg-page">
      <section className="reg-card lg-stack">
        <header>
          <div className="lg-kicker">SERVER ACCESS</div>
          <h2>
            {result
              ? {
                  pending: "Awaiting approval",
                  approved: "Request approved",
                  denied: "Request denied",
                  expired: "Request expired",
                  created: "Account ready",
                  creating: "Creating account",
                  interrupted: "Check your account",
                }[result.state]
              : resume
                ? "Check a request"
                : "Request an account"}
          </h2>
          <p>
            <bdi>
              {result?.username ? `${result.username} · ` : ""}
              {new URL(url).host}
            </bdi>
          </p>
        </header>
        {invitation && !result && <InviteSummary link={invitation.link} />}
        {!result && (
          <form
            className="lg-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void perform(resume ? check : submit);
            }}
          >
            {resume ? (
              <>
                <p>
                  Only use your private code on the server where you requested
                  access.
                </p>
                <Input
                  label="Private request code"
                  type="password"
                  autoComplete="off"
                  required
                  maxLength={43}
                  disabled={busy}
                  value={draftCode}
                  onChange={(e) => setDraftCode(e.target.value.trim())}
                />
              </>
            ) : (
              <>
                <p>
                  {invitation && !invitation.link.review
                    ? "Choose a username, then set your password. Submitting uses this invitation."
                    : "Choose a username now. You’ll set your password after a server administrator approves you."}
                </p>
                <Input
                  label="Username"
                  aria-label="Username"
                  autoComplete="off"
                  required
                  aria-invalid={!!nameError}
                  aria-describedby={usernameHint}
                  disabled={busy}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
                <div id={usernameHint} aria-live="polite">
                  {nameError ? (
                    <p className="text-rose-400">{nameError}</p>
                  ) : (
                    <small>
                      2–32 characters. Start with a letter. Use A–Z, a–z, 0–9,
                      dots, underscores or hyphens. Your login ID is lowercase.
                    </small>
                  )}
                </div>
                <Input
                  label="Display name (optional)"
                  autoComplete="off"
                  value={display}
                  maxLength={64}
                  disabled={busy}
                  onChange={(e) => setDisplay(e.target.value)}
                />
                <div role="status" aria-atomic="true">
                  {!draft.error && (
                    <div className="reg-box">
                      <p>Login ID: <bdi>{draft.username}</bdi></p>
                      <p>Display name: <bdi>{draft.display}</bdi></p>
                    </div>
                  )}
                </div>
                <Input
                  label={
                    "Message to administrators" +
                    (policy.requireNote ? "" : " (optional)")
                  }
                  required={policy.requireNote}
                  autoComplete="off"
                  maxLength={300}
                  disabled={busy}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Who invited you? No passwords or private details."
                />
                <small>
                  Requests expire after {policy.days}{" "}
                  {policy.days === 1 ? "day" : "days"}, even if approved.{" "}
                  {invitation &&
                    "An earlier invitation expiry takes precedence."}
                </small>
              </>
            )}
            <Button
              disabled={busy || (resume ? !validReceipt(receipt) : !canApply)}
              type="submit"
            >
              {busy ? "Working…" : resume ? "Check status" : "Submit request"}
            </Button>
            {!invitation && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setResume(!resume);
                  setError("");
                  setDraftCode("");
                }}
              >
                {resume ? "New request" : "I have a request code"}
              </Button>
            )}
          </form>
        )}
        {active && (
          <>
            {state === "pending" && (
              <p>
                Your request is with the server administrators. Check back here
                for their decision. If asked, share only this reference:
                <strong className="block">
                  Reference: {result!.id.slice(0, 10)}
                </strong>
              </p>
            )}
            <div className="reg-box">
              <strong>Save your private request code</strong>
              <p>
                Anyone with this code can claim the account after approval. Keep
                it in your password manager. It isn’t saved on this device.
              </p>
              <div className="reg-line">
                <input
                  aria-label="Your private request code"
                  type={reveal ? "text" : "password"}
                  value={receipt}
                  autoComplete="off"
                  onFocus={(e) => e.target.select()}
                  readOnly
                />
                <Button variant="ghost" onClick={() => setReveal(!reveal)}>
                  {reveal ? "Hide" : "Show"}
                </Button>
              </div>
              {reveal && (
                <code className="break-all select-all">{receipt}</code>
              )}
              <small>
                Expires {new Date(result!.expires).toLocaleString()}
              </small>
            </div>
            {state === "approved" && (
              <form
                className="lg-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void perform(finish);
                }}
              >
                <Input
                  label="New password"
                  aria-label="New password"
                  hint="At least 12 characters."
                  type="password"
                  autoComplete="new-password"
                  required
                  disabled={busy}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Input
                  label="Confirm password"
                  type="password"
                  autoComplete="new-password"
                  required
                  disabled={busy}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
                <Button disabled={busy || !password || !confirm} type="submit">
                  Create account
                </Button>
              </form>
            )}
            <Button
              disabled={busy}
              variant={state === "approved" ? "ghost" : "primary"}
              onClick={() => void perform(check)}
            >
              Check status
            </Button>
            {!saved && (
              <label>
                <input
                  type="checkbox"
                  checked={saved}
                  onChange={(e) => setSaved(e.target.checked)}
                />{" "}
                I saved the code and can return later.
              </label>
            )}
          </>
        )}
        {state === "denied" && (
          <p>
            The administrator declined this request. No account was created.
          </p>
        )}
        {state === "expired" && (
          <p>
            This code is no longer valid. Submit a new request to try again.
          </p>
        )}
        {state === "interrupted" && (
          <p>
            Setup was interrupted. Try signing in before asking the
            administrator for help.
          </p>
        )}
        {state === "created" && (
          <p>
            Sign in with your new password. Community membership is separate.
            If you’re not a member yet, ask the community owner for an invitation.
            Members can use Browse channels in the Lounge to join rooms they can
            access. Accept any direct room invitations separately.
          </p>
        )}
        {deliveryWarning && (
          <p role="alert">
            Your account is ready, but some room invitations could not be sent.
            Ask the inviter for help.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <Button
          disabled={busy || (active && !saved)}
          variant={state === "created" ? "primary" : "ghost"}
          onClick={() =>
            back(state === "created" ? result?.username : undefined)
          }
        >
          {state === "created" ? "Continue to sign in" : "Back to sign in"}
        </Button>
      </section>
    </div>
  );
}
