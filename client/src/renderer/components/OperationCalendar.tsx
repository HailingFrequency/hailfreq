import { useEffect, useRef, useState } from "react";
import type { Operation } from "../matrix/operationTypes";
import { OperationState } from "../matrix/operationTypes";
import {
  localMinute,
  monthGrid,
  shiftMonth,
  startInstant,
} from "../matrix/operationTime";
import { operationStateBadge } from "./sidebarModeHelpers";

const control =
  "rounded-md border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-brand-500 hover:bg-slate-800 disabled:opacity-40";
const primary =
  "rounded-md bg-brand-400 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-brand-50 disabled:opacity-40";
const dayOf = (date: Date) => localMinute(date).slice(0, 10);
const clock = (date: Date, utc = false) =>
  date.toLocaleString("en-US", {
    ...(utc ? { timeZone: "UTC" } : {}),
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  });
const civil = (key: string, monthOnly = false) =>
  new Date(key + (monthOnly ? "-01" : "") + "T12:00Z").toLocaleDateString(
    "en-US",
    {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
      ...(monthOnly ? {} : { day: "numeric" }),
    },
  );

export function OperationStart({ start }: { start?: string }) {
  const date = startInstant(start, true);
  return date ? (
    <time dateTime={date.toISOString()} className="block text-xs leading-5">
      <span className="block font-semibold text-brand-400">{clock(date)}</span>
      {date.getTimezoneOffset() !== 0 && (
        <span className="block text-slate-400">{clock(date, true)}</span>
      )}
    </time>
  ) : (
    <span className="text-xs text-slate-400">Time TBD</span>
  );
}

type Props = {
  operations: Operation[];
  canEdit: (op: Operation) => boolean;
  save: (op: Operation, value: string | null) => Promise<void>;
  onClose: () => void;
  onOpen: (op: Operation) => void;
  current?: string | null;
  practice?: boolean;
};

type Filter = "Upcoming" | "Unscheduled" | "Earlier" | "Month" | "Day";
type Draft = { op: Operation; value: string; utc: boolean; clear: boolean };

