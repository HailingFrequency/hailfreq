import { useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { RoomEvent, type MatrixClient } from "matrix-js-sdk";
import type { VoiceEngine } from "./VoiceEngine";
import type { ServerEntry, FocusedAppPttSettings } from "@shared/types";
import { LoungeRoutes, type LoungeState } from "./loungeRoutes";
import { loungeRoute } from "./loungeAccess";
import type { Route } from "../components/communityModel";
import { useLoungeKeys } from "./useLoungeKeys";
import { hasVoicePrefs, roomScope, talkConfig, useVoicePrefs, validKey } from "./voicePrefs";

const empty: LoungeState = {
  primary: null,
  listeners: [],
  muted: true,
  busy: false,
  error: null,
};
export function useCommunityRadio(
  client: MatrixClient,
  engine: VoiceEngine | null | undefined,
  rooms: Route[],
  server: ServerEntry,
  focus: FocusedAppPttSettings | undefined,
  ready: boolean,
) {
  const [state, show] = useState(empty);
  const prefs = useVoicePrefs();
  const routes = useRef(rooms);
  const controller = useRef<LoungeRoutes | null>(null);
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
      (id) => loungeRoute(client, routes.current, id),
    );
    controller.current = c;
    const reconcile = () => void c.reconcile();
    const fail = engine.onInputFailure(message => c.inputFailed(message));
    const off = window.hailfreq.onVoiceSuspend(() => c.suspend(true));
    const hide = () => { if (document.hidden) c.suspend(); };
    document.addEventListener("visibilitychange", hide);
    client.on(RoomEvent.MyMembership, reconcile);

    return () => {
      live = false;
      controller.current = null;
      client.off(RoomEvent.MyMembership, reconcile);
      fail(); off();
      document.removeEventListener("visibilitychange", hide);
      void c.dispose();
    };
  }, [client, engine]);
  useEffect(() => {
    void controller.current?.reconcile();
  }, [rooms]);
  const id = state.primary;
  const scope = id ? roomScope(server.id, client.getSafeUserId(), id) : "";
  const talk = useMemo(() => {
    const configured = talkConfig(prefs, scope);
    // Honor old per-net hotkeys until the first explicit voice preference save.
    // Never turn an old threshold setting into permission to capture speech.
    if (!id || hasVoicePrefs()) return configured;
    const mode = server.voicePrefs?.pttModes[id] ?? "toggle";
    const key = server.voicePrefs?.keybinds[id]?.replace(/^Control\+/, "Ctrl+");
    if (key && validKey(key) && (mode === "hold" || mode === "toggle")) return { ...configured, key, mode };
    return configured;
  }, [id, scope, prefs, server.voicePrefs]);
  useLayoutEffect(() => {
    if (!ready) controller.current?.suspend();
  }, [ready]);
  useLayoutEffect(() => {
    controller.current?.suspend(true);
    engine?.setProcessing(prefs.processing);
  }, [engine, prefs]);
  const keys = useLoungeKeys(controller, scope, state.listeners.length > 0, ready, talk, prefs, focus);
  return { state, controller, shortcut: keys.shortcut, bindingError: keys.warning, mode: talk.mode, keys, talk, scope };
}
