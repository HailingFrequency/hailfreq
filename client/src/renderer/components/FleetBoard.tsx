import { useId, useRef, useState } from "react";
import { draftBrief } from "../voice/stationBrief";
import { StationBrief } from "./StationBrief";
import { ShipSummary } from "./Hangar";
import { AssignCrew } from "./AssignCrew";
import type { PickedSeat } from "../matrix/fleetDraft";
import type { Person } from "../matrix/invitePeople";
import { crewRoles, type RollCall } from "../matrix/rollCall";
import { FleetTemplates } from "./FleetTemplates";
import type { SeatInput } from "../matrix/stationSetup";

const field =
  "min-w-0 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-brand-400";
const dragType = "application/x-hailfreq-seat";

export function FleetBoard({
  seats,
  players,
  addCrew,
  roll,
  commander,
  organization,
  replaceDraft,
  busy,
  move,
  setRole,
  setOrders,
  setCircuit,
}: {
  seats: SeatInput[];
  players: Person[];
  roll?: RollCall;
  addCrew: (ship: string, picks: PickedSeat[]) => boolean;
  commander: string;
  organization: string;
  replaceDraft: (rows: SeatInput[]) => void;
  busy: boolean;
  move: (id: string, ship: string) => void;
  setRole: (id: string, role: string) => void;
  setOrders: (id: string, value: boolean) => void;
  setCircuit: (users: string[], roomId: string) => void;
}) {
  const roles = useId();
  const [boarding, setBoarding] = useState("");
  const labels = new Map(players.map((p) => [p.userId, p.displayName]));
  const replies = new Map(
    roll?.enabled ? roll.rows.map((s) => [s.id, s.rsvp]) : [],
  );
  const preferences = new Map(
    roll?.enabled ? roll.rows.map((s) => [s.id, s.preference]) : [],
  );
  const [preview, setPreview] = useState("");
  const brief = preview ? draftBrief(seats, commander, preview) : undefined;
  const [draft, setDraft] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const [target, setTarget] = useState<string>();
  const [note, setNote] = useState("");
  const drag = useRef<string | undefined>(undefined);
  const names = [
    ...new Set([...extra, ...seats.map((s) => s.shipId).filter(Boolean)]),
  ];
  const candidate = draft.trim();
  const duplicate = names.some(
    (name) => name.toLowerCase() === candidate.toLowerCase(),
  );
  const assigned = seats.filter((s) => s.shipId);
  function add() {
    if (!candidate || duplicate || busy) return;
    setExtra([...names, candidate]);
    setDraft("");
    setNote(`Added ${candidate}. Move a crew member aboard to include it.`);
  }
  function transfer(id: string, ship: string) {
    const seat = seats.find((s) => s.userId === id);
    if (
      busy ||
      !seat ||
      seat.shipId === ship ||
      (ship && !names.includes(ship))
    )
      return;
    setExtra(names);
    if (!ship && id === preview) setPreview("");
    move(id, ship);
    setNote(`${id} → ${ship || "Standby"}. Recheck affected crew rooms.`);
  }
  function lane(ship: string) {
    const people = seats.filter((s) => s.shipId === ship);
    const layout = ship
      ? "space-y-2"
      : people.length
        ? "grid max-h-40 items-start gap-2 overflow-y-auto [grid-template-columns:repeat(auto-fill,minmax(min(100%,12.5rem),1fr))]"
        : "flex flex-wrap items-center gap-3";
    const own = people.some((s) => s.userId === commander);
    const ids = new Set(people.map((s) => s.circuitId));
    const room = ids.size === 1 ? people[0].circuitId : "";
    const label =
      ship.toLowerCase() === "standby" ? `Ship · ${ship}` : ship || "Standby";
    return (
      <section
        key={ship}
        aria-label={ship ? `Ship ${ship}` : "Standby"}
        onDragOver={(e) => {
          if (
            !busy &&
            drag.current &&
            e.dataTransfer.types.includes(dragType)
          ) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setTarget(ship);
          }
        }}
        onDragLeave={(e) => {
          if (
            !(e.relatedTarget instanceof Node) ||
            !e.currentTarget.contains(e.relatedTarget)
          )
            setTarget(undefined);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const id = drag.current;
          drag.current = undefined;
          setTarget(undefined);
          if (id && e.dataTransfer.getData(dragType) === "move")
            transfer(id, ship);
        }}
        className={`min-w-0 rounded-xl border p-3 ${layout} ${target === ship ? "border-brand-400 bg-cyan-950" : ship ? "border-slate-700 bg-slate-900" : "border-dashed border-slate-600 bg-slate-950"}`}
      >
        <header className="col-span-full flex items-center justify-between gap-2">
          <strong className="break-all text-sm text-slate-100">{label}</strong>
          {ship && !people.length ? (
            <button
              type="button"
              aria-label={`Remove empty ${ship}`}
              className="text-xs text-slate-400 hover:text-white"
              onClick={() => {
                setExtra(names.filter((n) => n !== ship));
                setNote("");
              }}
            >
              Remove
            </button>
          ) : (
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-brand-400">
              {people.length}
            </span>
          )}
        </header>
        {ship && (
          <button
            type="button"
            disabled={busy || assigned.length === seats.length}
            className="w-full break-all rounded-md bg-cyan-300 px-3 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:bg-slate-800 disabled:text-slate-400"
            onClick={() => setBoarding(ship)}
          >
            {assigned.length === seats.length ? (
              "No crew on standby"
            ) : (
              <>
                Add crew to <bdi>{ship}</bdi>
              </>
            )}
          </button>
        )}
        {!people.length && (
          <p
            className={`text-xs text-slate-400 ${ship ? "py-4 text-center" : ""}`}
          >
            {ship
              ? "Drop crew here"
              : "Drop crew here to return them to standby"}
          </p>
        )}
        {people.map((s) => {
          const id = s.userId;
          return (
            <div
              key={id}
              className="space-y-2 rounded-lg border border-slate-700 bg-slate-800 p-2"
            >
              <div
                draggable={!busy}
                aria-label={`Drag ${id}`}
                title="Drag to another ship, or use the move menu"
                onDragStart={(e) => {
                  if (busy) {
                    e.preventDefault();
                    return;
                  }
                  drag.current = id;
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(dragType, "move");
                }}
                onDragEnd={() => {
                  drag.current = undefined;
                  setTarget(undefined);
                }}
                className="flex cursor-grab items-center gap-2 break-all text-xs font-semibold text-white active:cursor-grabbing"
              >
                <span aria-hidden className="text-base text-slate-400">
                  ⠿
                </span>
                <span className="min-w-0">
                  <bdi className="block text-sm">{labels.get(id) || id}</bdi>
                  <bdi className="block font-normal text-slate-400">{id}</bdi>
                </span>
                {replies.has(id) && (
                  <span className="ml-auto shrink-0 text-xs font-normal text-cyan-200">
                    {replies.get(id)}
                  </span>
                )}
              </div>
              <select
                className={`${field} w-full`}
                aria-label={`Move ${id}`}
                value={ship}
                onChange={(e) => transfer(id, e.currentTarget.value)}
              >
                <option value="">Standby</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n.toLowerCase() === "standby" ? `Ship · ${n}` : n}
                  </option>
                ))}
              </select>
              {ship && (
                <input
                  className={`${field} w-full`}
                  list={roles}
                  aria-label={`Role for ${id}`}
                  maxLength={80}
                  placeholder="Role · optional"
                  value={s.role ?? ""}
                  onChange={(e) => setRole(id, e.currentTarget.value)}
                />
              )}
              {id === commander ? (
                <p className="text-xs font-medium text-brand-400">
                  Fleet commander
                </p>
              ) : (
                ship && (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      aria-label={`Orders for ${id}`}
                      className="accent-brand-400"
                      checked={s.orders}
                      onChange={(e) => setOrders(id, e.target.checked)}
                    />
                    Orders listener
                  </label>
                )
              )}
            </div>
          );
        })}
        {ship &&
          people.length > 0 &&
          (own ? (
            <p className="text-xs text-slate-400">
              {room ? "Crew room selected" : "Choose your crew room below"}
            </p>
          ) : (
            <label className="block space-y-1 text-xs text-slate-400">
              Crew room ·{" "}
              {ids.size > 1 ? "IDs differ — check below" : "from ship lead"}
              <input
                className={`${field} w-full`}
                aria-label={`Room for ${ship}`}
                value={room}
                placeholder="!room:server"
                onChange={(e) =>
                  setCircuit(
                    people.map((p) => p.userId),
                    e.currentTarget.value.trim(),
                  )
                }
              />
            </label>
          ))}
      </section>
    );
  }
  return (
    <div className="my-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-white">Fleet draft</h3>
        <span className="text-xs text-slate-400">
          {assigned.length} / {seats.length} assigned ·{" "}
          {assigned.filter((s) => s.orders).length} on orders
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 max-w-full items-center gap-2 text-xs text-slate-300">
          <span className="shrink-0">Preview seat</span>
          <select
            className={field}
            disabled={busy || !assigned.length}
            value={brief?.identity ?? ""}
            onChange={(e) => setPreview(e.currentTarget.value)}
          >
            <option value="">
              {assigned.length ? "Choose a crew member" : "Assign crew first"}
            </option>
            {assigned.map((s) => (
              <option key={s.userId} value={s.userId}>
                {labels.get(s.userId)} · {s.userId}
              </option>
            ))}
          </select>
        </label>
        {brief && (
          <button
            className="px-2 py-1 text-xs text-brand-400"
            type="button"
            onClick={() => setPreview("")}
          >
            Close preview
          </button>
        )}
      </div>
      {brief && <StationBrief brief={brief} draft />}
      {organization && (
        <FleetTemplates
          key={JSON.stringify([commander, organization])}
          commander={commander}
          org={organization}
          ships={names}
          seats={seats}
          apply={(ships, next) => {
            if (busy) return;
            setPreview("");
            setExtra(ships);
            setDraft("");
            setNote("");
            setTarget(undefined);
            drag.current = undefined;
            replaceDraft(next);
          }}
        />
      )}
      <div className="flex gap-2">
        <input
          className={`${field} flex-1`}
          aria-label="New ship name"
          placeholder="Ship name"
          maxLength={80}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          disabled={!candidate || duplicate}
          onClick={add}
          className="rounded-md bg-brand-400 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40"
        >
          Add ship
        </button>
      </div>
      <p className="text-xs text-slate-400">
        Choose Add crew on a ship to seat several players. Drag a name or use
        its menu to move them. Moving clears that role and affected crew rooms.
        Roles never grant orders access. Changes stay local until activation.
      </p>
      <div aria-live="polite" className="break-all text-xs text-brand-400">
        {duplicate ? "That ship already exists." : note}
      </div>
      <datalist id={roles}>
        {crewRoles.map((role) => (
          <option key={role}>{role}</option>
        ))}
      </datalist>
      {boarding && names.includes(boarding) && (
        <AssignCrew
          key={JSON.stringify([organization, boarding])}
          ship={boarding}
          players={players}
          seats={seats}
          commander={commander}
          replies={replies}
          preferences={preferences}
          roles={roles}
          busy={busy}
          cancel={() => setBoarding("")}
          apply={(picks) => {
            if (busy || !addCrew(boarding, picks)) return false;
            setExtra(names);
            setBoarding("");
            setNote(
              `Added ${picks.length} to ${boarding}. Recheck its crew room before activation.`,
            );
            return true;
          }}
        />
      )}
      {roll?.rows
        .filter(
          (row) =>
            row.offer &&
            row.rsvp === "Going" &&
            seats.some((s) => s.userId === row.id && !s.shipId),
        )
        .map((row) => {
          const offer = row.offer!;
          const taken = names.some(
            (n) => n.trim().toLowerCase() === offer.callSign.toLowerCase(),
          );
          return (
            <section
              key={row.id}
              className="rounded-lg border border-cyan-900 bg-slate-900 p-3"
            >
              <p className="break-all text-sm">
                Ship offered by{" "}
                <bdi>
                  {row.name} · {row.id}
                </bdi>
              </p>
              <ShipSummary offer={offer} />
              {taken ? (
                <p className="text-xs text-amber-200">
                  That call sign is in use. Choose a distinct name or place this
                  pilot manually.
                </p>
              ) : (
                <button
                  type="button"
                  className="rounded-md bg-cyan-300 px-3 py-2 text-sm font-semibold text-slate-950"
                  disabled={busy}
                  onClick={() => {
                    if (
                      addCrew(offer.callSign, [{ id: row.id, role: "Pilot" }])
                    ) {
                      setExtra([...names, offer.callSign]);
                      setNote(
                        `Drafted ${offer.callSign}. Add crew and review rooms before activation.`,
                      );
                    } else
                      setNote(
                        "Unable to draft this offer. Check the pilot’s membership.",
                      );
                  }}
                >
                  Draft <bdi>{offer.callSign}</bdi>
                </button>
              )}
              <p className="mt-1 text-xs text-slate-400">
                Adds the pilot only. Positions are suggestions, not reserved
                seats.
              </p>
            </section>
          );
        })}
      {lane("")}
      {names.length > 0 && (
        <div className="grid items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
          {names.map(lane)}
        </div>
      )}
    </div>
  );
}
