import { useEffect, useReducer, useRef, useState } from "react";
import type { MatrixClient, MatrixEvent } from "matrix-js-sdk";
import type { Operation } from "../matrix/operationTypes";
import type { VoiceEngine } from "../voice/VoiceEngine";
import { ShipRadio } from "../voice/ShipRadio";
import { createLiveKitE2EEWorker } from "../voice/e2eeWorker";
import { OperationSession } from "../voice/OperationSession";
import {
  type Assignment,
  type Circuit,
  publishCircuitKey,
  prepareCircuit,
  requestStation,
  waitForStationSync,
} from "../voice/operationRadio";
import { StationSetup } from "./StationSetup";
import { StationShortcuts } from "./StationShortcuts";
import { StationMixerPanel } from "./StationMixerPanel";
import { RadioHud } from "./RadioHud";
import type { StationRoute } from "../../shared/ipc";

export function handleTalkPointerDown(
  e: React.PointerEvent<HTMLButtonElement>,
  press: (pointer: number) => void,
) {
  if (e.button === 0) {
    // Let the previous talk button's blur release finish before this press.
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    press(e.pointerId);
  }
}

export function stationStateChanged(
  plan: Assignment,
  commanderId: string,
  ev: MatrixEvent,
) {
  const room = ev.getRoomId();
  const circuit = plan.routes.some((route) => route.circuitId === room);
  if (!circuit && room !== plan.organizationId && room !== plan.operationId)
    return false;
  if (ev.getType() === "m.room.member") {
    // Circuit membership is exact. Other space members are checked by the server poll.
    const member = ev.getStateKey() ?? "";
    return (
      circuit ||
      member === plan.identity ||
      member === commanderId ||
      plan.routes.some((route) => route.members.includes(member))
    );
  }
  return (
    [
      "m.room.power_levels",
      "m.room.history_visibility",
      "m.room.encryption",
      "m.room.join_rules",
      "org.hailfreq.operation",
      "org.hailfreq.roster",
    ].includes(ev.getType()) ||
    (ev.getType() === "m.space.child" && ev.getStateKey() === plan.operationId)
  );
}

const button =
  "rounded-md border border-slate-600 bg-slate-800 px-4 py-2 font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-40";
