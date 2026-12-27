import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Operation } from "../matrix/operationTypes";
import {
  choices,
  canVolunteer,
  crewRoles,
  type CrewRole,
  type RollCall,
  type Seat,
  type Reply,
} from "../matrix/rollCall";
import { Hangar, ShipSummary } from "./Hangar";
import type { ShipOffer } from "../matrix/hangar";
import { OpsIcon } from "./OperationsNav";
import { OperationStart } from "./OperationCalendar";
import "./operationDesk.css";

export type DeskView = "Roll call" | "Radio desk" | "Fleet setup";

type Props = {
  operation: Operation;
  roll?: RollCall;
  view: DeskView;
  change: (view: DeskView) => void;
  respond: (
    value: Reply,
    checked: boolean,
    preference?: CrewRole | null,
    offer?: ShipOffer | null,
  ) => Promise<void>;
  radio: ReactNode;
  setup?: ReactNode;
  actions: ReactNode;
  status: string;
  transmission?: string;
  practice?: boolean;
};

function Briefing({ operation }: { operation: Operation }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        className="hf-brief-button"
        onClick={() => ref.current?.showModal()}
      >
        <OpsIcon name="brief" />
        Briefing
      </button>
      <dialog className="hf-brief" ref={ref} aria-label="Operation briefing">
        <div className="hf-line">
          <span className="hf-kicker">Operation briefing</span>
          <button className="hf-link" onClick={() => ref.current?.close()}>
            Close briefing
          </button>
        </div>
        <h3>
          <bdi>{operation.name}</bdi>
        </h3>
        <OperationStart start={operation.scheduledStart} />
        <p>
          <bdi>{operation.description}</bdi>
        </p>
        <p className="hf-note">
          Commander · <bdi>{operation.commanderId}</bdi>
          <br />
          <bdi>{operation.id}</bdi>
        </p>
      </dialog>
    </>
  );
}

function Volunteer({
  mine,
  waiting,
  share,
}: {
  mine: Seat;
  waiting: boolean;
  share: (preference: CrewRole | null) => void;
}) {
  const [choice, choose] = useState<CrewRole | "">(mine.preference ?? "");
  return (
    <div className="mt-3 space-y-2 border-t border-slate-700 pt-3">
      <div className="hf-line">
        <strong>Preferred role</strong>
        {mine.preference && (
          <button
            type="button"
            className="hf-link"
            disabled={waiting}
            onClick={() => share(null)}
          >
            Clear preference
          </button>
        )}
      </div>
      <select
        aria-label="Preferred role"
        disabled={waiting}
        className="w-full rounded-md border border-slate-600 bg-slate-900 px-2 py-2 text-sm"
        value={choice}
        onChange={(e) => choose(e.target.value as CrewRole | "")}
      >
        <option value="" disabled>
          Choose a role…
        </option>
        {crewRoles.map((role) => (
          <option key={role}>{role}</option>
        ))}
      </select>
      <p className="hf-note">
        {mine.preference ? `Shared: ${mine.preference}. ` : "Optional. "}Visible
        with your RSVP. Only the commander assigns seats.
      </p>
      {(!mine.preference || choice !== mine.preference) && (
        <button
          className="hf-action"
          type="button"
          disabled={waiting || !choice}
          onClick={() => {
            if (choice) share(choice);
          }}
        >
          Share preference
        </button>
      )}
    </div>
  );
}

