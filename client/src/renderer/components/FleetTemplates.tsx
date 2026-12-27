import { useState } from "react";
import type { SeatInput } from "../matrix/stationSetup";
import {
  loadTemplates,
  saveTemplates,
  snapshot,
  restore,
  type FleetTemplate,
} from "../matrix/fleetTemplates";

const button =
  "rounded-md border border-slate-600 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40";
const field =
  "min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white";
export function FleetTemplates({
  commander,
  org,
  ships,
  seats,
  apply,
}: {
  commander: string;
  org: string;
  ships: string[];
  seats: SeatInput[];
  apply: (names: string[], seats: SeatInput[]) => void;
}) {
  const [list, setList] = useState(() => {
    try {
      return loadTemplates(commander, org);
    } catch {
      return null;
    }
  });
  const [name, setName] = useState("");
  const [selected, select] = useState("");
  const [mode, setMode] = useState<"preview" | "update" | "delete" | null>(
    null,
  );
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const entry = list?.find((t) => t.name === selected) ?? list?.[0];
  const duplicate = list?.some(
    (t) => t.name.toLowerCase() === name.trim().toLowerCase(),
  );
  const assigned = seats.filter((s) => s.shipId).length;
  const rows = entry ? restore(entry, seats) : [];
  const matched = rows.filter((s) => s.shipId).length;
  const available = ships.length > 0 && ships.length <= 256 && assigned <= 256;
  function write(next: FleetTemplate[], target: string, note: string) {
    if (!list) return;
    try {
      setList(saveTemplates(commander, org, list, next));
      select(target);
      setMode(null);
      setMessage(note);
      setError("");
      setName("");
    } catch {
      setError(
        "Could not save changes. Check local storage, names and roles, or reopen setup if templates changed. Your draft is untouched.",
      );
      setMessage("");
    }
  }
  function enter(action: typeof mode) {
    setError("");
    setMessage("");
    setMode(action);
  }
  return (
    <details className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300">
      <summary className="cursor-pointer font-medium text-slate-100">
        <span>Fleet templates</span>
        {!!list?.length && (
          <span className="ml-2 text-brand-400">{list.length}</span>
        )}
      </summary>
      {!list ? (
        <p className="mt-3 text-amber-300">
          Templates unavailable. Local storage is blocked or unreadable. You can
          still plan manually.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          <p>
            Saved on this device for this organization until sign-out. Includes
            ships, assigned Matrix IDs and roles. Never saves rooms or orders
            access.
          </p>
          {!mode && (
            <>
              <div className="flex flex-wrap gap-2">
                <input
                  className={field}
                  aria-label="Template name"
                  placeholder="Template name"
                  maxLength={80}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setMessage("");
                    setError("");
                  }}
                />
                <button
                  className={button}
                  type="button"
                  disabled={
                    !name.trim() || duplicate || !available || list.length >= 40
                  }
                  onClick={() =>
                    write(
                      [snapshot(name, ships, seats), ...list],
                      name.trim(),
                      "Template saved.",
                    )
                  }
                >
                  Save template
                </button>
              </div>
              {duplicate ? (
                <p>
                  That name is taken. Select the saved template to update it.
                </p>
              ) : !available ? (
                <p>Use 1–256 ships and up to 256 assigned people.</p>
              ) : (
                list.length >= 40 && (
                  <p>40 templates saved. Update or delete one first.</p>
                )
              )}
              {entry && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-700 pt-3">
                  <select
                    className={`${field} basis-40`}
                    aria-label="Saved template"
                    value={entry.name}
                    onChange={(e) => {
                      select(e.target.value);
                      enter(null);
                    }}
                  >
                    {list.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className={button}
                    type="button"
                    onClick={() => enter("preview")}
                  >
                    Preview
                  </button>
                  <button
                    className={button}
                    type="button"
                    disabled={!available}
                    onClick={() => enter("update")}
                  >
                    Update
                  </button>
                  <button
                    className={button}
                    type="button"
                    onClick={() => enter("delete")}
                  >
                    Delete
                  </button>
                </div>
              )}
            </>
          )}
          {entry && mode && (
            <>
              <h4 className="break-all font-semibold text-white">
                {entry.name}
              </h4>
              {mode === "preview" ? (
                <>
                  <p>
                    {entry.ships.length} ships · {matched} matched ·{" "}
                    {entry.crew.length - matched} absent ·{" "}
                    {seats.length - matched} on standby
                  </p>
                  <div className="max-h-48 space-y-2 overflow-auto rounded bg-slate-950 p-3">
                    {entry.ships.map((ship) => {
                      const aboard = rows.filter((s) => s.shipId === ship);
                      return (
                        <div key={ship} className="break-all">
                          <strong className="text-brand-400">{ship}</strong>
                          {!aboard.length
                            ? " · Empty"
                            : aboard.map((s) => (
                                <p key={s.userId}>
                                  <bdi>{s.userId}</bdi>
                                  {s.role && (
                                    <>
                                      {" "}
                                      · <bdi>{s.role}</bdi>
                                    </>
                                  )}
                                </p>
                              ))}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-amber-200">
                    Replaces your draft, including empty ships. Clears room IDs
                    and orders listeners. No roster is activated.
                  </p>
                </>
              ) : mode === "update" ? (
                <p>
                  Replace this saved template with the current {ships.length}{" "}
                  ships and {assigned} assignments?
                </p>
              ) : (
                <p>
                  Remove this template from the device? The draft will not
                  change.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {mode === "preview" ? (
                  <button
                    className={button}
                    type="button"
                    onClick={() => {
                      apply(entry.ships, rows);
                      enter(null);
                      setMessage(
                        "Draft loaded. Review crew and select rooms and orders listeners before activation.",
                      );
                    }}
                  >
                    Apply to draft
                  </button>
                ) : mode === "update" ? (
                  <button
                    className={button}
                    type="button"
                    disabled={!available}
                    onClick={() =>
                      write(
                        list.map((t) =>
                          t === entry ? snapshot(t.name, ships, seats) : t,
                        ),
                        entry.name,
                        "Template updated.",
                      )
                    }
                  >
                    Replace template
                  </button>
                ) : (
                  <button
                    className={button}
                    type="button"
                    onClick={() =>
                      write(
                        list.filter((t) => t !== entry),
                        "",
                        "Template deleted.",
                      )
                    }
                  >
                    Delete template
                  </button>
                )}
                <button
                  className={button}
                  type="button"
                  onClick={() => enter(null)}
                >
                  Cancel
                </button>
              </div>
            </>
          )}
          <div
            aria-live="polite"
            className={error ? "text-amber-300" : "text-brand-400"}
          >
            {error || message}
          </div>
        </div>
      )}
    </details>
  );
}