const fanPreference = "hf.station.suppressFans";
export function StationPanel({
  client,
  operation,
  engine,
}: {
  client: MatrixClient;
  operation: Operation;
  engine: VoiceEngine;
}) {
  const [plan, setPlan] = useState<Assignment>();
  const [status, setStatus] = useState("Disconnected · microphone off");
  const [busy, setBusy] = useState(false);
  const [priorityFailed, setPriorityFailed] = useState(false);
  const [suppressFans, setSuppressFans] = useState(() => {
    try {
      return window.localStorage.getItem(fanPreference) === "on";
    } catch {
      return false;
    }
  });
  const [, refresh] = useReducer((x) => x + 1, 0);
  const current = useRef<OperationSession | null>(null);
  const preparing = useRef<Assignment | null>(null);
  const held = useRef<number | StationRoute | null>(null);
  const epoch = useRef(0);
  const session = current.current;
  function releaseLocal() {
    if (typeof held.current === "number") release();
  }
  function releaseGlobal(kind: StationRoute) {
    if (held.current === kind) release();
  }
  function release() {
    held.current = null;
    current.current?.release();
    refresh();
  }
  function leave(message = "Disconnected · microphone off") {
    ++epoch.current;
    preparing.current = null;
    held.current = null;
    current.current?.close();
    current.current = null;
    setPlan(undefined);
    setBusy(false);
    setStatus(message);
  }
  useEffect(() => {
    function lost() {
      leave(
        "Station interrupted · microphone off · check assignment to rejoin muted",
      );
    }
    function changed(ev: MatrixEvent) {
      const p = current.current?.plan ?? preparing.current;
      if (p && stationStateChanged(p, operation.commanderId, ev)) lost();
    }
    const timer = setInterval(async () => {
      const active = current.current;
      if (!active) return;
      if (active.closed) return lost();
      try {
        await active.verify(await requestStation(client, operation.id));
      } catch {
        if (current.current === active) lost();
      }
    }, 15000);
    window.addEventListener("blur", releaseLocal);
    window.addEventListener("offline", lost);
    window.addEventListener("pagehide", lost);
    client.on("RoomState.events" as any, changed);
    return () => {
      epoch.current++;
      preparing.current = null;
      held.current = null;
      current.current?.close();
      current.current = null;
      clearInterval(timer);
      client.off("RoomState.events" as any, changed);
      window.removeEventListener("blur", releaseLocal);
      window.removeEventListener("offline", lost);
      window.removeEventListener("pagehide", lost);
    };
  }, [client, operation.id, operation.commanderId, engine]);
  async function act(
    action: "check" | "join" | "mic" | "monitor" | "issue",
    route?: Circuit,
  ) {
    if (busy) return;
    const attempt = epoch.current;
    setBusy(true);
    const fail = () => {
      if (epoch.current === attempt)
        leave("Station interrupted · microphone off");
    };
    try {
      if (action === "mic" || action === "monitor") {
        if (action === "mic") await session?.selectMic(suppressFans);
        else if (session) {
          if (!session.monitoring)
            await session.verify(await requestStation(client, operation.id));
          await session.monitor();
        }
        return;
      }
      const next = await requestStation(client, operation.id);
      if (epoch.current !== attempt) return;
      if (action === "check") {
        setPlan(undefined);
        setStatus("Syncing assignment and circuits · microphone off");
        try {
          await waitForStationSync(
            client,
            next,
            () => epoch.current === attempt,
          );
        } catch {
          if (epoch.current === attempt)
            leave(
              "Circuit sync incomplete · microphone off · check assignment again",
            );
          return;
        }
        if (epoch.current !== attempt) return;
        setPlan(next);
        setStatus("Assignment verified · join muted");
        return;
      }
      setPlan(next);
      if (
        !plan ||
        next.routes.map((r) => r.net).join() !==
          plan.routes.map((r) => r.net).join()
      ) {
        setStatus("Roster changed. Review your audience.");
        return;
      }
      preparing.current = next;
      const active = () => epoch.current === attempt;
      if (action === "issue" && route) {
        await publishCircuitKey(
          client,
          next.routes.find((r) => r.net === route.net)!,
          active,
        );
        if (epoch.current === attempt)
          setStatus("Key sent to the encrypted circuit. Join once it syncs.");
        return;
      }
      for (const circuit of next.routes) {
        if (!active()) return;
        await prepareCircuit(client, circuit, active);
      }
      if (!active()) return;
      const lease = engine.claimStation(fail);
      try {
        setPriorityFailed(false);
        lease.configureMix(next, () => {
          if (active()) setPriorityFailed(true);
        });
        const radio = new ShipRadio({
          identity: next.identity,
          url: next.url,
          worker: createLiveKitE2EEWorker,
          receive: lease.receive,
          receptionChanged: () => {
            if (active()) refresh();
          },
          failure: fail,
        });
        current.current = new OperationSession(
          client,
          next,
          lease,
          radio,
          () => {
            if (epoch.current === attempt)
              leave(
                "Fan filter stopped · microphone off · rejoin to try again",
              );
          },
          fail,
        );
        // Keep the exact route objects bound to this session.
        await current.current.join();
        if (epoch.current === attempt) setStatus("Connected · encrypted");
      } catch (error) {
        lease.release();
        throw error;
      }
    } catch (error) {
      if (
        epoch.current === attempt &&
        (error as { httpStatus?: number })?.httpStatus === 429
      ) {
        leave(
          "Homeserver rate limit · microphone off · wait before checking your assignment again.",
        );
        return;
      }
      if (epoch.current === attempt)
        leave(
          action === "mic" && suppressFans
            ? "Microphone or fan filter unavailable · rejoin and try without extra suppression."
            : action === "check"
              ? "No station. Check membership, active roster and auth service."
              : "Radio stopped. Check circuit keys, devices and other voice connections.",
        );
    } finally {
      if (epoch.current === attempt) {
        preparing.current = null;
        setBusy(false);
      }
    }
  }
  function press(route: Circuit, pointer: number | StationRoute) {
    if (
      current.current !== session ||
      !session?.ready ||
      held.current !== null ||
      session.muted
    )
      return;
    held.current = pointer;
    void session
      .press(route)
      .then(() => {
        if (current.current === session) refresh();
      })
      .catch(() => {
        if (current.current === session)
          leave("Transmission failed · microphone off");
      });
    refresh();
  }
  return (
    <section className="h-full overflow-y-auto bg-slate-950 p-6 text-sm text-slate-200">
      <div className="mx-auto max-w-2xl space-y-5">
        <div>
          <p className="text-xs uppercase tracking-widest text-brand-400">
            Ship radio · experimental
          </p>
          <h2 className="mt-1 text-2xl font-semibold">{operation.name}</h2>
          <p role="status" className="mt-2 text-slate-400">
            {status}
          </p>
        </div>
        {plan && (
          <div className="space-y-3">
            <p className="break-all">
              {plan.ship} · {plan.identity}
            </p>
            {plan.routes.map((route) => (
              <article
                key={route.net}
                className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4"
              >
                <div className="flex justify-between">
                  <strong className="uppercase">{route.kind}</strong>
                  <span className="text-brand-300">
                    {session?.tx === route.net
                      ? "TRANSMITTING"
                      : route.publish
                        ? "Talk"
                        : "Listen only"}
                  </span>
                </div>
                <p className="break-all text-slate-300">
                  {route.publish
                    ? "Audience: " +
                      (route.audience.join(", ") || "No other crew")
                    : "From: " + route.receiveFrom.join(", ")}
                </p>
                {!session && (
                  <p className="break-all text-xs text-slate-400">
                    Key lead: {route.authority}
                  </p>
                )}
                {!session && route.authority === plan.identity && (
                  <button
                    className={button}
                    disabled={busy}
                    onClick={() => void act("issue", route)}
                  >
                    Issue new {route.kind} key
                  </button>
                )}
                {session?.ready && !route.publish && (
                  <button
                    className={button}
                    disabled={busy}
                    onClick={() => void act("monitor")}
                  >
                    {session.monitoring
                      ? "Stop listening to orders"
                      : "Listen to orders"}
                  </button>
                )}
                {session?.ready && route.publish && (
                  <button
                    className={button + " touch-none select-none"}
                    disabled={session.muted}
                    onPointerDown={(e) =>
                      handleTalkPointerDown(e, (id) => press(route, id))
                    }
                    onLostPointerCapture={(e) => {
                      if (held.current === e.pointerId) release();
                    }}
                    onPointerUp={(e) => {
                      if (held.current === e.pointerId) release();
                    }}
                    onPointerCancel={(e) => {
                      if (held.current === e.pointerId) release();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === " ") {
                        e.preventDefault();
                        if (!e.repeat) press(route, -1);
                      }
                    }}
                    onKeyUp={(e) => {
                      if (e.key === " " && held.current === -1) release();
                    }}
                    onBlur={releaseLocal}
                  >
                    Hold to talk · {route.kind}
                  </button>
                )}
              </article>
            ))}{" "}
          </div>
        )}
        {session?.ready && (
          <div className="space-y-1">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={suppressFans}
                disabled={busy || !!session.mic}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  setSuppressFans(enabled);
                  try {
                    localStorage.setItem(fanPreference, enabled ? "on" : "off");
                  } catch {
                    /* Session-only preference if storage is blocked. */
                  }
                }}
              />
              Extra fan suppression
            </label>
            <p className="text-xs text-slate-400">
              {session.mic
                ? "Leave and rejoin to change microphone filtering."
                : "Reduces steady noise locally while you talk. May soften quiet speech."}
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {!session && (
            <button
              className={button}
              disabled={busy}
              onClick={() => void act("check")}
            >
              Check assignment
            </button>
          )}
          {!session && plan && (
            <button
              className={button}
              disabled={busy}
              onClick={() => void act("join")}
            >
              Join muted
            </button>
          )}
          {session?.ready &&
            (!session.mic ? (
              <button
                className={button}
                disabled={busy}
                onClick={() => void act("mic")}
              >
                Use microphone
              </button>
            ) : (
              <button
                className={button}
                onClick={() => {
                  session.toggleMute();
                  held.current = null;
                  refresh();
                }}
              >
                {session.muted ? "Unmute" : "Mute"}
              </button>
            ))}
          {(session || busy) && (
            <button className={button} onClick={() => leave()}>
              Leave
            </button>
          )}
        </div>
        {session?.ready && session.mixer && (
          <StationMixerPanel
            mixer={session.mixer}
            listener={session.plan.identity}
            speakers={[...new Set(session.plan.routes.flatMap(r => r.receiveFrom))]}
            hasOrders={session.plan.routes.some(r => r.kind === "orders" && !r.publish)}
            priorityFailed={priorityFailed}
          />
        )}
        {session?.ready &&
          typeof window.hailfreq?.onHudClosed === "function" && (
            <RadioHud session={session} />
          )}
        {session?.ready && (
          <StationShortcuts
            session={session}
            press={press}
            release={releaseGlobal}
          />
        )}
        <p className="text-xs text-slate-400">
          Join muted creates missing keys for circuits you lead. Review your
          audience first. Leaving this panel disconnects your radio. New keys
          require everyone on that circuit to rejoin.
        </p>
        {!session && <StationSetup client={client} operation={operation} />}
      </div>
    </section>
  );
}
