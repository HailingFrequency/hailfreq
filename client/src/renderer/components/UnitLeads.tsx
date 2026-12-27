import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { matchesCircuit, type SeatInput } from "../matrix/stationSetup";
import type { Person } from "../matrix/invitePeople";
import { crewRoles } from "../matrix/rollCall";
import {
  leadSetupEnabled,
  myDuties,
  planDuty,
  dispatchDuty,
  DutyConflict,
  cancelDuty,
  openUnit,
  unitRoom,
  reportUnit,
  unitReport,
  proposal,
  adoptUnit,
  type SentDuty,
  type DutyKind,
  type Duty,
  type UnitReport,
} from "../matrix/unitLeads";

const box =
  "space-y-3 rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-slate-200";
const main =
  "rounded-lg bg-cyan-300 px-4 py-2 font-semibold text-slate-950 disabled:bg-slate-700 disabled:text-slate-300";
const back = "rounded-lg border border-slate-600 px-3 py-2 text-slate-200";
const field =
  "min-w-0 max-w-full rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm text-white";
const note = "text-xs text-slate-400";
type Props = {
  client: MatrixClient;
  id: string;
  org: string;
  seats: SeatInput[];
  players: Person[];
  apply?: (seats: SeatInput[]) => void;
};
function name(players: Person[], id: string) {
  return `${players.find((p) => p.userId === id)?.displayName ?? "Player"} · ${id}`;
}
function useAction() {
  const [busy, setBusy] = useState(false),
    [message, show] = useState("");
  async function act(job: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true);
    show("");
    try {
      await job();
      show(success);
      return true;
    } catch (error) {
      show(
        error instanceof DutyConflict
          ? "This unit or a crew member already has a request. Wait for sync and withdraw the earlier request before reassigning."
          : "Could not confirm. Check the current request, memberships and rooms before retrying.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  const status = (busy || message) && (
    <p aria-live="polite" className="text-sm text-amber-200">
      {busy ? "Sending…" : message}
    </p>
  );
  return { busy, act, status };
}
function Assignment({
  client,
  id,
  players,
  duty,
}: {
  client: MatrixClient;
  id: string;
  players: Person[];
  duty: SentDuty;
}) {
  const { busy, act, status } = useAction();
  const [review, setReview] = useState(false),
    [created, setCreated] = useState(false);
  const room = unitRoom(client, id, duty),
    ready = room && matchesCircuit(room, duty.members);
  const report = unitReport(client, id, duty);
  const [roles, setRoles] = useState(() => duty.members.map(() => ""));
  return (
    <fieldset
      className={box}
      disabled={busy}
      role="region"
      aria-label={`Lead duty for ${duty.ship}`}
    >
      <p className="text-xs font-semibold uppercase tracking-widest text-cyan-200">
        Your assignment · <span>{duty.kind}</span>
      </p>
      <h3 className="text-xl font-bold">
        <bdi>{duty.ship}</bdi>
      </h3>
      <p className={note}>
        Set up this private crew only. Pick roles to propose, or leave the
        commander’s choices unchanged.
      </p>
      {duty.members.map((member, i) => (
        <label
          key={member}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <bdi className="break-all">
            {name(players, member)}
            {member === duty.lead ? " · You" : ""}
          </bdi>
          <select
            className={field}
            disabled={!!report}
            aria-label={`Proposed role for ${member}`}
            value={report?.roles[i] ?? roles[i]}
            onChange={(e) =>
              setRoles(
                roles.map((role, j) => (i === j ? e.target.value : role)),
              )
            }
          >
            <option value="">Keep current role</option>
            {crewRoles.map((role) => (
              <option key={role}>{role}</option>
            ))}
          </select>
        </label>
      ))}
      {report ? (
        <p className="text-emerald-200">
          Crew plan sent for commander review. No live assignments changed.
        </p>
      ) : room ? (
        <>
          <p className="break-all text-xs text-slate-400">
            <bdi>{room.name}</bdi> · <bdi>{room.roomId}</bdi>
          </p>
          <p className={ready ? "text-emerald-200" : "text-amber-200"}>
            {ready
              ? "Exact crew matched"
              : room.getInvitedMemberCount()
                ? "Waiting for crew acceptance"
                : "Check membership and room privacy before sending."}
          </p>
          <p className={note}>
            Sending shares the room ID and proposed roles with the operation as
            unencrypted state. It does not share the room key.
          </p>
          <button
            type="button"
            className={main}
            disabled={!ready}
            onClick={() =>
              void act(
                () => reportUnit(client, id, duty, room.roomId, roles),
                "Sent. Waiting for sync…",
              )
            }
          >
            Send crew plan
          </button>
        </>
      ) : created ? (
        <p>Waiting for room sync…</p>
      ) : review ? (
        <>
          <p className="text-amber-200">
            Create a private encrypted room for the people above? Everyone
            except you will be invited now. Withdrawing the request won’t delete
            the room or cancel invitations.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className={main}
              type="button"
              onClick={async () => {
                if (await act(() => openUnit(client, id, duty), ""))
                  setCreated(true);
              }}
            >
              Create room and invite
            </button>
            <button
              type="button"
              className={back}
              onClick={() => setReview(false)}
            >
              Back
            </button>
          </div>
        </>
      ) : (
        <button type="button" className={main} onClick={() => setReview(true)}>
          Review crew invites
        </button>
      )}
      {!report && status}
    </fieldset>
  );
}
function Delegate({
  client,
  id,
  org,
  seats,
  players,
  ship,
}: { ship: string } & Props) {
  const [lead, choose] = useState("");
  const [kind, change] = useState<DutyKind>("Captain");
  const [review, check] = useState<Duty>();
  const { busy, act, status } = useAction();
  const plan = planDuty(client, id, org, seats, ship, lead, kind);
  const people = seats.filter((s) => s.shipId === ship);
  return (
    <fieldset disabled={busy} className={box}>
      <h4 className="font-semibold">
        <bdi>{ship}</bdi> · {people.length} aboard
      </h4>
      {review ? (
        <>
          <p className="break-words">
            {review.kind}: <bdi>{name(players, review.lead)}</bdi>
          </p>
          <p className="text-xs text-amber-200">
            Share this exact crew with the operation? This authorizes a setup
            request, not fleet admin or orders access.
          </p>
          {review.members.map((m) => (
            <p className="break-all text-xs" key={m}>
              <bdi>{name(players, m)}</bdi>
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={main}
              disabled={JSON.stringify(plan) !== JSON.stringify(review)}
              onClick={() =>
                void act(
                  () => dispatchDuty(client, id, seats, review),
                  "Waiting for sync…",
                )
              }
            >
              Send to lead
            </button>
            <button
              className={back}
              type="button"
              onClick={() => check(undefined)}
            >
              Back
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <select
              className={field}
              aria-label={`Duty for ${ship}`}
              value={kind}
              onChange={(e) => change(e.target.value as DutyKind)}
            >
              <option>Captain</option>
              <option>Squad lead</option>
            </select>
            <select
              aria-label={`Choose lead for ${ship}`}
              className={field + " flex-1 basis-48"}
              value={lead}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Choose a lead…</option>
              {people.map((s) => (
                <option key={s.userId} value={s.userId}>
                  {name(players, s.userId)}
                </option>
              ))}
            </select>
          </div>
          {lead && !plan && (
            <p className="text-amber-200">
              Check both memberships, commander access and the 32-person unit
              limit.
            </p>
          )}
          <button
            type="button"
            className={main}
            disabled={!plan}
            onClick={() => check(plan)}
          >
            Review delegation
          </button>
        </>
      )}
      {status}
    </fieldset>
  );
}
function Outgoing({
  client,
  id,
  org,
  seats,
  players,
  duty,
  apply,
}: Props & { duty: SentDuty }) {
  const { busy, act, status } = useAction();
  const [review, setReview] = useState<UnitReport>();
  const report = unitReport(client, id, duty),
    available = proposal(client, id, org, seats, duty);
  const same =
    org === duty.org &&
    JSON.stringify(
      seats
        .filter((s) => s.shipId === duty.ship)
        .map((s) => s.userId)
        .sort(),
    ) === JSON.stringify(duty.members);
  const applied =
    same &&
    report &&
    seats
      .filter((s) => s.shipId === duty.ship)
      .every((s) => s.circuitId === report.roomId);
  return (
    <fieldset className={box} disabled={busy}>
      <h4 className="font-semibold">
        <bdi>{duty.ship}</bdi> · {duty.kind}:{" "}
        <bdi>{name(players, duty.lead)}</bdi>
      </h4>
      {!same ? (
        <p className="text-amber-200">
          Draft changed. Withdraw the request before sending a replacement.
        </p>
      ) : applied ? (
        <p className="text-emerald-200">
          Room linked in draft · ready for preflight
        </p>
      ) : !report ? (
        <p>Waiting for the lead’s crew plan.</p>
      ) : !available ? (
        <p>
          Check existing room IDs and the crew list. No rooms were overwritten.
        </p>
      ) : !review ? (
        <button
          type="button"
          className={main}
          onClick={() => setReview(available)}
        >
          Review crew plan
        </button>
      ) : (
        <>
          <p className={note}>
            Reported by the lead. Server verification happens at assignment
            check. Applying updates only this draft, not orders or the live
            roster.
          </p>
          <p className="select-text break-all text-xs">
            <bdi>{review.roomId}</bdi>
          </p>
          {duty.members.map((member, i) => (
            <p key={member} className="break-words">
              <bdi>{name(players, member)}</bdi> →{" "}
              <strong>{review.roles[i] || "Keep current role"}</strong>
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={main}
              disabled={JSON.stringify(review) !== JSON.stringify(available)}
              onClick={() =>
                void act(async () => {
                  const next = adoptUnit(client, id, org, seats, duty, review);
                  apply?.(next);
                  setReview(undefined);
                }, "")
              }
            >
              Apply crew plan
            </button>
            <button
              className={back}
              type="button"
              onClick={() => setReview(undefined)}
            >
              Back
            </button>
          </div>
        </>
      )}
      <p className={note}>
        Withdrawal stops further setup. It won’t undo draft edits, rooms or
        invitations.
      </p>
      <button
        type="button"
        className={back}
        onClick={() =>
          void act(() => cancelDuty(client, id, duty), "Waiting for sync…")
        }
      >
        Withdraw request
      </button>
      {status}
    </fieldset>
  );
}
export function UnitLeads(props: Props) {
  const { client, id, seats, apply, org, players } = props;
  if (!leadSetupEnabled(client, id))
    return (
      <p className={note}>
        Lead setup unavailable. Check operation permissions or use manual setup.
      </p>
    );
  const duties = myDuties(client, id);
  if (!apply)
    return (
      <>
        {duties.map((duty) => (
          <Assignment
            key={duty.id}
            client={client}
            id={id}
            players={players}
            duty={duty}
          />
        ))}
      </>
    );
  const own = seats.find((s) => s.userId === client.getUserId())?.shipId;
  const ships = [
    ...new Set(
      seats
        .map((s) => s.shipId)
        .filter(
          (ship) =>
            ship && ship !== own && !duties.some((d) => d.ship === ship),
        ),
    ),
  ];
  return (
    <section
      aria-label="Ship and squad leads"
      className="my-4 space-y-3 break-words rounded-xl border border-cyan-900 bg-slate-900 p-4"
    >
      <h3 className="text-lg font-semibold text-white">Ship and squad leads</h3>
      <p className={note}>
        Give each separate ship or squad one lead to invite its assigned crew
        and propose roles. Only you activate the roster. Requests, room IDs and
        replies are visible to the operation as unencrypted state. Editing your
        draft won’t withdraw a sent request.
      </p>
      {duties.map((duty) => (
        <Outgoing key={duty.id} {...props} duty={duty} />
      ))}
      {!org || !own ? (
        <p>Choose an organization and seat yourself first.</p>
      ) : ships.length ? (
        ships.map((ship) => (
          <Delegate
            key={JSON.stringify([
              org,
              ship,
              seats.filter((s) => s.shipId === ship).map((s) => s.userId),
            ])}
            {...props}
            ship={ship}
          />
        ))
      ) : !duties.length ? (
        <p>Staff another ship or squad to delegate setup.</p>
      ) : null}
    </section>
  );
}
