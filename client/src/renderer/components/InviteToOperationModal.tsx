import { useEffect, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { Button } from "./Button";
import { Player, useInvitePeople } from "./InvitePeople";
import { managedOrganizations } from "../matrix/fleetOrganizations";
import {
  crewReview,
  crewStatus,
  crewTarget,
  sendCrewInvites,
  stillCurrent,
  type CrewReview,
} from "../matrix/crewInvitations";

const field =
  "mt-1 block w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100";
const actions =
  "flex flex-wrap justify-end gap-2 border-t border-slate-800 pt-4";
export function InviteToOperationModal({
  client,
  operationId,
  initialOrganization,
  onClose,
}: {
  client: MatrixClient;
  operationId: string;
  initialOrganization?: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const groups = managedOrganizations(client);
  const target = crewTarget(client, operationId);
  const [source, setSource] = useState(
    () => initialOrganization ?? (groups.length === 1 ? groups[0].roomId : ""),
  );
  const group = groups.find((g) => g.roomId === source);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [plan, setPlan] = useState<CrewReview>();
  const [receipt, setReceipt] =
    useState<Awaited<ReturnType<typeof sendCrewInvites>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const {
    people,
    searching,
    error: searchFailed,
  } = useInvitePeople(client, plan ? "" : query, source, group);
  const [names, setNames] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const needle = query.trim();
  function remember(id: string, name: string) {
    setNames((old) => new Map(old).set(id, name));
  }
  const preview = crewReview(client, operationId, source, selected);
  const stale = plan && !stillCurrent(client, plan);
  async function send() {
    if (!plan || busy || stale) return;
    setBusy(true);
    try {
      setReceipt(await sendCrewInvites(client, plan));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      aria-label="Invite crew"
      ref={dialog}
      className="max-h-[90vh] w-[94vw] max-w-xl space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-950 p-5 text-sm text-slate-100 shadow-xl backdrop:bg-black/70"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header>
        <p className="text-xs font-medium uppercase tracking-widest text-cyan-300">
          {receipt
            ? "Invitation results"
            : plan
              ? "Review invitations"
              : "Invite crew"}
        </p>
        <h2 className="mt-1 break-all text-xl font-bold">
          {!receipt && "Invite to "}
          <bdi>{plan?.name ?? target?.name ?? "Operation unavailable"}</bdi>
        </h2>
        <p className="select-text break-all font-mono text-xs text-slate-400">
          {operationId}
        </p>
      </header>
      {receipt || error ? (
        <>
          {receipt && (
            <div role="status" className="space-y-2">
              <p className="font-semibold text-cyan-300">
                {receipt.sent.length}{" "}
                {receipt.sent.length === 1 ? "invitation" : "invitations"} sent.
              </p>
              {receipt.sent.map((id) => (
                <p key={id} className="break-all">
                  <Player
                    person={{ userId: id, displayName: names.get(id) ?? id }}
                  />
                </p>
              ))}
              {receipt.failed.length > 0 && (
                <p className="break-all text-amber-200">
                  Not confirmed: {receipt.failed.join(", ")}. Check membership
                  before retrying.
                </p>
              )}
              <p className="text-slate-300">
                Ask crew to accept in Operations. Joined players appear on Roll
                call. Use Fleet setup to assign seats.
              </p>
            </div>
          )}
          {error && (
            <p role="alert">
              Some invitations may have been sent. Check membership before
              retrying.
            </p>
          )}
          <div className={actions}>
            <Button onClick={onClose}>Done</Button>
          </div>
        </>
      ) : plan ? (
        <>
          <p>
            Send invitations to this operation only? This won’t assign new seats
            or add anyone to an organization.
          </p>
          <p className="text-amber-200">
            Returning players may regain radio access. Check their old seats and
            private rooms before sending.
          </p>
          <p className="break-all text-slate-300">
            From:{" "}
            {plan.organization
              ? `${plan.sourceName} · ${plan.organization}`
              : "People you know + server search"}
          </p>
          <ul className="max-h-60 overflow-y-auto rounded-lg bg-slate-900 p-3">
            {plan.recipients.map((id) => (
              <li key={id} className="break-all py-1">
                <Player
                  person={{ userId: id, displayName: names.get(id) ?? id }}
                />
              </li>
            ))}
          </ul>
          {stale && !busy && (
            <p role="alert" className="text-amber-200">
              The operation or membership changed. Go back and check the list.
            </p>
          )}
          <div className={actions}>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setPlan(undefined)}
            >
              Back to selection
            </Button>
            <Button disabled={busy || stale} onClick={send}>
              {busy
                ? "Sending…"
                : `Send ${plan.recipients.length} ${plan.recipients.length === 1 ? "invitation" : "invitations"}`}
            </Button>
          </div>
        </>
      ) : !target ? (
        <>
          <p role="alert">
            You need commander access and permission to invite people to a
            planning or active operation.
          </p>
          <Button onClick={onClose}>Close</Button>
        </>
      ) : (
        <>
          <label className="block">
            Choose members from
            <select
              className={field}
              aria-label="Choose members from"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setSelected([]);
                setNames(new Map());
                setQuery("");
              }}
            >
              {source && !group && (
                <option value={source}>Group unavailable</option>
              )}
              {groups.map((g) => (
                <option value={g.roomId} key={g.roomId}>
                  {g.name} · {g.roomId}
                </option>
              ))}
              <option value="">People you know + server search</option>
            </select>
          </label>
          <p className="break-all text-xs text-slate-300">
            {source
              ? group
                ? "Only members who joined this group are shown."
                : "You no longer manage this group."
              : "Showing people from your rooms. Type a name to search the server too."}
          </p>
          <input
            aria-label="Find crew"
            type="search"
            className={field}
            placeholder="Filter by name…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {searchFailed && people.length > 0 && (
            <p role="status" className="text-xs text-amber-200">
              Server search failed. Showing known players only.
            </p>
          )}
          <div className="max-h-60 divide-y divide-slate-800 overflow-auto rounded-lg bg-slate-900">
            {!people.length && (
              <p className="p-4 text-slate-300">
                {source
                  ? needle
                    ? "No matching members."
                    : "No other joined members. Check pending invitations in Fleet organizations."
                  : !needle
                    ? "No contacts yet. Search by name."
                    : searching
                      ? "Searching…"
                      : searchFailed
                        ? "Search failed. Try again."
                        : "No matches. Try another name or invite them to your organization first."}
              </p>
            )}
            {people.map(({ userId, displayName }) => {
              const status = crewStatus(target.room, userId),
                chosen = selected.includes(userId);
              return (
                <div
                  key={userId}
                  className="flex items-center justify-between gap-2 p-3"
                >
                  {(!status || chosen) && (
                    <input
                      type="checkbox"
                      className="h-5 w-5 shrink-0 accent-cyan-300"
                      aria-label={`Select ${userId}`}
                      checked={chosen}
                      onChange={() => {
                        remember(userId, displayName);
                        setSelected(
                          chosen
                            ? selected.filter((id) => id !== userId)
                            : [...selected, userId],
                        );
                      }}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <Player person={{ userId, displayName }} />
                    {status && (
                      <span className="text-xs text-cyan-300">{status}</span>
                    )}
                  </div>
                  {!status && !selected.length && (
                    <button
                      type="button"
                      className="shrink-0 rounded-md bg-cyan-300 px-3 py-2 font-semibold text-slate-950 hover:bg-cyan-200"
                      aria-label={`Invite ${userId} to ${target.name}`}
                      onClick={() => {
                        const one = crewReview(client, operationId, source, [
                          userId,
                        ]);
                        if (one) {
                          remember(userId, displayName);
                          setPlan(one);
                        }
                      }}
                    >
                      Invite
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-300">
            {selected.length
              ? `${selected.length} selected. ${preview ? "Switching lists clears the selection." : "Membership changed. Clear the selection and choose again."}`
              : "Invite one player or check several names. You’ll review before sending."}
          </p>
          <div className={actions}>
            {selected.length > 0 && (
              <Button variant="ghost" onClick={() => setSelected([])}>
                Clear
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!preview} onClick={() => setPlan(preview)}>
              Review invitations
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
