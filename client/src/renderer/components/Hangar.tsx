import { useLayoutEffect, useRef, useState } from "react";
import {
  catalogDate,
  catalogNotice,
  loadHangar,
  saveHangar,
  makeOffer,
  makers,
  models,
  type HangarShip,
  type Configuration,
  type Position,
  type ShipOffer,
} from "../matrix/hangar";
import { HangarImport } from "./HangarImport";
import "./hangar.css";

function Hull() {
  return (
    <svg
      viewBox="0 0 48 48"
      width="42"
      height="42"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M23 3 29 10 32 21 43 34 40 39 29 35 27 43H19L17 35 6 39 3 34 14 21 17 10Z" />
      <path d="M23 8V32M17 15L23 11 29 15M11 31 16 26 18 30M35 31 30 26 28 30M19 39H27" />
    </svg>
  );
}
export function ShipSummary({ offer }: { offer: ShipOffer }) {
  return (
    <div className="hf-offer">
      <strong>
        <bdi>{offer.callSign}</bdi>
      </strong>
      <span>
        {" "}
        · <bdi>{offer.model}</bdi>
      </span>
      <p>
        Pilot
        {offer.seats.map((s, i) => (
          <span key={i}>
            {" "}
            · <bdi>{s.role}</bdi>
            {s.required ? " (required)" : ""}
          </span>
        ))}
      </p>
    </div>
  );
}
const blank = (): HangarShip => ({
  model: "",
  callSign: "",
  available: true,
  configs: [{ name: "Standard", seats: [] }],
});
function Editor({
  initial,
  save,
  remove,
  cancel,
}: {
  initial?: HangarShip;
  save: (ship: HangarShip) => void;
  remove: () => void;
  cancel: () => void;
}) {
  const [ship, edit] = useState<HangarShip>(initial ?? blank);
  const [index, choose] = useState(0),
    [make, filter] = useState(""),
    [search, open] = useState(!initial),
    [deleting, confirm] = useState(false);
  const [undo, remember] = useState<Position[]>();
  const config = ship.configs[index];
  function update(value: Partial<HangarShip>) {
    edit({ ...ship, ...value });
  }
  function modify(value: Partial<Configuration>) {
    update({
      configs: ship.configs.map((s, i) =>
        i === index ? { ...s, ...value } : s,
      ),
    });
  }
  function select(i: number) {
    choose(i);
    remember(undefined);
  }
  function seat(i: number, patch: Partial<Position>) {
    modify({
      seats: config.seats.map((s, j) => (i === j ? { ...s, ...patch } : s)),
    });
  }
  function replace(seats: Position[]) {
    remember(config.seats);
    modify({ seats });
  }
  const matches = models(ship.model, make);
  const suggestions =
    models(ship.model).find((item) => item.label === ship.model)?.positions ??
    [];
  return (
    <>
      <div className="hg-columns">
        <div className="hg-group">
          <h3>Ship details</h3>
          <label>
            Manufacturer
            <select
              value={make}
              onChange={(e) => {
                filter(e.target.value);
                open(true);
              }}
            >
              <option value="">All manufacturers</option>
              {makers.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Ship model
            <input
              value={ship.model}
              maxLength={80}
              placeholder="Search or enter a custom model"
              onFocus={() => open(true)}
              onChange={(e) => {
                update({ model: e.target.value });
                open(true);
              }}
            />
          </label>
          {search && (
            <>
              <div className="hg-results">
                {matches.map((m) => (
                  <button
                    key={m.label}
                    type="button"
                    onClick={() => {
                      update({ model: m.label });
                      open(false);
                    }}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="hg-line">
                <p>{matches.length} matches · Custom models welcome</p>
                <button type="button" onClick={() => open(false)}>
                  Hide list
                </button>
              </div>
            </>
          )}
          <label>
            Call sign
            <input
              value={ship.callSign}
              maxLength={80}
              placeholder="Defaults to model"
              onChange={(e) => update({ callSign: e.target.value })}
            />
          </label>
          <label className="hg-toggle">
            <input
              type="checkbox"
              checked={ship.available}
              onChange={(e) => update({ available: e.target.checked })}
            />
            Available to offer
          </label>
          <p>
            Private on this device until you offer a ship. A saved ship is not
            proof of ownership or flight readiness.
          </p>
        </div>
        <div className="hg-group">
          <h3>Crew configurations</h3>
          <select
            aria-label="Crew configuration"
            value={index}
            onChange={(e) => select(Number(e.target.value))}
          >
            {ship.configs.map((s, i) => (
              <option key={i} value={i}>
                {s.name || "Untitled"}
              </option>
            ))}
          </select>
          <div className="hg-line">
            <button
              disabled={ship.configs.length >= 12}
              onClick={() => {
                update({
                  configs: [
                    ...ship.configs,
                    { name: `Crew ${ship.configs.length + 1}`, seats: [] },
                  ],
                });
                select(ship.configs.length);
              }}
            >
              New configuration
            </button>
            <button
              disabled={ship.configs.length === 1}
              onClick={() => {
                update({ configs: ship.configs.filter((_, i) => i !== index) });
                select(0);
              }}
            >
              Remove configuration
            </button>
          </div>
          <label>
            Configuration name
            <input
              maxLength={80}
              value={config.name}
              onChange={(e) => modify({ name: e.target.value })}
            />
          </label>
          <div className="hg-line">
            <strong>Pilot + {config.seats.length}</strong>
            <span>
              {config.seats.filter((s) => s.required).length} required
            </span>
          </div>
          <p>
            Pilot included. Suggestions are editable, not minimum crew. Each
            configuration saves its own positions.
          </p>
          <div className="hg-line">
            {!!suggestions.length && (
              <button
                onClick={() =>
                  replace(
                    suggestions.map((role) => ({ role, required: false })),
                  )
                }
              >
                Use suggestions
              </button>
            )}
            <button onClick={() => replace([])}>Pilot only</button>
            {undo && (
              <button
                onClick={() => {
                  modify({ seats: undo });
                  remember(undefined);
                }}
              >
                Undo
              </button>
            )}
          </div>
          {config.seats.map((s, i) => (
            <div key={i} className="hg-seat">
              <input
                maxLength={80}
                placeholder="Position"
                aria-label={`Position ${i + 1}`}
                value={s.role}
                onChange={(e) => seat(i, { role: e.target.value })}
              />
              <button
                aria-label={`Required ${i + 1}`}
                aria-pressed={s.required}
                onClick={() => seat(i, { required: !s.required })}
              >
                {s.required ? "Required" : "Optional"}
              </button>
              <button
                aria-label={`Remove position ${i + 1}`}
                onClick={() => replace(config.seats.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </div>
          ))}
          <button
            disabled={config.seats.length >= 31}
            onClick={() =>
              modify({
                seats: [...config.seats, { role: "", required: false }],
              })
            }
          >
            Add position
          </button>
        </div>
      </div>
      <div className="hg-actions">
        {deleting ? (
          <>
            <p>Remove from this device? Event offers stay unchanged.</p>
            <button onClick={() => confirm(false)}>Back</button>
            <button className="hg-remove" onClick={remove}>
              Confirm removal
            </button>
          </>
        ) : (
          <>
            {initial && (
              <button className="hg-remove" onClick={() => confirm(true)}>
                Remove ship
              </button>
            )}
            <button onClick={cancel}>Cancel</button>
            <button
              className="hg-primary"
              disabled={!ship.model.trim()}
              onClick={() => save(ship)}
            >
              Save ship
            </button>
          </>
        )}
      </div>
    </>
  );
}

export function Hangar({
  owner,
  close,
  event,
}: {
  owner: string;
  close: () => void;
  event?: {
    name: string;
    room: string;
    revision: string;
    send: (offer: ShipOffer) => Promise<void>;
    practice?: boolean;
  };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ships, setShips] = useState(() => {
    try {
      return loadHangar(owner);
    } catch {
      return null;
    }
  });
  const [edit, select] = useState<number>();
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(0);
  const [error, warn] = useState("");
  const [configs, choose] = useState<Record<number, number>>({});
  const [pending, preview] = useState<{ offer: ShipOffer; revision: string }>();
  const [busy, wait] = useState(false);
  // A synced roster or RSVP can invalidate a confirmation, not a private edit.
  const review =
    pending && pending.revision === event?.revision ? pending.offer : undefined;
  useLayoutEffect(() => {
    if (!busy && pending && !review) {
      preview(undefined);
      warn(
        "The operation changed. Check your RSVP and review the ship again before sharing.",
      );
    }
  }, [pending, review, busy]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    dialog.current?.scrollTo(0, 0);
  }, [edit, review, importing]);
  function write(next: HangarShip[]) {
    if (!ships) return;
    try {
      setShips(saveHangar(owner, ships, next));
      select(undefined);
      if (importing) {
        setImported(next.length - ships.length);
        setImporting(false);
      } else {
        choose({});
        setImported(0);
      }
      warn("");
    } catch (e) {
      warn(
        e instanceof Error && !(e instanceof DOMException)
          ? e.message
          : "Storage unavailable. Your changes weren’t saved.",
      );
    }
  }
  async function send() {
    if (!event || !review || busy) return;
    // Consume this confirmation. A sync can remove event before the request
    // settles; never expose a new private editor that success could close.
    preview(undefined);
    warn("");
    wait(true);
    try {
      await event.send(review);
      close();
    } catch {
      warn(
        "Offer not confirmed. Check your RSVP and operation before retrying.",
      );
    } finally {
      wait(false);
    }
  }
  return (
    <dialog
      className="hf-hangar"
      ref={dialog}
      aria-label="My hangar"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="hg-top">
        <div>
          <small>
            {busy || review ? "OPERATION · REVIEW" : "PERSONAL · THIS DEVICE"}
          </small>
          <h2>
            {busy
              ? "Sending ship offer"
              : review
                ? "Review ship offer"
                : importing
                  ? "Import from HangarXPLOR"
                  : edit === undefined
                    ? "My hangar"
                    : ships?.[edit]
                      ? "Edit ship"
                      : "Add ship"}
          </h2>
        </div>
        <button disabled={busy} onClick={close} aria-label="Close hangar">
          Close
        </button>
      </div>
      {error && (
        <p className="hg-error" role="alert">
          {error}
        </p>
      )}
      {busy ? (
        <div className="hg-content" role="status">
          Waiting for confirmation…
        </div>
      ) : !ships ? (
        <p className="hg-error">
          Cannot read this hangar. Check local storage. No data was replaced.
        </p>
      ) : review && event ? (
        <>
          <div className="hg-content">
            <h3>
              <bdi>{event.name}</bdi>
            </h3>
            <p>
              <bdi>{event.room}</bdi>
            </p>
            <ShipSummary offer={review} />
            <p>
              {event.practice
                ? "Practice only. No live offer will be sent."
                : "Everyone in this operation can see this ship, its call sign and the positions above with your RSVP. Matrix state is not encrypted and previous versions can remain in history."}
            </p>
            <p>
              This replaces your previous offer. Saved configurations and other
              ships stay private. An offer does not grant a seat or radio
              access.
            </p>
          </div>
          <div className="hg-actions">
            <button
              disabled={busy}
              onClick={() => {
                preview(undefined);
                warn("");
              }}
            >
              Back
            </button>
            <button
              disabled={busy}
              className="hg-primary"
              onClick={() => void send()}
            >
              Offer to <bdi>{event.name}</bdi>
            </button>
          </div>
        </>
      ) : importing ? (
        <HangarImport
          ships={ships}
          save={write}
          cancel={() => {
            setImporting(false);
            warn("");
          }}
        />
      ) : edit !== undefined ? (
        <Editor
          initial={ships[edit]}
          cancel={() => {
            select(undefined);
            warn("");
          }}
          save={(ship) => {
            const next = ships.slice();
            next[edit] = ship;
            write(next);
          }}
          remove={() => write(ships.filter((_, i) => i !== edit))}
        />
      ) : (
        <div className="hg-content">
          <div className="hg-line">
            <h3>
              {ships.length} saved · {ships.filter((s) => s.available).length}{" "}
              available
            </h3>
            <button
              onClick={() => {
                warn("");
                setImported(0);
                setImporting(true);
              }}
            >
              Import from HangarXPLOR
            </button>
            <button
              className="hg-primary"
              disabled={ships.length >= 200}
              onClick={() => select(ships.length)}
            >
              Add ship
            </button>
          </div>
          <p>
            Local to <bdi>{owner}</bdi> until sign-out. Not encrypted on disk.{" "}
            {event
              ? "Review one ship before sharing it with this operation."
              : "To offer a ship, choose Going in Roll call."}
          </p>
          {imported > 0 && (
            <p role="status">
              Imported {imported} {imported === 1 ? "ship" : "ships"} on this
              device. Use Edit to change call signs and crew. Nothing was
              shared.
            </p>
          )}
          {!ships.length && (
            <div className="hg-empty">
              <Hull />
              <strong>No ships saved</strong>
              <p>Add a model and plan its crew. You can fly solo too.</p>
            </div>
          )}
          {ships.map((ship, i) => {
            const config = configs[i] ?? 0;
            return (
              <article key={ship.callSign} className="hg-ship">
                <div className="hg-line">
                  <Hull />
                  <div className="hg-name">
                    <strong>
                      <bdi>{ship.model}</bdi>
                    </strong>
                    <p>
                      <bdi>{ship.callSign}</bdi> ·{" "}
                      {ship.available ? "Available" : "Unavailable"}
                    </p>
                  </div>
                  <button
                    aria-label={`Edit ${ship.callSign}`}
                    onClick={() => select(i)}
                  >
                    Edit
                  </button>
                </div>
                <select
                  aria-label={`Configuration for ${ship.callSign}`}
                  value={config}
                  onChange={(e) =>
                    choose({ ...configs, [i]: Number(e.target.value) })
                  }
                >
                  {ship.configs.map((cfg, j) => (
                    <option key={j} value={j}>
                      {cfg.name}
                    </option>
                  ))}
                </select>
                <p>
                  Pilot
                  {ship.configs[config].seats.map((s, j) => (
                    <span key={j}>
                      {" "}
                      · <bdi>{s.role}</bdi>
                      {s.required ? " (required)" : ""}
                    </span>
                  ))}
                </p>
                {event && (
                  <button
                    className="hg-primary"
                    disabled={!ship.available}
                    onClick={() => {
                      warn("");
                      preview({
                        offer: makeOffer(ship, config),
                        revision: event.revision,
                      });
                    }}
                  >
                    Review offer
                  </button>
                )}
              </article>
            );
          })}
          <details>
            <summary>Model catalogue · {catalogDate}</summary>
            <p>
              FleetYards and HangarXPLOR · offline snapshot, not live
              specifications.
            </p>
            <p className="hg-license">{catalogNotice}</p>
          </details>
        </div>
      )}
    </dialog>
  );
}
