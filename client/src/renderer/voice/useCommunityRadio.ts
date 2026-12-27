import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { RoomEvent, type MatrixClient } from "matrix-js-sdk";
import type { VoiceEngine } from "./VoiceEngine";
import type { ServerEntry, FocusedAppPttSettings } from "@shared/types";
import { LoungeRoutes, type LoungeState } from "./loungeRoutes";
import { canUseRoute, type Route } from "../components/communityModel";
import { shouldGatePass } from "./focusGate";

const empty: LoungeState = {
  primary: null,
  listeners: [],
  muted: true,
  busy: false,
  error: null,
};
function editing() {
  return (
    !!document.querySelector("dialog[open], [role=dialog]") ||
    !!document.activeElement?.closest(
      "input, textarea, select, [contenteditable=true]",
    )
  );
}
export function useCommunityRadio(
  client: MatrixClient,
  engine: VoiceEngine | null | undefined,
  rooms: Route[],
  server: ServerEntry,
  focus: FocusedAppPttSettings | undefined,
  ready: boolean,
) {
  const [state, show] = useState(empty),
    [bindingError, bad] = useState(false);
  const routes = useRef(rooms);
  const controller = useRef<LoungeRoutes | null>(null);
  const gate = useRef(focus);
  gate.current = focus;
  useLayoutEffect(() => {
    routes.current = rooms;
  }, [rooms]);
  useLayoutEffect(() => {
    show(empty);
    if (!engine) return;
    let live = true;
    const c = new LoungeRoutes(
      engine,
      (next) => {
        if (live) show(next);
      },
      (id) =>
        canUseRoute(
          routes.current,
          id,
          (key) => client.getRoom(key)?.getMyMembership() === "join",
        ),
    );
    controller.current = c;
    const reconcile = () => void c.reconcile();
    const release = () => void c.release();
    client.on(RoomEvent.MyMembership, reconcile);
    window.addEventListener("blur", release);
    window.addEventListener("pointercancel", release);
    return () => {
      live = false;
      controller.current = null;
      client.off(RoomEvent.MyMembership, reconcile);
      window.removeEventListener("blur", release);
      window.removeEventListener("pointercancel", release);
      void c.dispose();
    };
  }, [client, engine]);
  useEffect(() => {
    void controller.current?.reconcile();
  }, [rooms]);
  const id = state.primary,
    key = id ? server.voicePrefs?.keybinds[id] : undefined;
  const mode = id ? (server.voicePrefs?.pttModes[id] ?? "toggle") : "hold";
  // Existing user bindings are registered only for the explicit, unmuted Talk destination.
  useEffect(() => {
    bad(false);
    const c = controller.current;
    if (!c || !id || !key || !ready || state.muted || mode === "voice") return;
    let live = true,
      token = "",
      epoch = 0,
      held = false;
    const release = () => {
      ++epoch;
      held = false;
      void c.release();
    };
    async function down() {
      if (held || editing()) return;
      const turn = ++epoch;
      const filter = gate.current;
      if (filter?.enabled) {
        try {
          const info = await window.hailfreq.invoke("focus:get");
          if (
            !shouldGatePass({
              focus: info,
              allowlist: filter.allowlistEntries ?? [],
            })
          )
            return;
        } catch {
          return;
        }
      }
      if (!live || turn !== epoch || editing()) return;
      held = true;
      await c?.press();
    }
    const toggle = mode === "toggle";
    const off = toggle
      ? window.hailfreq.onHotkey((e) => {
          if (live && token && e.id === token) {
            if (held) release();
            else void down();
          }
        })
      : window.hailfreq.onNativeHotkey((e) => {
          if (live && token && e.id === token) {
            if (e.direction === "down") void down();
            else release();
          }
        });
    const unregister = async (h: string) => {
      try {
        if (toggle)
          await window.hailfreq.invoke("hotkeys:unregister", { id: h });
        else
          await window.hailfreq.invoke("nativeHotkey:unregisterHold", {
            id: h,
          });
      } catch {
        /* Listener is detached even on OS error. */
      }
    };
    async function bind(room: string, accelerator: string) {
      try {
        const result = toggle
          ? await window.hailfreq.invoke("hotkeys:register", {
              accelerator,
              metadata: { matrixRoomId: room, mode: "toggle" },
            })
          : await window.hailfreq.invoke("nativeHotkey:registerHold", {
              accelerator,
              metadata: { matrixRoomId: room },
            });
        if ("error" in result) {
          if (live) bad(true);
          return;
        }
        if (!live) await unregister(result.id);
        else token = result.id;
      } catch {
        if (live) bad(true);
      }
    }
    void bind(id, key);
    const focusChanged = () => {
      if (editing()) release();
    };
    window.addEventListener("blur", release);
    document.addEventListener("focusin", focusChanged);
    return () => {
      live = false;
      off();
      window.removeEventListener("blur", release);
      document.removeEventListener("focusin", focusChanged);
      release();
      if (token) void unregister(token);
    };
  }, [id, key, mode, state.muted, ready, engine]);
  return {
    state,
    controller,
    shortcut: !bindingError && key && mode !== "voice" ? key : null,
    bindingError,
    mode,
  };
}
