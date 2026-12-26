import { useLayoutEffect, useRef, useState } from "react";
import { filterPeople, type Person } from "../matrix/invitePeople";
import type { PickedSeat } from "../matrix/fleetDraft";
import { crewRoles, type CrewRole, type Reply } from "../matrix/rollCall";
import type { SeatInput } from "../matrix/stationSetup";

const field =
  "min-w-0 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-400 focus:border-cyan-300";
export function AssignCrew({
  ship,
  players,
  seats,
  commander,
  replies,
  preferences,
  roles,
  busy,
  cancel,
  apply,
}: {
  ship: string;
  players: Person[];
  seats: SeatInput[];
  commander: string;
  replies: ReadonlyMap<string, Reply>;
  preferences: ReadonlyMap<string, CrewRole | undefined>;
  roles: string;
  busy: boolean;
  cancel: () => void;
  apply: (picks: PickedSeat[]) => boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [wanted, filterRole] = useState("");
  const [query, search] = useState("");
  const [going, onlyGoing] = useState(false);
  const [selected, setSelected] = useState(() => new Map<string, string>());
  const [failed, setFailed] = useState(false);
  // Close while still mounted so the browser restores focus to the ship.
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const standby = new Set(seats.filter((s) => !s.shipId).map((s) => s.userId));
  const available = players.filter((p) => standby.has(p.userId));
  const visible = filterPeople(available, query, null).filter(
    (p) =>
      (!going || replies.get(p.userId) === "Going") &&
      (!wanted || preferences.get(p.userId) === wanted),
  );
  const shown = new Set(visible.map((p) => p.userId));
  const picks = Array.from(selected, ([id, role]) => ({ id, role }));
  const hidden = picks.filter((p) => !shown.has(p.id));
  const stale = picks.some((p) => !standby.has(p.id));
  const excluded = going && picks.some((p) => replies.get(p.id) !== "Going");
  function update(id: string, role?: string) {
    const next = new Map(selected);
    if (role === undefined) next.delete(id);
    else next.set(id, role);
    setSelected(next);
    setFailed(false);
  }
  return (
    <dialog
      ref={dialog}
      aria-label={`Add crew to ${ship}`}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      className="max-h-[92dvh] w-[94vw] max-w-xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-950 p-0 text-sm text-slate-100 shadow-xl backdrop:bg-black/70"
    >
      <div className="space-y-3 px-4 pb-3 pt-4">
        <p className="text-xs font-semibold uppercase tracking-widest text-cyan-300">
          Fleet draft · {available.length} on standby
        </p>
        <h3 className="break-words text-xl font-bold">
          Add crew to <bdi>{ship}</bdi>
        </h3>
        <p className="text-xs text-slate-300">
          Choose one or more players. Roles are optional and don’t grant orders
          access.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            className={`${field} flex-1 basis-48`}
            aria-label="Find standby crew"
            placeholder="Search by name…"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {(replies.size > 0 || going) && (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 accent-cyan-300"
                checked={going}
                onChange={(e) => onlyGoing(e.target.checked)}
              />{" "}
              Going only
            </label>
          )}
        </div>
        {(wanted || available.some((p) => preferences.get(p.userId))) && (
          <label className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            Preferred role
            <select
              aria-label="Preferred role filter"
              className={`${field} flex-1`}
              value={wanted}
              onChange={(e) => filterRole(e.target.value)}
            >
              <option value="">All standby crew</option>
              {crewRoles
                .filter(
                  (role) =>
                    role === wanted ||
                    available.some((p) => preferences.get(p.userId) === role),
                )
                .map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      <div className="space-y-2 px-4 pb-3">
        {!visible.length && (
          <p className="py-4 text-center text-slate-300">
            No matching crew on standby.
          </p>
        )}
        {visible.map(({ userId: id, displayName }) => {
          const picked = selected.has(id);
          const preferred = preferences.get(id);
          return (
            <div
              key={id}
              className={`rounded-xl border ${picked ? "border-cyan-600 bg-cyan-950/60" : "border-slate-700 bg-slate-900 hover:border-slate-500"}`}
            >
              <label className="flex cursor-pointer items-center gap-3 p-3">
                <input
                  className="h-4 w-4 shrink-0 accent-cyan-300"
                  type="checkbox"
                  aria-label={`Pick ${id}`}
                  checked={picked}
                  onChange={(e) =>
                    update(id, e.target.checked ? "" : undefined)
                  }
                />
                <span className="min-w-0 break-words">
                  <bdi className="font-semibold">{displayName}</bdi>
                  {id === commander && " · You"}
                  <bdi className="block break-all text-xs text-slate-400">
                    {id}
                  </bdi>
                  {preferred && (
                    <span className="block text-xs text-cyan-200">
                      Wants {preferred}
                    </span>
                  )}
                </span>
                {replies.has(id) && (
                  <span
                    className={`ml-auto shrink-0 text-xs ${replies.get(id) === "Going" ? "text-emerald-300" : "text-slate-300"}`}
                  >
                    {replies.get(id)}
                  </span>
                )}
              </label>
              {picked && (
                <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                  {preferred && !selected.get(id) && (
                    <button
                      type="button"
                      className="rounded-lg border border-cyan-500 px-3 py-2 text-xs text-cyan-200"
                      onClick={() => update(id, preferred)}
                    >
                      Use {preferred}
                    </button>
                  )}
                  <input
                    aria-label={`Draft role for ${id}`}
                    className={`${field} flex-1 basis-36`}
                    list={roles}
                    maxLength={80}
                    placeholder="Role · optional"
                    value={selected.get(id)}
                    onChange={(e) => update(id, e.target.value)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="sticky bottom-0 space-y-2 border-t border-slate-700 bg-slate-900 p-4">
        {hidden.length > 0 && (
          <div className="max-h-[16dvh] overflow-auto text-xs text-slate-300">
            Selected outside this filter:{" "}
            {hidden.map(({ id }) => (
              <button
                type="button"
                key={id}
                aria-label={`Remove ${id}`}
                className="m-1 break-all rounded-md border border-slate-600 px-2 py-1 text-cyan-200"
                onClick={() => update(id)}
              >
                <bdi>{id}</bdi> ×
              </button>
            ))}
          </div>
        )}
        {(stale || excluded || failed) && (
          <p role="alert" className="text-xs text-amber-200">
            {stale
              ? "Someone left standby. Remove the unavailable selection."
              : excluded
                ? "Not everyone selected is Going. Remove them or turn off Going only."
                : "Couldn’t update the draft. Recheck the crew, ship and roles."}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={cancel}
            className="rounded-lg border border-slate-600 px-4 py-2"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !picks.length || stale || excluded}
            className="min-w-0 break-all rounded-lg bg-cyan-300 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50"
            onClick={() => {
              if (!apply(picks)) setFailed(true);
            }}
          >
            Add {picks.length} to <bdi>{ship}</bdi>
          </button>
        </div>
      </div>
    </dialog>
  );
}
