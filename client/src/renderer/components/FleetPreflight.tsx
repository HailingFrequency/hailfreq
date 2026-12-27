import { useId, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import {
  matchesCircuit,
  roomProposal,
  type RoomProposal,
  type SeatInput,
  type fleetPreflight,
} from "../matrix/stationSetup";

const action =
  "rounded-md border border-cyan-800 bg-cyan-950 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-900 disabled:opacity-50";

function Route({
  plan,
  client,
  selected,
  create,
}: {
  plan: RoomProposal;
  client: MatrixClient;
  selected: string;
  create: (plan: RoomProposal) => void;
}) {
  const [review, setReview] = useState(false);
  const { kind, members } = plan;
  const label = kind === "orders" ? "Orders" : "Crew";
  const room = selected ? client.getRoom(selected) : null;
  const ready = room && matchesCircuit(room, members);
  const pending =
    room?.getMyMembership() === "join"
      ? members.filter((id) => room.getMember(id)?.membership === "invite")
      : [];
  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-slate-700 bg-slate-950/60 p-3">
      <p className="font-semibold text-slate-100">
        {label} · {kind === "orders" ? "Commander and listeners" : "Your ship"}
      </p>
      <p className="break-all text-xs text-slate-300">
        {members.map((id) => (
          <bdi className="mr-2 inline-block max-w-full" key={id}>
            {id}
          </bdi>
        ))}
      </p>
      {selected ? (
        <>
          <p className="select-text break-all font-mono text-xs text-slate-400">
            {selected}
          </p>
          {ready ? (
            <p className="text-emerald-300">{label} room matched</p>
          ) : pending.length ? (
            <p className="break-all text-amber-200">
              Waiting for {pending.join(", ")}
            </p>
          ) : (
            <p className="text-amber-200">
              Waiting for an exact room match. Check membership and privacy
              settings.
            </p>
          )}
        </>
      ) : review ? (
        <section
          aria-label={`Review ${kind} invitation`}
          className="space-y-2 border-t border-slate-700 pt-2 text-xs"
        >
          <p>
            Create a new private room named{" "}
            <bdi className="font-semibold">Radio · {plan.name}</bdi>?
          </p>
          <p className="break-all text-amber-100">
            {members.length > 1
              ? `Invite now: ${members.slice(1).join(", ")}`
              : "Only you. No invitations."}
          </p>
          <p>
            Creating a room sends any invitations immediately. Editing the draft
            later won’t withdraw them or delete the room.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className={action}
              onClick={() => {
                setReview(false);
                create(plan);
              }}
            >
              Create {kind} room
            </button>
            <button
              className="px-2 py-2 text-slate-200"
              onClick={() => setReview(false)}
            >
              Cancel invitation
            </button>
          </div>
        </section>
      ) : (
        <button className={action} onClick={() => setReview(true)}>
          Review {kind} room
        </button>
      )}
    </div>
  );
}

export function FleetPreflight({
  client,
  commander,
  organization,
  assigned,
  report,
  crewId,
  ordersId,
  activate,
  receipt,
  reviewAgain,
  create,
}: {
  client: MatrixClient;
  commander: string;
  organization: string;
  assigned: SeatInput[];
  report: ReturnType<typeof fleetPreflight>;
  crewId: string;
  ordersId: string;
  activate: () => void;
  receipt?: string;
  reviewAgain: () => void;
  create: (plan: RoomProposal) => void;
}) {
  const reason = useId();
  const missing = report.remote.filter((ship) =>
    assigned.some((seat) => seat.shipId === ship && !seat.circuitId),
  );
  return (
    <section
      aria-label="Fleet preflight"
      tabIndex={-1}
      className="my-4 space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold text-slate-100">
          Fleet preflight
        </h3>
        <span className="text-xs text-slate-400">
          {report.assigned} on roster
        </span>
      </div>
      {!receipt && (
        <p className="text-sm text-slate-300">
          Review each room, then create it or choose an existing match above.
          Once everyone accepts, select <strong>Activate roster</strong>.
        </p>
      )}
      {organization && (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,235px),1fr))]">
          {(["crew", "orders"] as const).map((kind) => {
            const plan = roomProposal(assigned, commander, kind);
            if (!plan) return null;
            const selected = kind === "crew" ? crewId : ordersId;
            return (
              <Route
                key={JSON.stringify([organization, plan, selected])}
                plan={plan}
                selected={selected}
                create={create}
                client={client}
              />
            );
          })}
        </div>
      )}
      {report.remote.length > 0 && (
        <div className="break-words border-l-2 border-slate-600 pl-3 text-xs">
          {missing.length ? (
            <p className="text-amber-200">
              Paste the room ID from each ship lead on its card above:{" "}
              {missing.join(", ")}.
            </p>
          ) : (
            <p>Room ID supplied · {report.remote.join(", ")}</p>
          )}
          <p>
            Verified by the server at assignment check, not by this preview.
          </p>
        </div>
      )}
      {receipt && !report.blocked ? (
        <div className="space-y-2 rounded-lg border border-emerald-800 bg-emerald-950 p-4">
          <p className="font-semibold text-emerald-200" role="status">
            {receipt}
          </p>
          <button
            type="button"
            onClick={reviewAgain}
            className="text-xs text-slate-200 underline"
          >
            Review activation again
          </button>
        </div>
      ) : (
        <div className="space-y-3 border-t border-slate-700 pt-4">
          {receipt && (
            <p role="status">{receipt} Check the latest changes below.</p>
          )}
          <div id={reason} aria-live="polite" className="break-words">
            {report.blocked ? (
              <>
                <strong className="text-amber-200">
                  Before you can activate
                </strong>
                <p className="mt-1 text-slate-200">{report.blocked}</p>
              </>
            ) : (
              <>
                <strong className="text-emerald-300">
                  Local checks passed
                </strong>
                <p>
                  Ready to activate. This replaces the roster and requires fresh
                  radio keys.
                </p>
              </>
            )}
          </div>
          <button
            type="button"
            className="w-full rounded-lg bg-cyan-300 px-4 py-3 text-base font-bold text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-200"
            aria-describedby={reason}
            disabled={!!report.blocked}
            onClick={activate}
          >
            Activate roster
          </button>
        </div>
      )}
    </section>
  );
}
