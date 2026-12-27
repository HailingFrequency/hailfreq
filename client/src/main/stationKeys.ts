import type { WebContents } from "electron";
import type {
  StationBindings,
  StationRoute,
  StationKeyEvent,
} from "../shared/ipc";
export type Edge = (route: StationRoute, down: boolean) => void;
export type Backend = { ready: Promise<StationBindings>; stop: () => void };

export function validBindings(
  platform: string,
  input: unknown,
): input is StationBindings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const values = Object.values(input);
  if (
    !values.length ||
    Object.keys(input).some((k) => k !== "crew" && k !== "orders")
  )
    return false;
  if (platform === "linux") return values.every((v) => v === "portal");
  return (
    platform === "win32" &&
    new Set(values).size === values.length &&
    values.every(
      (v) =>
        typeof v === "string" && /^(F([1-9]|1[0-9]|2[0-4])|Mouse[45])$/.test(v),
    )
  );
}

export class StationKeys {
  private current?: { owner: WebContents; id: string; stop: () => void };
  cancel(owner?: WebContents, id?: string) {
    const active = this.current;
    if (active && (!owner || (owner === active.owner && active.id === id)))
      active.stop();
  }
  async arm(
    owner: WebContents,
    id: string,
    start: (edge: Edge, lost: () => void) => Backend,
    allowed: () => boolean,
  ) {
    this.cancel();
    const held = new Set<StationRoute>();
    let talking: StationRoute | undefined;
    const send = (message: StationKeyEvent) => {
      if (!owner.isDestroyed()) owner.send("station:key", message);
    };
    let registered: StationBindings | undefined;
    let watch: ReturnType<typeof setInterval>;
    let timer: ReturnType<typeof setTimeout>;
    function release() {
      clearTimeout(timer);
      clearInterval(watch);
      if (talking)
        send({ id, route: talking, direction: "up", time: Date.now() });
      talking = undefined;
    }
    const stop = () => {
      if (this.current?.stop !== stop) return;
      this.current = undefined;
      owner.off("destroyed", stop);
      owner.off("render-process-gone", stop);
      owner.off("did-start-navigation", stop);
      backend.stop();
      release();
      send({ id, direction: "lost" });
    };
    const backend = start((route, down) => {
      if (this.current?.stop !== stop) return;
      if (!down) {
        held.delete(route);
        if (talking === route) release();
        return;
      }
      if (held.has(route)) return;
      held.add(route);
      if (talking || !registered?.[route] || !allowed()) return;
      watch = setInterval(() => {
        if (!allowed()) release();
      }, 250);
      talking = route;
      timer = setTimeout(stop, 60000);
      send({ id, route, direction: "down", time: Date.now() });
    }, stop);
    this.current = { owner, id, stop };
    owner.once("destroyed", stop);
    owner.once("render-process-gone", stop);
    owner.once("did-start-navigation", stop);
    try {
      const labels = await backend.ready;
      if (this.current?.stop !== stop) return null;
      registered = labels;
      return labels;
    } catch {
      stop();
      return null;
    }
  }
}