function RollBoard({
  operation,
  roll,
  respond,
  practice,
  change,
}: Pick<Props, "operation" | "roll" | "respond" | "practice" | "change">) {
  const [selectedScope, filter] = useState("All crew");
  const list = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const version = JSON.stringify([
    operation.id,
    roll?.me,
    roll?.membership,
    roll?.schedule,
    roll?.roster,
    roll?.replyId,
  ]);
  const [sending, setWaiting] = useState(false);
  const waiting = sending || !!roll?.pending;
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  if (!roll)
    return (
      <p className="hf-note">
        Roll call is unavailable. Check your membership and the operation
        status.
      </p>
    );
  const mine = roll.rows.find((row) => row.id === roll.me);
  const groups = new Map<string, Seat[]>();
  const count = (rows: Seat[]) => rows.filter((s) => s.checked).length;
  for (const row of roll.rows) {
    if (!groups.has(row.ship)) groups.set(row.ship, []);
    groups.get(row.ship)!.push(row);
  }
  const ships = Array.from(groups.keys()).sort((a, b) =>
    a && b ? a.localeCompare(b) : a ? -1 : 1,
  );
  const assigned = roll.rows.filter((row) => row.ship);
  const needle = query.trim().toLowerCase();
  const scope =
    selectedScope === "My crew" && !mine?.ship ? "All crew" : selectedScope;
  const filters = ["All crew", "Standby only", "Ship offers", "My crew"];
  const matches = (s: Seat) =>
    (scope === "All crew" ||
      (scope === "My crew" && !!mine?.ship && s.ship === mine.ship) ||
      (scope === "Standby only" && !s.ship) ||
      (scope === "Ship offers" && !!s.offer)) &&
    [
      s.name,
      needle.includes(":") ? s.id : s.id.split(":")[0],
      s.ship,
      s.role,
      s.preference,
      s.offer?.model,
      s.offer?.callSign,
    ].some((value) => value?.toLowerCase().includes(needle));
  const matchCount = roll.rows.filter(matches).length;
  async function reply(
    value: Reply,
    checked = false,
    preference?: CrewRole | null,
  ) {
    if (waiting) return;
    setWaiting(true);
    setNotice("");
    try {
      await respond(value, checked, preference);
      setNotice(
        practice
          ? "Practice reply updated."
          : "Sent. Your seat shows the synced reply.",
      );
    } catch {
      setNotice(
        "Reply not confirmed. Review the current time and seat before retrying.",
      );
    } finally {
      setWaiting(false);
    }
  }
  return (
    <div className="hf-roll">
      <section
        aria-label="Fleet roll call"
        ref={list}
        tabIndex={-1}
        className="hf-manifest"
      >
        <div className="hf-line">
          <h3>Fleet roll call</h3>
          <span className="hf-total">
            {roll.rows.filter((row) => row.rsvp === "Going").length} going
          </span>
        </div>
        <p className="hf-note">
          {ships.filter(Boolean).length} ships · {assigned.length} assigned ·{" "}
          {count(assigned)} checked in
        </p>
        <div className="hf-filters" role="group" aria-label="Roster filters">
          {filters.map((label) => (
            <button
              key={label}
              type="button"
              aria-pressed={scope === label}
              disabled={label === "My crew" && !mine?.ship}
              onClick={() => filter(label)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="my-3 flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="Filter roll call"
            placeholder="Find a player, ship or role…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100"
          />
          {needle && (
            <button
              type="button"
              className="text-xs text-cyan-300"
              onClick={() => setQuery("")}
            >
              Clear filter
            </button>
          )}
        </div>
        {(needle || scope !== "All crew") && (
          <p className="hf-note" aria-live="polite">
            {matchCount
              ? `Showing ${matchCount} of ${roll.rows.length}. Counts include the whole fleet.`
              : needle
                ? "No matching crew. Try a name, ship or role."
                : scope === "Ship offers"
                  ? "No ships offered yet."
                  : scope === "My crew"
                    ? "You don’t have a ship assignment."
                    : "Nobody on standby."}
          </p>
        )}
        {ships.map((ship) => {
          const seats = groups.get(ship)!;
          const visible = seats.filter(matches);
          if (!visible.length) return null;
          return (
            <section
              className="hf-ship"
              key={ship}
              aria-label={ship ? `Crew aboard ${ship}` : "Unassigned members"}
            >
              <div className="hf-line">
                <h4>
                  <span aria-hidden="true" className="hf-callsign">
                    {ship ? Array.from(ship)[0].toUpperCase() : "–"}
                  </span>
                  <bdi>{ship || "Standby"}</bdi>
                </h4>
                <span className="hf-note">
                  {ship
                    ? `${count(seats)} / ${seats.length} checked in`
                    : `${seats.length} unassigned`}
                </span>
              </div>
              <ul>
                {visible.map((row) => (
                  <li
                    key={row.id}
                    aria-label={`Attendance for ${row.id}`}
                    data-you={row.id === roll.me}
                  >
                    <span aria-hidden="true" className="hf-initial">
                      {(row.name || row.id.slice(1)).slice(0, 2).toUpperCase()}
                    </span>
                    <div>
                      <div>
                        <strong>
                          <bdi>{row.name || row.id.split(":")[0].slice(1)}</bdi>
                        </strong>
                        {row.id === roll.me && <small>YOU</small>}
                      </div>
                      {row.role && (
                        <p>
                          <bdi>{row.role}</bdi>
                        </p>
                      )}
                      {row.preference && (
                        <p className="text-cyan-200">Wants {row.preference}</p>
                      )}
                      {row.offer && (
                        <div>
                          <span className="hf-note">Ship offered</span>
                          <ShipSummary offer={row.offer} />
                        </div>
                      )}
                      <p className="hf-member">
                        <bdi>{row.id}</bdi>
                      </p>
                      {roll.enabled && (
                        <p
                          className="hf-answer"
                          data-answer={row.checked ? "ready" : row.rsvp}
                        >
                          {row.checked ? "Checked in" : row.rsvp}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </section>
      <aside aria-label="My seat" className="hf-personal">
        <p className="hf-kicker">Your assignment</p>
        <h3>
          <bdi>{mine?.ship || "Standby"}</bdi>
          {mine?.role && (
            <>
              {" "}
              · <bdi>{mine.role}</bdi>
            </>
          )}
        </h3>
        <p className="hf-note">
          <bdi>{roll.me}</bdi>
        </p>
        {roll.writable && mine ? (
          <>
            <div className="hf-rsvp">
              <div className="hf-line">
                <strong>My RSVP</strong>
                {mine.rsvp !== "No reply" && (
                  <button
                    disabled={waiting}
                    className="hf-link"
                    onClick={() => void reply("No reply")}
                  >
                    Clear reply
                  </button>
                )}
              </div>
              <div className="hf-options">
                {choices.slice(0, 3).map((value) => (
                  <button
                    key={value}
                    aria-pressed={mine.rsvp === value}
                    disabled={waiting || mine.rsvp === value}
                    onClick={() => void reply(value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <p className="hf-note">
                {practice
                  ? "Practice only · no live accounts."
                  : "Visible to this operation as unencrypted Matrix state."}
              </p>
              {canVolunteer(mine.rsvp) && (
                <Volunteer
                  key={JSON.stringify([
                    roll.room,
                    roll.me,
                    roll.schedule,
                    roll.membership,
                    roll.replyId,
                    mine.preference,
                  ])}
                  mine={mine}
                  waiting={waiting}
                  share={(choice) =>
                    void reply(mine.rsvp, mine.checked, choice)
                  }
                />
              )}
            </div>
            {mine.rsvp === "Going" && (
              <div className="mb-4">
                {mine.offer && <ShipSummary offer={mine.offer} />}
                <button
                  className="hf-action"
                  disabled={waiting}
                  onClick={() => setOpen(true)}
                >
                  {mine.offer ? "Change ship" : "Bring a ship"}
                </button>
                {mine.offer && (
                  <button
                    className="hf-link"
                    disabled={waiting}
                    onClick={async () => {
                      if (waiting) return;
                      setWaiting(true);
                      setNotice("");
                      try {
                        await respond("Going", mine.checked, undefined, null);
                        setNotice(
                          "Withdrawal sent. Your assigned seat is unchanged.",
                        );
                      } catch {
                        setNotice(
                          "Withdrawal not confirmed. Check the synced offer.",
                        );
                      } finally {
                        setWaiting(false);
                      }
                    }}
                  >
                    Withdraw ship
                  </button>
                )}
                <p className="hf-note">
                  A ship offer is separate from your assignment. Leaving Going
                  withdraws it.
                </p>
              </div>
            )}
            {mine.ship ? (
              <>
                <button
                  className="hf-action"
                  disabled={waiting || mine.rsvp !== "Going"}
                  onClick={() => void reply("Going", !mine.checked)}
                >
                  {mine.checked ? "Undo check-in" : "Check in"}
                </button>
                <p className="hf-note">
                  {mine.rsvp !== "Going"
                    ? "Choose Going to check in."
                    : "Check-in reports readiness. It doesn’t connect voice or open your mic."}
                </p>
              </>
            ) : (
              <p className="hf-note">
                You can RSVP now. Check-in opens when you have an assigned seat.
              </p>
            )}
            <span role="status" className="hf-note">
              {sending
                ? "Sending…"
                : roll.pending
                  ? "Waiting for your reply to sync…"
                  : notice}
            </span>
          </>
        ) : (
          <p className="hf-note">
            {roll.enabled
              ? "Attendance is read-only for you."
              : "Attendance isn’t enabled in this operation."}
          </p>
        )}
        {open && (
          <Hangar
            key={JSON.stringify([roll.me, operation.id])}
            owner={roll.me}
            close={() => setOpen(false)}
            event={
              mine?.rsvp === "Going" && roll.writable && !waiting
                ? {
                    name: operation.name,
                    room: operation.id,
                    revision: version,
                    practice,
                    send: (offer) =>
                      respond("Going", mine.checked, undefined, offer),
                  }
                : undefined
            }
          />
        )}
        <div className="hf-seat-actions">
          {mine?.ship && (
            <button
              onClick={() => {
                filter("My crew");
                setQuery("");
                list.current?.focus();
                list.current?.scrollIntoView({ block: "start" });
              }}
            >
              View my crew
            </button>
          )}
          <button onClick={() => change("Radio desk")}>
            <OpsIcon name="radio" />
            Open radio desk
          </button>
        </div>
        <div className="hf-reminder">
          <strong>Radio access is separate</strong>
          <p>
            Check your assignment to review the verified audience before joining
            muted.
          </p>
        </div>
      </aside>
    </div>
  );
}

export function OperationDesk({
  operation,
  roll,
  view,
  change,
  respond,
  radio,
  setup,
  actions,
  status,
  transmission,
  practice,
}: Props) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [view]);
  const views: DeskView[] = ["Roll call", "Radio desk"];
  if (setup) views.push("Fleet setup");
  return (
    <section className="hf-desk" aria-label="Operation desk">
      <div className="hf-scroll" ref={body}>
        <header className="hf-sky">
          <div className="hf-title">
            <p className="hf-kicker">
              <span data-state={operation.state}>{operation.state}</span>{" "}
              {practice ? "Practice only" : "Operations"}
            </p>
            <h2>
              <bdi>{operation.name}</bdi>
            </h2>
            <OperationStart start={operation.scheduledStart} />
          </div>
          <Briefing operation={operation} />
        </header>
        <nav aria-label="Desk views">
          {views.map((name) => (
            <button
              key={name}
              aria-pressed={name === view}
              onClick={() => change(name)}
            >
              <OpsIcon
                name={
                  name === "Roll call"
                    ? "roll"
                    : name === "Fleet setup"
                      ? "fleet"
                      : "radio"
                }
              />
              {name}
            </button>
          ))}
        </nav>
        <div className="hf-content">
          <div hidden={view !== "Roll call"}>
            <RollBoard
              change={change}
              operation={operation}
              roll={roll}
              respond={respond}
              practice={practice}
            />
          </div>
          <div hidden={view !== "Radio desk"}>
            <div className="mx-auto max-w-2xl space-y-4">{radio}</div>
          </div>
          <div className="hf-setup" hidden={view !== "Fleet setup"}>
            {setup}
          </div>
        </div>
      </div>
      <footer>
        <div>
          <span className="hf-kicker">{transmission ?? "Ship radio"}</span>
          <p role="status">{status}</p>
        </div>
        {actions}
      </footer>
    </section>
  );
}
