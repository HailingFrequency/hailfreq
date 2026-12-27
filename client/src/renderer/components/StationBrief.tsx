import type { Assignment, Circuit } from "../voice/operationRadio";
import type { RosterEntry } from "../matrix/operationTypes";
import { verifiedBrief, type Brief } from "../voice/stationBrief";

function Peers({ ids }: { ids: string[] }) {
  return (
    <ul className="mt-1 space-y-1 text-sm text-slate-200">
      {ids.map((id) => (
        <li key={id}>
          <bdi>{id}</bdi>
        </li>
      ))}
    </ul>
  );
}

export function StationBrief({
  brief,
  draft = false,
}: {
  brief: Brief;
  draft?: boolean;
}) {
  const { identity, ship, role, crew, orders } = brief;
  return (
    <section
      aria-label="Seat briefing"
      className="space-y-3 break-all rounded-xl border border-slate-700 bg-slate-900 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-brand-400">
            {draft ? "Draft preview" : "Your assignment"}
          </p>
          <h3 className="mt-1 text-lg font-semibold text-white">
            <bdi>{ship}</bdi>
            {role && (
              <span className="font-normal text-slate-300">
                {" "}
                · <bdi>{role}</bdi>
              </span>
            )}
          </h3>
        </div>
        <bdi className="text-sm text-slate-300">{identity}</bdi>
      </div>
      <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
        <div className="rounded-lg bg-slate-800 p-3">
          <strong className="text-sm text-white">Crew · Talk and listen</strong>
          {crew.length ? (
            <Peers ids={crew} />
          ) : (
            <p className="mt-1 text-sm text-slate-400">No other crew</p>
          )}
        </div>
        <div className="rounded-lg bg-slate-800 p-3">
          <strong className="text-sm text-white">
            {!orders
              ? "Crew only"
              : orders.publish
                ? "Orders · Broadcast to"
                : "Orders · Listen only"}
          </strong>
          {orders ? (
            <Peers ids={orders.peers} />
          ) : (
            <p className="mt-1 text-sm text-slate-400">
              No orders channel assigned
            </p>
          )}
        </div>
      </div>
      <p className="break-normal text-xs text-slate-400">
        {draft
          ? "Planning only. This preview does not grant radio access."
          : "Check these names before joining. Your microphone stays off."}
      </p>
    </section>
  );
}
export function JoinBrief({
  plan,
  roster,
  busy,
  listen,
  onListen,
  issue,
}: {
  plan: Assignment;
  roster: RosterEntry[];
  busy: boolean;
  listen: boolean;
  onListen: (value: boolean) => void;
  issue: (route: Circuit) => void;
}) {
  const brief = verifiedBrief(plan, roster);
  return (
    <div className="space-y-3">
      <StationBrief brief={brief} />
      {brief.orders && !brief.orders.publish && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <input
            type="checkbox"
            disabled={busy}
            checked={listen}
            onChange={(e) => onListen(e.currentTarget.checked)}
          />
          Listen to orders on join
          <span aria-hidden="true" className="text-xs text-slate-400">
            This time only
          </span>
        </label>
      )}
      <div className="space-y-2">
        {plan.routes.map((route) => (
          <div
            key={route.net}
            className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400"
          >
            <span className="break-all">
              <span className="capitalize">{route.kind}</span> key lead:{" "}
              <bdi>{route.authority}</bdi>
            </span>
            {route.authority === plan.identity && (
              <button
                type="button"
                disabled={busy}
                onClick={() => issue(route)}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              >
                Issue new {route.kind} key
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