export function OperationCalendar({
  operations,
  canEdit,
  save,
  onClose,
  onOpen,
  current,
  practice,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, tick] = useState(() => new Date());
  const today = dayOf(now);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [day, setDay] = useState("");
  const [view, setView] = useState<Filter>("Upcoming");
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [switchTo, setSwitchTo] = useState("");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const timer = setInterval(() => tick(new Date()), 15000);
    return () => {
      clearInterval(timer);
      node.close();
    };
  }, []);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const entries = operations
    .filter(
      (op) =>
        op.state !== OperationState.ARCHIVED &&
        op.state !== OperationState.COMPLETED,
    )
    .map((op) => {
      const date = startInstant(op.scheduledStart, true);
      return { op, date, key: date ? dayOf(date) : "" };
    })
    .sort(
      (a, b) =>
        (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity) ||
        a.op.name.localeCompare(b.op.name),
    );
  const counts = new Map<string, number>();
  for (const item of entries)
    counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
  const currentEntry = entries.find((e) => e.op.id === draft?.op.id);
  const editing = !!(
    draft &&
    currentEntry &&
    canEdit(currentEntry.op) &&
    currentEntry.op.commanderId === draft.op.commanderId
  );
  const stale =
    editing && currentEntry?.op.scheduledStart !== draft?.op.scheduledStart;
  const proposed = draft?.value
    ? startInstant(draft.value + (draft.utc ? "Z" : ""))
    : undefined;
  const visible = entries.filter(({ date, key }) => {
    switch (view) {
      case "Upcoming":
        return date && date >= now;
      case "Unscheduled":
        return !date;
      case "Earlier":
        return date && date < now;
      case "Month":
        return key.startsWith(month);
      case "Day":
        return key === day;
    }
  });
  function browse(filter: Filter) {
    setView(filter);
    setNotice("");
    setError("");
    setSwitchTo("");
    setDraft(undefined);
  }
  function selectDay(key: string) {
    setDay(key);
    setMonth(key.slice(0, 7));
    browse("Day");
  }
  function edit(op: Operation) {
    setNotice("");
    setError("");
    setSwitchTo("");
    const date = startInstant(op.scheduledStart, true);
    // Reopen the second occurrence of a repeated hour in UTC rather than silently changing it.
    const utc =
      !!date &&
      startInstant(localMinute(date))?.getTimezoneOffset() !==
        date.getTimezoneOffset();
    setDraft({
      op,
      value: date
        ? utc
          ? date.toISOString().slice(0, 16)
          : localMinute(date)
        : "",
      utc,
      clear: false,
    });
  }
  async function submit() {
    if (!draft || !editing || stale || busy) return;
    if (!draft.clear && (!proposed || +proposed <= Date.now())) {
      setError("Choose a valid future date and time.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await save(draft.op, draft.clear ? null : proposed!.toISOString());
      if (draft.clear) browse("Unscheduled");
      else selectDay(dayOf(proposed!));
      setNotice(
        practice
          ? "Practice schedule updated."
          : "Update sent. Check the synced time below.",
      );
    } catch {
      setError(
        "Could not confirm the update. Check the schedule and your permissions before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  const heading =
    view === "Day" ? civil(day) : view === "Month" ? civil(month, true) : view;
  return (
    <dialog
      ref={dialog}
      aria-label="Operations calendar"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="w-[94vw] max-w-4xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-950 p-0 text-sm text-slate-100 shadow-2xl backdrop:bg-black/70"
    >
      <header className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-4 sm:px-6">
        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.2em] text-brand-400">
            {practice ? "Hailfreq / Practice only" : "Hailfreq / Operations"}
          </p>
          <h2 className="text-xl font-semibold">Operations calendar</h2>
        </div>
        <button
          aria-label="Close calendar"
          className={control}
          onClick={onClose}
        >
          Close
        </button>
      </header>
      <div className="grid items-start gap-5 p-3 sm:p-6 md:grid-cols-[19rem_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <div className="rounded-xl border border-slate-700 bg-slate-900 p-2 sm:p-3">
            <div className="mb-3 flex items-center justify-between gap-1">
              {([-1, 1] as const).map((n) => (
                <button
                  key={n}
                  className={control + (n === 1 ? " order-last" : "")}
                  aria-label={n < 0 ? "Previous month" : "Next month"}
                  disabled={
                    editing ||
                    busy ||
                    (n < 0 ? month === "1000-01" : month === "9999-12")
                  }
                  onClick={() => {
                    setMonth(shiftMonth(month, n));
                    browse("Month");
                  }}
                >
                  {n < 0 ? "←" : "→"}
                </button>
              ))}
              <button
                disabled={editing || busy}
                className="font-semibold hover:text-brand-400"
                onClick={() => browse("Month")}
              >
                {civil(month, true)}
              </button>
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center text-xs tabular-nums">
              {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((label) => (
                <span className="pb-2 text-slate-400" key={label}>
                  {label}
                </span>
              ))}
              {monthGrid(month).map((key, i) => {
                if (!key) return <span key={i} />;
                const count = counts.get(key) ?? 0,
                  selected = view === "Day" && day === key;
                return (
                  <button
                    key={key}
                    disabled={editing || busy}
                    aria-label={`${civil(key)}, ${count} ${count === 1 ? "start" : "starts"}`}
                    aria-current={key === today ? "date" : undefined}
                    aria-pressed={selected}
                    onClick={() => selectDay(key)}
                    className={`relative h-10 rounded-md pb-1.5 ${selected ? "bg-brand-400 font-bold text-slate-950" : count ? "bg-brand-500/20 font-bold text-brand-400 hover:bg-brand-500/30" : "text-slate-300 hover:bg-slate-800"} ${key === today ? "ring-1 ring-inset ring-brand-500" : ""}`}
                  >
                    {Number(key.slice(-2))}
                    {count > 0 && (
                      <span className="absolute inset-x-0 bottom-1 flex justify-center gap-0.5">
                        {Array.from({ length: Math.min(count, 3) }, (_, j) => (
                          <span
                            key={j}
                            className="h-1 w-1 rounded-full bg-current"
                          />
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-700 pt-3 text-xs">
              <span className="break-all text-slate-400">{zone}</span>
              <button
                className="font-semibold text-brand-400"
                disabled={editing || busy}
                onClick={() => selectDay(today)}
              >
                Today
              </button>
            </div>
          </div>
          <p className="text-xs leading-5 text-slate-400">
            Dates use your local time. Scheduled starts don’t activate a roster
            or connect your radio.
          </p>
        </div>
        <div className="min-w-0 space-y-3">
          {draft && editing ? (
            <form
              className="space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <h3 className="break-words text-lg font-semibold">
                {draft.op.name}
              </h3>
              <p className="break-all font-mono text-xs text-slate-400">
                {draft.op.id}
              </p>
              <OperationStart start={draft.op.scheduledStart} />
              {stale ? (
                <p role="alert">
                  The start changed while you were editing. Cancel and review
                  the new time.
                </p>
              ) : draft.clear ? (
                <p>
                  Remove the start time for everyone? The operation and crew
                  assignments will stay in place.
                </p>
              ) : (
                <>
                  <label className="block text-sm">
                    Start · {draft.utc ? "UTC" : zone}
                    <input
                      required
                      autoFocus
                      disabled={busy}
                      type="datetime-local"
                      className="mt-2 block w-full min-w-0 rounded border border-slate-600 bg-slate-950 px-2 py-2 text-slate-100 [color-scheme:dark]"
                      value={draft.value}
                      onChange={(e) => {
                        setDraft({ ...draft, value: e.target.value });
                        setError("");
                      }}
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={draft.utc}
                      onChange={() => {
                        const value = proposed
                          ? draft.utc
                            ? localMinute(proposed)
                            : proposed.toISOString().slice(0, 16)
                          : "";
                        if (
                          draft.utc &&
                          proposed &&
                          startInstant(value)?.getTimezoneOffset() !==
                            proposed.getTimezoneOffset()
                        ) {
                          setError(
                            "That local hour occurs twice. Keep UTC to use the later time.",
                          );
                          return;
                        }
                        setDraft({ ...draft, utc: !draft.utc, value });
                        setError("");
                      }}
                    />
                    Enter in UTC
                  </label>
                  {proposed && (
                    <OperationStart start={proposed.toISOString()} />
                  )}
                  <p className="text-xs leading-5 text-slate-400">
                    {practice
                      ? "Practice only. Reload to reset."
                      : "Shared with this operation as Matrix room state, not encrypted chat."}
                  </p>
                </>
              )}
              {busy && (
                <p role="status">
                  Sending… Closing the calendar won’t cancel this update.
                </p>
              )}
              {error && (
                <p role="alert" className="text-rose-300">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button className={primary} disabled={busy || stale}>
                  {busy
                    ? "Saving…"
                    : draft.clear
                      ? "Confirm removal"
                      : "Save start"}
                </button>
                <button
                  className={control}
                  type="button"
                  disabled={busy}
                  onClick={() => browse(view)}
                >
                  Cancel
                </button>
                {draft.op.scheduledStart && !draft.clear && !stale && (
                  <button
                    type="button"
                    disabled={busy}
                    className="px-1 text-xs text-rose-300"
                    onClick={() => {
                      setDraft({ ...draft, clear: true });
                      setError("");
                    }}
                  >
                    Remove time
                  </button>
                )}
              </div>
            </form>
          ) : (
            <>
              <div className="flex flex-wrap gap-1">
                {(["Upcoming", "Unscheduled", "Earlier"] as const).map(
                  (filter) => (
                    <button
                      key={filter}
                      disabled={busy}
                      className={view === filter ? primary : control}
                      aria-pressed={view === filter}
                      onClick={() => {
                        browse(filter);
                        setMonth(today.slice(0, 7));
                      }}
                    >
                      {filter}
                    </button>
                  ),
                )}
              </div>
              <h3 className="text-sm font-semibold">
                {heading}{" "}
                <span className="ml-1 text-slate-400">· {visible.length}</span>
              </h3>
              {notice && (
                <p role="status" className="text-xs text-brand-400">
                  {notice}
                </p>
              )}
              {!visible.length && (
                <p className="rounded-xl border border-dashed border-slate-700 p-4 text-slate-400">
                  {view === "Unscheduled"
                    ? "No operations waiting for a time."
                    : "No planned starts here. Check Unscheduled for operations without a time."}
                </p>
              )}
              {visible.map(({ op }) => {
                const badge = operationStateBadge(op.state);
                return (
                  <article
                    key={op.id}
                    className="space-y-2 rounded-xl border border-slate-700 bg-slate-900 p-4 [overflow-wrap:anywhere]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-base font-semibold">{op.name}</h4>
                      <span
                        className={`rounded px-2 py-1 text-[10px] font-bold ${badge.colorClass}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <OperationStart start={op.scheduledStart} />
                    <p className="whitespace-pre-line text-sm text-slate-300">
                      {op.description}
                    </p>
                    <p className="text-xs leading-5 text-slate-400">
                      Commander · {op.commanderId}
                      <br />
                      <span className="font-mono">{op.id}</span>
                    </p>
                    {switchTo === op.id ? (
                      <div className="space-y-2">
                        <p className="text-amber-300">
                          Switching operations closes your current station and
                          discards unsaved fleet edits.
                        </p>
                        <button className={control} onClick={() => onOpen(op)}>
                          Switch operation
                        </button>{" "}
                        <button
                          className={control}
                          onClick={() => setSwitchTo("")}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {canEdit(op) && (
                          <button className={control} onClick={() => edit(op)}>
                            {op.scheduledStart ? "Edit start" : "Set start"}
                          </button>
                        )}
                        <button
                          className="px-1 text-xs font-semibold text-brand-400"
                          onClick={() =>
                            current && current !== op.id
                              ? setSwitchTo(op.id)
                              : onOpen(op)
                          }
                        >
                          {current === op.id
                            ? "Return to operation"
                            : "Open operation"}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
