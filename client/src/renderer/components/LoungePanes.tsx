import { useRef, useState, useLayoutEffect } from "react";

const defaults = { width: 320, details: true, operations: true, members: true };
export type LoungePanes = typeof defaults;
const minimum = 260;
const maximum = 520;
const key = (profile: string) => `hf:panes:1:${profile}`;

export function readPanes(profile: string): LoungePanes {
  try {
    const value = JSON.parse(localStorage.getItem(key(profile)) ?? "null");
    if (
      Number.isInteger(value?.width) &&
      value.width >= minimum &&
      value.width <= maximum &&
      [value.details, value.operations, value.members].every(
        (v) => typeof v === "boolean",
      )
    ) {
      const { width, details, operations, members } = value;
      return { width, details, operations, members };
    }
  } catch {
    /* Storage may be disabled. */
  }
  return { ...defaults };
}

export function savePanes(profile: string, panes: LoungePanes) {
  try {
    localStorage.setItem(key(profile), JSON.stringify(panes));
    return true;
  } catch {
    return false;
  }
}

// Keep at least 420px for chat, except when the window itself is too small.
export function paneWidth(preferred: number, available: number) {
  return Math.max(
    minimum,
    Math.floor(Math.min(preferred, maximum, available - 420)),
  );
}

// Home is keyed by [server ID, user ID]. Never persist a temporary viewport limit.
export function useLoungePanes(profile: string, lounge: boolean) {
  const [panes, setPanes] = useState(() => readPanes(profile));
  const [warning, warn] = useState(false);
  const [preview, setPreview] = useState<number>();
  const [space, setSpace] = useState(0);
  const layout = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; start: number } | null>(null);
  const width = paneWidth(preview ?? panes.width, space);
  function update(change: Partial<LoungePanes>) {
    const next = { ...panes, ...change };
    setPanes(next);
    warn(!savePanes(profile, next));
  }
  function resize(start: number, requested: number) {
    const next = paneWidth(requested, space);
    if (next !== start) update({ width: next });
  }
  function cancel() {
    drag.current = null;
    setPreview(undefined);
  }
  useLayoutEffect(() => {
    const node = layout.current;
    if (!node || !lounge) {
      cancel();
      return;
    }
    const details = node.querySelector<HTMLElement>(":scope > .hf-context");
    const measure = () =>
      setSpace(node.clientWidth - (details?.offsetWidth ?? 0));
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(node);
    if (details) observer.observe(details);
    window.addEventListener("blur", cancel);
    return () => {
      observer.disconnect();
      window.removeEventListener("blur", cancel);
    };
  }, [panes.details, profile, lounge]);
  const divider = (
    <div
      className="hf-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Channel list width"
      tabIndex={0}
      aria-valuenow={width}
      aria-valuemin={minimum}
      aria-valuemax={paneWidth(maximum, space)}
      title="Drag or use arrow keys to resize · Double-click to reset"
      onDoubleClick={() => update({ width: defaults.width })}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          cancel();
          return;
        }
        if (drag.current) return;
        const next =
          e.key === "ArrowLeft"
            ? width - 10
            : e.key === "ArrowRight"
              ? width + 10
              : e.key === "Home"
                ? minimum
                : e.key === "End"
                  ? maximum
                  : undefined;
        if (next === undefined) return;
        e.preventDefault();
        resize(width, next);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, start: width };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id === e.pointerId) setPreview(d.start + e.clientX - d.x);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        cancel();
        if (d.x !== e.clientX) resize(d.start, d.start + e.clientX - d.x);
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.id === e.pointerId) cancel();
      }}
    />
  );
  return { panes, update, warning, layout, width, divider };
}
