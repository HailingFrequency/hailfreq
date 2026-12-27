import { useCreationAccess } from "./useCreationAccess";
import type { RegistrationServer } from "../matrix/registration";
import { OrganizationPeople, Player } from "./InvitePeople";
import { playerName } from "../matrix/invitePeople";
import { useEffect, useRef, useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import {
  createOrganization,
  inviteMember,
  managedOrganizations,
  organizationName,
  reviewMember,
  type MemberReview,
} from "../matrix/fleetOrganizations";

const field =
  "mt-1 block w-full min-w-0 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100";
const primary =
  "rounded-md bg-cyan-300 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-300";
const secondary =
  "rounded-md border border-slate-600 px-3 py-2 font-medium text-slate-200 hover:bg-slate-800";

function Members({ room }: { room: Room }) {
  const joined = room.getJoinedMembers(),
    invites = room.getMembersWithMembership("invite");
  return (
    <section
      className="space-y-2 border-t border-slate-700 pt-4"
      aria-label="Organization members"
    >
      <p className="font-semibold">
        {joined.length} joined · {invites.length} invited
      </p>
      <ul className="max-h-48 divide-y divide-slate-800 overflow-y-auto">
        {[...joined, ...invites].map((m) => (
          <li
            key={m.userId}
            aria-label={`Member ${m.userId}`}
            className="flex items-center justify-between gap-2 py-2"
          >
            <Player
              person={{
                userId: m.userId,
                displayName: playerName(m.userId, m.name),
              }}
            />
            <span
              className={
                m.membership === "join" ? "text-emerald-300" : "text-amber-200"
              }
            >
              {m.membership === "join" ? "Joined" : "Invited"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function FleetOrganizations({
  server,
  client,
  close,
  operation,
}: {
  server?: RegistrationServer;
  client: MatrixClient;
  close: () => void;
  operation?: { name: string; open: (organization: string) => void };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const rooms = managedOrganizations(client);
  const restriction=useCreationAccess(server,true,"organizations");
  const [selected, setSelected] = useState(() =>
    rooms.length === 1 ? rooms[0].roomId : "",
  );
  const [name, setName] = useState("");
  const [review, setReview] = useState<
    MemberReview & { player: string; unlisted: boolean }
  >();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);
  const room = rooms.find((r) => r.roomId === selected);
  const preview =
    room && review && reviewMember(client, room.roomId, review.recipient);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  function select(id: string) {
    setSelected(id);
    setName("");
    setReview(undefined);
    setNote("");
    setFailed(false);
  }
  async function act(task: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    setNote("");
    setFailed(false);
    try {
      setNote(await task());
    } catch {
      setFailed(true);
      setNote(
        "Could not confirm the change. Check the organization and its members before trying again.",
      );
    } finally {
      setBusy(false);
      setReview(undefined);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-label="Fleet organizations"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="max-h-[90vh] w-[94vw] max-w-xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-950 p-0 text-sm text-slate-100 shadow-2xl backdrop:bg-black/70"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 p-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-widest text-cyan-300">
            Operations
          </p>
          <h2 className="mt-1 text-xl font-bold">Fleet organizations</h2>
        </div>
        <button
          type="button"
          className={secondary}
          aria-label="Close organizations"
          onClick={close}
          disabled={busy}
        >
          Close
        </button>
      </header>
      <fieldset disabled={busy} className="min-w-0 space-y-4 p-5">
        {!selected && (
          <div className="rounded-lg bg-slate-900 p-3 text-xs text-slate-300">
            Joining someone else’s fleet? Give them your username. Open
            Operations to accept their invitation.
            <bdi
              aria-label="Your account ID"
              className="mt-1 block select-all break-all text-cyan-300"
            >
              {client.getUserId()}
            </bdi>
          </div>
        )}
        {!selected && !restriction && <h3 className="font-semibold">Set up your own fleet</h3>}
        {(rooms.length > 0 || selected) && (
          <label className="block font-medium">
            Managed organization
            <select
              className={field}
              aria-label="Managed organization"
              value={selected}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">Create a new organization…</option>
              {selected && !room && (
                <option value={selected}>Waiting for access…</option>
              )}
              {rooms.map((r) => (
                <option key={r.roomId} value={r.roomId}>
                  {r.name} · {r.roomId}
                </option>
              ))}
            </select>
          </label>
        )}
        {!selected && restriction ? <p role="status" className="text-slate-200">{restriction}</p> : !selected ? (
          <>
            <label className="block font-medium">
              Organization name
              <input
                className={field}
                maxLength={80}
                placeholder="e.g. Night watch"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <p className="text-xs text-slate-400">
              Creates a private, invite-only Matrix Space. No one else is
              invited. Names and membership are not encrypted. Only
              organizations created here by your account are managed here.
              Existing Spaces still work in Fleet setup.
            </p>
            <button
              className={primary}
              disabled={!organizationName(name)}
              onClick={() =>
                void act(async () => {
                  const id = await createOrganization(client, name);
                  select(id);
                  return "Organization created. Choose people to invite.";
                })
              }
            >
              Create private organization
            </button>
          </>
        ) : room ? (
          <>
            <div className="rounded-lg border border-slate-700 bg-slate-900 p-3">
              <h3 className="break-words font-semibold">
                <bdi>{room.name}</bdi>
              </h3>
              <p
                aria-label="Selected organization ID"
                className="select-text break-all font-mono text-xs text-slate-300"
              >
                {room.roomId}
              </p>
            </div>
            {!review &&
              operation &&
              room
                .getJoinedMembers()
                .some((m) => m.userId !== client.getUserId()) && (
                <button
                  className={primary + " w-full break-all"}
                  onClick={() => operation.open(room.roomId)}
                >
                  Invite crew to <bdi>{operation.name}</bdi>
                </button>
              )}
            {review ? (
              <section
                className="space-y-3 rounded-lg border border-amber-800 bg-amber-950/40 p-4"
                aria-label="Confirm organization invitation"
              >
                <p className="font-semibold text-amber-200">
                  Invite <bdi className="break-all">{review.player}</bdi> to
                  your organization?
                </p>
                <p className="break-all">
                  {review.unlisted && (
                    <strong className="block text-amber-200">
                      Unverified username. Check the exact account before
                      sending.
                    </strong>
                  )}
                  <bdi>{review.recipient}</bdi> → <bdi>{review.name}</bdi> ·{" "}
                  {review.organization}
                </p>
                <p>
                  Members can see the organization roster and linked room IDs.
                  This invitation is for the group, not an event.
                </p>
                <p className="text-amber-200">
                  Returning players may regain radio access. Check their old
                  seats and private rooms before sending.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className={primary}
                    disabled={
                      !preview ||
                      preview.name !== review.name ||
                      preview.owner !== review.owner
                    }
                    onClick={() =>
                      void act(async () => {
                        await inviteMember(client, review);
                        return `Invitation sent to ${review.player}. Wait for Joined.`;
                      })
                    }
                  >
                    Send invitation
                  </button>
                  <button
                    className={secondary}
                    onClick={() => setReview(undefined)}
                  >
                    Cancel invitation
                  </button>
                </div>
                {(!preview ||
                  preview.name !== review.name ||
                  preview.owner !== review.owner) && (
                  <p role="alert">
                    Membership or organization changed. Cancel and review again.
                  </p>
                )}
              </section>
            ) : (
              <OrganizationPeople
                key={room.roomId}
                client={client}
                room={room}
                pick={(person, unlisted) => {
                  const plan = reviewMember(client, room.roomId, person.userId);
                  setFailed(!plan);
                  setNote(
                    plan ? "" : "Membership changed. Check the list again.",
                  );
                  if (plan)
                    setReview({
                      ...plan,
                      player: person.displayName,
                      unlisted,
                    });
                }}
              />
            )}
          </>
        ) : (
          <p className="break-all text-amber-200">
            Waiting for sync or missing private organization access. Check this
            ID before creating another: {selected}
          </p>
        )}
        {(note || busy) && (
          <p
            className={failed ? "text-amber-200" : "break-all text-cyan-200"}
            role={failed ? "alert" : "status"}
          >
            {busy ? "Sending…" : note}
          </p>
        )}
        {room && !review && (
          <>
            <Members room={room} />
            {!operation && (
              <p className="text-xs text-slate-300">
                To invite members to an event, close this window and create or
                select an operation you command.
              </p>
            )}
          </>
        )}
      </fieldset>
    </dialog>
  );
}