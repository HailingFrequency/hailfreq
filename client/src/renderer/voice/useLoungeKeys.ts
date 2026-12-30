import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { LoungeAction, LoungeBindings } from "@shared/ipc";
import type { FocusedAppPttSettings } from "@shared/types";
import { LoungeInput, verifiedFocus } from "./loungeInput";
import type { LoungeRoutes } from "./loungeRoutes";
import { captureKey, type TalkOptions, type VoicePrefs } from "./voicePrefs";

function editing() {
  return !!document.querySelector('dialog[open], [role="dialog"]') ||
    (document.hasFocus() && !!document.activeElement?.closest('input, textarea, select, [contenteditable=true]'));
}

// Foreground bindings are independent of OS registration. The latter is
// explicitly armed for this session only, never on sign-in or preference save.
export function useLoungeKeys(controller: RefObject<LoungeRoutes | null>,
  scope: string, listening: boolean, ready: boolean, talk: TalkOptions,
  prefs: VoicePrefs, focus?: FocusedAppPttSettings) {
  const [labels, setLabels] = useState<LoungeBindings | null>(null);
  const [pending, setPending] = useState(false);
  const [warning, warn] = useState("");
  const [linux, setLinux] = useState(false);
  const session = useRef<string | null>(null);
  const binding = talk.mode === "hold" || talk.mode === "toggle";
  const localKey = binding ? talk.key : "";
  const { muteKey, deafenKey } = prefs;
  const active = Boolean(scope || listening);
  const hasBindings = !!(scope && ((binding && (localKey || linux)) || muteKey) || (active && deafenKey));
  useLayoutEffect(() => {
    let live = true;
    void window.hailfreq.invoke("app:platform").then(os => { if (live) setLinux(os === "linux"); }).catch(() => {});
    return () => { live = false; };
  }, []);
  function disarm() {
    const id = session.current;
    session.current = null;
    setPending(false);
    setLabels(null);
    if (id) void window.hailfreq.invoke("lounge:disarm", { id }).catch(() => {});
  }
  useLayoutEffect(() => {
    warn("");
    return disarm;
  }, [controller, active, !!scope, localKey, muteKey, deafenKey, talk.mode, focus]);

  async function toggleGlobal() {
    warn("");
    if (session.current) {
      disarm();
      controller.current?.suspend();
      return;
    }
    if (!ready || !hasBindings) return;
    const bindings: LoungeBindings = {};
    if (scope && binding && (localKey || linux)) bindings.talk = linux ? "Portal" : localKey;
    if (scope && muteKey) bindings.mute = linux ? "Portal" : muteKey;
    if (deafenKey) bindings.deafen = linux ? "Portal" : deafenKey;
    controller.current?.suspend(true);
    const id = crypto.randomUUID();
    session.current = id;
    setPending(true);
    const granted = await window.hailfreq.invoke("lounge:arm", {id, bindings, toggle: talk.mode === "toggle"}).catch(() => null);
    if (session.current !== id) return;
    if (!granted) {
      disarm();
      warn(focus?.enabled && bindings.talk
        ? "Global talk needs verified focus. Use the dock controls or review PTT focus."
        : "Global shortcuts unavailable. Use the Lounge controls or try another binding.");
      return;
    }
    setPending(false);
    setLabels(granted);
  }

  useLayoutEffect(() => {
    const c = controller.current;
    if (!c || !active) return;
    const local: LoungeBindings = {talk: scope ? localKey : "", mute: scope ? muteKey : "", deafen: deafenKey};
    const keys = new LoungeInput(talk.mode === "toggle" ? "toggle" : "hold", {
      talk: () => void c.press(), release: () => void c.release(), active: () => c.isPressed,
      mute: () => void c.toggleMute(talk), deafen: () => c.deafen(),
    }, async () => {
      if (!ready || editing()) return false;
      if (!focus?.enabled) return true;
      try {
        const info = await window.hailfreq.invoke("focus:get");
        return !editing() && verifiedFocus(info, focus.allowlistEntries ?? []);
      } catch { return false; }
    });
    const pressed = new Map<string,LoungeAction>();
    const clear = () => { pressed.clear(); keys.cancel(); };
    const focusChanged = () => { if (editing()) clear(); };
    const down = (code:string, key:string | null, e:Event) => {
      if (session.current || !ready || !key || editing() || e.defaultPrevented || pressed.has(code)) return;
      const action = (Object.keys(local) as LoungeAction[]).find(k => local[k] === key);
      if (!action) return;
      if (key === "Space" && (e.target as HTMLElement | null)?.closest?.('button, a, [role=button]')) return;
      e.preventDefault();
      pressed.set(code,action);
      void keys.down(action);
    };
    const up = (code:string) => {
      const action = pressed.get(code);
      if (!action) return;
      pressed.delete(code);
      keys.up(action);
    };
    const keyDown = (e:KeyboardEvent) => down(e.code, captureKey(e), e);
    const keyUp = (e:KeyboardEvent) => {
      up(e.code);
      // Releasing a chord modifier before the main key also ends a hold.
      if (talk.mode === "hold" && /^(Control|Shift|Alt)/.test(e.code)) {
        const mod = e.code.replace(/Left$|Right$/, "").replace("Control", "Ctrl");
        if (localKey.split("+").includes(mod)) {
          for (const [code, action] of pressed) if (action === "talk") up(code);
        }
      }
    };
    const mouseDown = (e:MouseEvent) => {
      if (e.button === 3 || e.button === 4) down(`Mouse${e.button+1}`, `Mouse${e.button+1}`, e);
    };
    const mouseUp = (e:MouseEvent) => up(`Mouse${e.button+1}`);
    const off = window.hailfreq.onLoungeKey(({id, action, direction}) => {
      if (id !== session.current) return;
      if (direction === "lost") {
        clear(); disarm(); c.suspend(true);
        warn("Global shortcuts stopped. Check the binding before re-enabling.");
      } else if (direction === "cancel") {
        clear();
        if (talk.mode === "toggle") void c.release();
      } else if (direction === "up") keys.up(action);
      else if (direction === "down" && ready && labels?.[action] && !editing()) void keys.down(action);
    });
    window.addEventListener("keydown",keyDown);
    window.addEventListener("keyup",keyUp,true);
    window.addEventListener("mousedown",mouseDown,true);
    window.addEventListener("mouseup",mouseUp,true);
    window.addEventListener("blur",clear);
    document.addEventListener("focusin",focusChanged);
    return () => {
      off(); clear();
      window.removeEventListener("keydown",keyDown);
      window.removeEventListener("keyup",keyUp,true);
      window.removeEventListener("mousedown",mouseDown,true);
      window.removeEventListener("mouseup",mouseUp,true);
      window.removeEventListener("blur",clear);
      document.removeEventListener("focusin",focusChanged);
    };
  }, [controller, active, scope, ready, localKey, muteKey, deafenKey, talk, focus, labels]);
  return { labels, pending, toggleGlobal, hasBindings, linux, warning,
    shortcut: labels?.talk || localKey || null };
}
