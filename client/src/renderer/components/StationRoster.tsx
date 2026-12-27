import type { RosterEntry } from "../matrix/operationTypes";
import type { OperationSession } from "../voice/OperationSession";

export function StationRoster({
  session,
  roster,
}: {
  session: OperationSession;
  roster: RosterEntry[];
}) {
  const titles = new Map(
    roster
      .filter((e) => typeof e?.role === "string")
      .map((e) => [e.userId, e.role.slice(0, 80)]),
  );
  return (
    <section
      aria-label="Live radio roster"
      className="space-y-2 rounded-xl border border-slate-700 bg-slate-900 p-4"
    >
      <div className="flex flex-wrap justify-between gap-2">
        <strong>On the radio</strong>
        <span className="text-xs text-slate-400">Your circuits only</span>
      </div>
      {session.plan.routes.map((route) => {
        const ids =
          route.kind === "orders" && route.publish
            ? route.audience
            : route.receiveFrom;
        const off =
          route.kind === "orders" && !route.publish && !session.monitoring;
        return (
          <div key={route.net} className="space-y-1">
            <h4 className="text-xs uppercase tracking-wider text-slate-400">
              {route.kind}
            </h4>
            {!ids.length && (
              <p className="text-xs text-slate-400">No other seats</p>
            )}
            {ids.map((id) => {
              const state = off
                ? "Not monitoring"
                : session.peerState(route.net, id);
              const color =
                state === "Speaking"
                  ? "text-brand-400"
                  : state === "Receiving"
                    ? "text-cyan-200"
                    : state === "Connected"
                      ? "text-emerald-300"
                      : "text-slate-400";
              return (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  key={id}
                  aria-label={`${route.kind} status for ${id}`}
                >
                  <span className="min-w-0 break-all">
                    <bdi>{id}</bdi>
                    {titles.get(id) && (
                      <span className="ml-2 text-slate-400">
                        <bdi>{titles.get(id)}</bdi>
                      </span>
                    )}
                  </span>
                  <span className={color}>{state}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
