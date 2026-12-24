import { useEffect, useState, useRef } from "react";
import type { OperationSession } from "../voice/OperationSession";
import { radioFrame } from "../voice/radioFrame";
import { corners, hudSvg, type Corner } from "../../shared/radioHud";

// The checkbox is session-local. A native display failure must never affect audio.
export function RadioHud({ session }: { session: OperationSession }) {
  const [enabled, setEnabled] = useState(false);
  const [corner, setCorner] = useState<Corner>("Top right");
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef<string | null>(null);
  const frame = radioFrame(session);
  const label = [
    frame.status,
    frame.crew && `Crew: ${frame.crew}`,
    frame.orders && `Orders: ${frame.orders}`,
  ]
    .filter(Boolean)
    .join(" · ");
  function lost(id: string) {
    if (active.current !== id) return;
    setFailed(true);
    setEnabled(false);
    setReady(false);
  }
  useEffect(() => {
    if (!enabled) return;
    const id = crypto.randomUUID();
    active.current = id;
    const off = window.hailfreq.onHudClosed(lost);
    setReady(false);
    void window.hailfreq
      .invoke("station:hud", { id, action: "open", corner, frame })
      .then((ok) => {
        if (active.current !== id) return;
        if (ok) setReady(true);
        else lost(id);
      })
      .catch(() => lost(id));
    return () => {
      off();
      active.current = null;
      void window.hailfreq
        .invoke("station:hud", { id, action: "close" })
        .catch(() => {});
    };
  }, [enabled, corner, session]);
  useEffect(() => {
    const id = active.current;
    if (!enabled || !id) return;
    void window.hailfreq
      .invoke("station:hud", { id, action: "update", corner, frame })
      .then((ok) => {
        if (!ok) lost(id);
      })
      .catch(() => lost(id));
  }, [enabled, corner, frame.status, frame.crew, frame.orders]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              setFailed(false);
              setReady(false);
              setEnabled(e.target.checked);
            }}
          />
          Show radio overlay
        </label>
        <select
          className="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs"
          aria-label="Overlay position"
          value={corner}
          onChange={(e) => {
            setReady(false);
            setCorner(e.target.value as Corner);
          }}
        >
          {corners.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      <p className="text-xs text-slate-400">
        Click-through. Shows mic state and incoming radio names over other apps,
        including on screen shares.
      </p>
      {enabled &&
        (ready ? (
          <img
            alt={label}
            width="320"
            height="102"
            src={
              "data:image/svg+xml;charset=utf-8," +
              encodeURIComponent(hudSvg(frame))
            }
          />
        ) : (
          <p>Opening overlay…</p>
        ))}
      {failed && (
        <p role="alert" className="text-amber-300">
          Overlay closed. On Wayland, check PySide6 and LayerShellQt. Your radio
          is unchanged.
        </p>
      )}
    </div>
  );
}
