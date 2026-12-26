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
  ) => Promise<void>;
  radio: ReactNode;
  setup?: ReactNode;
  actions: ReactNode;
  status: string;
  transmission?: string;
  practice?: boolean;
};

function Horizon() {
  return (
    <svg
      className="hf-horizon"
      aria-hidden="true"
      viewBox="0 0 860 170"
      preserveAspectRatio="xMaxYMid slice"
    >
      <path
        fill="#512f48"
        opacity=".85"
        d="M0 150L240 83 310 115 393 100 416 112 493 79 528 114 565 98 593 123 687 82 702 90 767 62 860 88V170H0Z"
      />
      <path
        fill="#2c263c"
        d="M0 170L200 130 372 64 452 134 481 112 527 144 601 130 648 106 665 118 705 89 766 125 821 72 860 95V170Z"
      />
      <g fill="#161e2c">
        <path d="M0 170V75L180 68 275 95 320 91 440 154 524 151 570 143 610 148 702 131 750 132 810 110 860 112V170Z" />
        <path d="M643 147v-26h18v-12h8v9h14v-16h6v29h7v-8h18v-9h21v30zM750 145v-38h14V90h14v26h11v-15h16v20z" />
        <g stroke="#161e2c" strokeWidth="2" fill="none">
          <path d="M668 120V76m16 43V65m-2 21h5m17 42V81l-25 21m25-21 19 14m-19-6 19 10m-30 42 11-47 9 45m53-26V43m7 62V60m-20 63V82l-26 20m26-20 30 10m-44 2v14" />
        </g>
        <g fill="#ffcca0">
          <circle cx="684" cy="65" r="1.5" />
          <circle cx="766" cy="43" r="1.4" />
          <path d="M649 126h5v2h-5zm11 0h9v2h-9zm57-5h9v2h-9zm43-8h6v2h-6zm22 7h9v2h-9z" />
        </g>
      </g>
    </svg>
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
  roll,
  respond,
  practice,
}: Pick<Props, "roll" | "respond" | "practice">) {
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
  const matches = (s: Seat) =>
    [
      s.name,
      needle.includes(":") ? s.id : s.id.split(":")[0],
      s.ship,
      s.role,
      s.preference,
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
      <section aria-label="Fleet roll call" className="hf-manifest">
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
        {needle && (
          <p className="hf-note" aria-live="polite">
            {matchCount
              ? `Showing ${matchCount} of ${roll.rows.length}. Counts include the whole fleet.`
              : "No matching crew. Try a name, ship or role."}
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
          <Horizon />
          <div className="hf-title">
            <p className="hf-kicker">
              <span>{operation.state}</span>{" "}
              {practice ? "Practice only" : "Operations"}
            </p>
            <h2>
              <bdi>{operation.name}</bdi>
            </h2>
            <OperationStart start={operation.scheduledStart} />
          </div>
        </header>
        <details className="hf-brief">
          <summary>Briefing</summary>
          <p>{operation.description}</p>
          <p className="hf-note">
            Commander · <bdi>{operation.commanderId}</bdi> /{" "}
            <bdi>{operation.id}</bdi>
          </p>
        </details>
        <nav aria-label="Desk views">
          {views.map((name) => (
            <button
              key={name}
              aria-pressed={name === view}
              onClick={() => change(name)}
            >
              {name}
            </button>
          ))}
        </nav>
        <div className="hf-content">
          <div hidden={view !== "Roll call"}>
            <RollBoard roll={roll} respond={respond} practice={practice} />
          </div>
          <div hidden={view !== "Radio desk"}>
            <div className="mx-auto max-w-2xl space-y-4">{radio}</div>
          </div>
          <div hidden={view !== "Fleet setup"}>{setup}</div>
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
