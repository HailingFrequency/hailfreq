import { useEffect, useRef, useState } from "react";
import type { StationBindings, StationRoute } from "../../shared/ipc";
import type { OperationSession } from "../voice/OperationSession";
import type { Circuit } from "../voice/operationRadio";

const windowsKeys = [
  "Mouse4",
  "Mouse5",
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
];
const style =
  "rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-slate-100 disabled:opacity-40";

export function StationShortcuts({
  session,
  press,
  release,
}: {
  session: OperationSession;
  press: (route: Circuit, key: StationRoute) => void;
  release: (key: StationRoute) => void;
}) {
  const [platform, setPlatform] = useState<string>();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [choices, setChoices] = useState<StationBindings>({});
  const [active, setActive] = useState<StationBindings>();
  const [held, setHeld] = useState<StationRoute>();
  const registration = useRef<string | undefined>(undefined);
  const routes = session.plan.routes.filter((r) => r.publish);
  const portal = platform === "linux";
  const bindings: StationBindings = {};
  for (const { kind } of routes) {
    const key = choices[kind] ?? (portal ? "portal" : "");
    if (key) bindings[kind] = key;
  }
  const duplicate =
    !!bindings.crew && !portal && bindings.crew === bindings.orders;
  function disconnect() {
    const id = registration.current;
    registration.current = undefined;
    if (id) void window.hailfreq.invoke("station:disarm", id).catch(() => {});
  }
  function reset(message = "") {
    disconnect();
    release("crew");
    release("orders");
    setPending(false);
    setActive(undefined);
    setHeld(undefined);
    setError(message);
  }
  useEffect(() => {
    const api = window.hailfreq;
    if (!api?.onStationKey) return;
    void api
      .invoke("app:platform")
      .then(setPlatform)
      .catch(() => {});
    const unsubscribe = api.onStationKey((event) => {
      if (!registration.current || event.id !== registration.current) return;
      if (event.direction === "lost")
        return reset(
          "Global PTT stopped. Check desktop shortcuts and focus restrictions before retrying.",
        );
      if (event.direction === "up") {
        release(event.route);
        setHeld(undefined);
        return;
      }
      const route = session.plan.routes.find(
        (r) => r.publish && r.kind === event.route,
      );
      if (
        !route ||
        !session.ready ||
        Date.now() - event.time > 500 ||
        event.time > Date.now() + 500
      )
        return;
      setHeld(event.route);
      press(route, event.route);
    });
    return () => {
      unsubscribe();
      disconnect();
    };
  }, [session]);
  async function arm() {
    if (
      registration.current ||
      !session.ready ||
      duplicate ||
      !Object.keys(bindings).length
    )
      return;
    const id = crypto.randomUUID();
    registration.current = id;
    setError("");
    setPending(true);
    const labels = await window.hailfreq
      .invoke("station:arm", { id, bindings })
      .catch(() => null);
    if (id !== registration.current) return;
    if (!labels || !session.ready)
      return reset(
        "Global PTT unavailable. Check desktop permissions and focused-app settings. On Linux, a GlobalShortcuts portal and Python Gio are required.",
      );
    setActive(labels);
    setPending(false);
  }
  if (!routes.length || (!portal && platform !== "win32")) return null;
  if (!open)
    return (
      <button className={style} onClick={() => setOpen(true)}>
        Set up global PTT
      </button>
    );
  return (
    <fieldset className="space-y-2 rounded-xl border border-slate-700 px-4 py-3 text-sm">
      <legend className="px-1 font-semibold">Global push-to-talk</legend>
      <p className="text-slate-400">
        These shortcuts work outside Hailfreq, not just in Star Citizen. Choose
        unused keys. Test while muted. Holds stop after 60 seconds.
        {portal &&
          " Enabling adds a hidden Hailfreq desktop entry if needed so your desktop can identify the app."}
      </p>
      {routes.map(({ kind }) => (
        <label key={kind} className="flex items-center gap-3">
          <span className="w-16 capitalize">{kind}</span>
          {active ? (
            <kbd className="break-all text-brand-300">
              {active[kind] ?? "Not bound"}
            </kbd>
          ) : (
            <select
              aria-label={`Global ${kind} shortcut`}
              className={style}
              disabled={pending}
              value={bindings[kind] ?? ""}
              onChange={(e) =>
                setChoices({ ...choices, [kind]: e.target.value })
              }
            >
              <option value="">Off</option>
              {portal ? (
                <option value="portal">Choose on desktop</option>
              ) : (
                windowsKeys.map((key) => <option key={key}>{key}</option>)
              )}
            </select>
          )}
          {held === kind && (
            <span className="text-amber-300" role="status">
              {session.muted ? "Held · muted" : "Held"}
            </span>
          )}
        </label>
      ))}
      {duplicate && (
        <p role="alert">Choose a different key for each audience.</p>
      )}
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!pending && !active && (
          <button
            className={style}
            disabled={duplicate || !Object.keys(bindings).length}
            onClick={() => void arm()}
          >
            Enable global PTT
          </button>
        )}
        <button
          className={style}
          onClick={() => {
            reset();
            if (!active && !pending) setOpen(false);
          }}
        >
          {active
            ? "Disable global PTT"
            : pending
              ? "Cancel binding"
              : "Cancel"}
        </button>
      </div>
    </fieldset>
  );
}
