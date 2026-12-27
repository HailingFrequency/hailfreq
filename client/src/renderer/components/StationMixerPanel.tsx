import { useState } from "react";
import type { StationMixer } from "../audio/StationMixer";
import {
  defaultMix,
  saveMix,
  speakerMix,
  type Mix,
  type SpeakerMix,
} from "../audio/stationMix";

function Fader({
  name,
  label = name,
  value,
  change,
  balance = false,
  disabled = false,
}: {
  name: string;
  label?: string;
  value: number;
  change: (n: number) => void;
  balance?: boolean;
  disabled?: boolean;
}) {
  const text = balance
    ? value === 0
      ? "Center"
      : `${Math.abs(value)}% ${value < 0 ? "left" : "right"}`
    : `${value}%`;
  return (
    <label
      className={`block min-w-0 space-y-1 text-xs ${disabled ? "opacity-50" : ""}`}
    >
      <span className="flex flex-wrap items-center justify-between gap-1">
        <span>{label}</span>
        <span className="font-mono text-brand-400">{text}</span>
      </span>
      <input
        type="range"
        aria-label={name}
        aria-valuetext={text}
        className="block w-full cursor-pointer accent-brand-400 disabled:cursor-default"
        min={balance ? -100 : 0}
        max={100}
        value={value}
        disabled={disabled}
        onChange={(event) => change(event.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

export function StationMixerPanel({
  mixer,
  listener,
  speakers,
  hasOrders,
  priorityFailed,
}: {
  mixer: StationMixer;
  listener: string;
  speakers: string[];
  hasOrders: boolean;
  priorityFailed: boolean;
}) {
  const [mix, setMix] = useState(() => mixer.value);
  const [saved, setSaved] = useState(true);
  function update(changes: Partial<Mix>) {
    const next = { ...mix, ...changes };
    mixer.apply(next);
    setMix(next);
    setSaved(saveMix(listener, next));
  }
  function speaker(id: string, change: Partial<SpeakerMix>) {
    const speakers = new Map(mix.speakers);
    const next = { ...speakerMix(mix, id), ...change };
    if (!next.muted && next.level === 100) speakers.delete(id);
    else speakers.set(id, next);
    update({ speakers });
  }
  const muted = speakers.filter((id) => {
    const s = speakerMix(mix, id);
    return s.muted || s.level === 0;
  }).length;
  const summary = [
    `Master ${mix.master}%`,
    !mix.crew && "Crew off",
    hasOrders && !mix.orders && "Orders off",
    muted > 0 && `${muted} muted`,
    priorityFailed && "Priority unavailable",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <details className="rounded-xl border border-slate-700 bg-slate-900 text-slate-200">
      <summary className="cursor-pointer px-4 py-3">
        <strong>Radio mix</strong>
        <span className="ml-3 text-xs text-slate-400">{summary}</span>
      </summary>
      <div className="space-y-4 border-t border-slate-700 p-4">
        <Fader
          name="Radio master"
          value={mix.master}
          change={(master) => update({ master })}
        />
        <div className="grid grid-cols-2 gap-4">
          <Fader
            name="Crew volume"
            value={mix.crew}
            change={(crew) => update({ crew })}
          />
          <Fader
            name="Crew balance"
            balance
            value={mix.crewPan}
            change={(crewPan) => update({ crewPan })}
          />
          {hasOrders && (
            <>
              <Fader
                name="Orders volume"
                value={mix.orders}
                change={(orders) => update({ orders })}
              />
              <Fader
                name="Orders balance"
                balance
                value={mix.ordersPan}
                change={(ordersPan) => update({ ordersPan })}
              />
            </>
          )}
        </div>
        {hasOrders && (
          <div className="space-y-2 rounded-lg bg-slate-950 p-3">
            <label className="flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="accent-brand-400"
                checked={mix.priority && !priorityFailed}
                disabled={priorityFailed}
                onChange={(e) => update({ priority: e.currentTarget.checked })}
              />
              Orders priority
            </label>
            <p className="text-xs text-slate-400">
              {priorityFailed
                ? "Automatic reduction unavailable. Both circuits still play at your chosen levels."
                : "Lower crew while orders are audible. Restore crew automatically between calls."}
            </p>
            <Fader
              name="Crew reduction"
              value={mix.reduction}
              disabled={!mix.priority || priorityFailed}
              change={(reduction) => update({ reduction })}
            />
          </div>
        )}
        {speakers.length > 0 && (
          <div className="space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-widest text-slate-400">
              Speakers
            </h4>
            {speakers.map((id) => {
              const s = speakerMix(mix, id);
              return (
                <div
                  key={id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4"
                >
                  <div className="break-all">
                    <Fader
                      name={`${id} volume`}
                      label={id}
                      value={s.level}
                      disabled={s.muted}
                      change={(level) => speaker(id, { level })}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      aria-label={`Mute ${id} locally`}
                      checked={s.muted}
                      className="accent-brand-400"
                      onChange={(e) =>
                        speaker(id, { muted: e.currentTarget.checked })
                      }
                    />
                    Mute
                  </label>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700 pt-3 text-xs">
          <span className={saved ? "text-slate-400" : "text-amber-300"}>
            {saved
              ? "Only what you hear · local to this device"
              : "Storage unavailable · this session only"}
          </span>
          <button
            type="button"
            className="rounded border border-slate-600 px-3 py-2 hover:bg-slate-800"
            onClick={() => update(defaultMix())}
          >
            Reset radio mix
          </button>
        </div>
      </div>
    </details>
  );
}
