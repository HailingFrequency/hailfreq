import { useEffect, useMemo, useRef, useState, type ReactNode, useCallback, type Dispatch, type SetStateAction } from "react";
import type { BridgeConfig, FocusedAppPttSettings, ScIntegrationSettings, ServerEntry } from "@shared/types";
import { DeviceBusyError, DeviceError, validateDevice } from "./matrix/deviceStore";
import type { ClientHandle } from "./matrix/client";
import { startClient, changePassword } from "./matrix/client";
import { subscribeToVerificationRequests, availableMethods } from "./matrix/verification";
import type { VerificationMethodChoice } from "./matrix/verification";
import { RoomEvent } from "matrix-js-sdk";
import { conversations, isDirectRoom } from "./matrix/directMessages";
import { privateAlert } from "./components/inboxAlerts";
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import type { IRoomTimelineData } from "matrix-js-sdk/lib/models/event-timeline-set";
import type { PersonalOptions } from "./screens/SettingsMenu";
import { Sidebar } from "./components/Sidebar";
import { EmojiVerification } from "./components/EmojiVerification";
import { QrVerification } from "./components/QrVerification";
import type { QrMode } from "./components/QrVerification";
import { AddServer } from "./screens/AddServer";
import { Login } from "./screens/Login";
import { ApplicationDialog } from "./components/RequestAccess";
import type { Received } from "./matrix/inviteLinks";
import type { Policy } from "./matrix/registration";
import { EncryptionSetup } from "./screens/EncryptionSetup";
import { RestoreFromRecoveryKey } from "./screens/RestoreFromRecoveryKey";
import { Home } from "./screens/Home";
import type { Credentials } from "./matrix/types";
import type { VerificationRequest } from "matrix-js-sdk/lib/crypto-api/verification";
import type { CrewBoardingToastEntry } from "./components/CrewBoardingToast";
import { VoiceEngine } from "./voice/VoiceEngine";
import { ScIntegration } from "./sc/ScIntegration";
import { ShareEngine } from "./share/ShareEngine";
import type { ActiveShareSummary, LocalShareState } from "./share/types";
import { BridgeEngine } from "./bridge/BridgeEngine";
import type { BridgeRunnerStatus } from "./bridge/types";
import { playBridgeChirp } from "./bridge/bridgeChirp";

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

interface ServerInstance {
  invitation?: Received; // Renderer-only; never write a bearer to settings.
  entry: ServerEntry;
  handle?: ClientHandle;
  /**
   * VoiceEngine for this server. Created alongside handle; shared with
   * NetListPanel (passed as a prop) and ScIntegration (stored separately in
   * scIntegrationsRef). Shut down when the server is removed or logged out.
   */
  voiceEngine?: VoiceEngine;
  /**
   * ShareEngine for this server. Created alongside voiceEngine; handles
   * screen-share publish/subscribe across all monitored nets.
   * Shut down when the server is removed or logged out.
   */
  shareEngine?: ShareEngine;
  /**
   * Mirrors ShareEngine's active remote shares into React state so the UI
   * can react to share start/end without polling.
   */
  activeShares: ActiveShareSummary[];
  /**
   * Mirrors the local user's current share state into React state so the
   * SharingStatusBar in Home re-renders reactively when sharing starts/ends.
   */
  localShare: LocalShareState | null;
  screen:
    | { kind: "loading" }
    | { kind: "login" }
    | { kind: "locked"; message: string; busy?: boolean }
    | { kind: "save-failed" }
    | { kind: "encryption-setup"; password: string | null }
    | { kind: "restore-from-recovery" }
    | { kind: "home" };
  /** Non-null when an incoming verification request is waiting to be handled. */
  pendingVerification?: VerificationRequest;
  /**
   * Which verification method the user has chosen.
   * - undefined: not yet chosen (show picker if multiple methods available)
   * - "sas": emoji comparison via EmojiVerification
   * - "qr-show" | "qr-scan": QR code via QrVerification
   */
  chosenVerificationMethod?: VerificationMethodChoice;
  /** Unread message count for this server while it is not the active server. */
  unreadCount: number;
  /**
   * Pending crew-boarding toasts for this server (max 3 at a time).
   * Produced by ScIntegration (Task 11); consumed and dismissed by Home.
   */
  crewBoardingToasts: CrewBoardingToastEntry[];
}

interface AppLevelState {
  servers: Map<string, ServerInstance>;
  /** Empty string when no servers exist. */
  activeServerId: string;
  globalScreen:
    | { kind: "loading" }
    | { kind: "no-servers" }
    | { kind: "active" }
    | { kind: "adding-server" };
  /** The net ID currently being PTT'd on the active server (if any). */
  transmittingNet: string | null;
  /** Global SC Game.log path. Loaded once at boot from settings. */
  scInstallPath?: string;
  /** Global focused-app PTT filter. Loaded once at boot from settings. */
  focusedAppPtt?: FocusedAppPttSettings;
  /** Selected audio input device. Loaded at boot; updated via handleChangeAudioDevices. */
  inputDeviceId?: string;
  /** Selected audio output device. Loaded at boot; updated via handleChangeAudioDevices. */
  outputDeviceId?: string;
  /**
   * Configured net bridges. Loaded at boot from settings; updated via
   * handleSaveBridges. Global (one set of bridges spans all servers).
   */
  bridges: BridgeConfig[];
  /**
   * Live runner statuses from BridgeEngine, keyed by bridge id.
   * Updated reactively as BridgeEngine fires onRunnerStatusChanged events.
   */
  bridgeRunnerStatuses: Map<string, { forward: BridgeRunnerStatus; reverse: BridgeRunnerStatus | null }>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Immutably update a single ServerInstance inside AppLevelState. */
function patchServer(
  state: AppLevelState,
  serverId: string,
  patch: Partial<ServerInstance>,
): AppLevelState {
  const existing = state.servers.get(serverId);
  if (!existing) return state;
  const next = new Map(state.servers);
  next.set(serverId, { ...existing, ...patch });
  return { ...state, servers: next };
}

/**
 * Wire ShareEngine events so remote shares mirror into React state.
 * Extracted to avoid duplicating this block in initServer (boot path) and
 * makeLoginHandler (post-login path).
 */
function wireShareEngineEvents(
  shareEngine: ShareEngine,
  serverId: string,
  setState: Dispatch<SetStateAction<AppLevelState>>,
): void {
  shareEngine.on({
    onShareStarted: (share) => {
      setState((prev) => {
        const existing = prev.servers.get(serverId);
        if (!existing) return prev;
        return patchServer(prev, serverId, {
          activeShares: [
            ...existing.activeShares.filter(
              (s) =>
                !(
                  s.matrixRoomId === share.matrixRoomId &&
                  s.sharerIdentity === share.sharerIdentity
                ),
            ),
            share,
          ],
        });
      });
    },
    onShareEnded: (matrixRoomId, sharerIdentity) => {
      setState((prev) => {
        const existing = prev.servers.get(serverId);
        if (!existing) return prev;
        return patchServer(prev, serverId, {
          activeShares: existing.activeShares.filter(
            (s) =>
              !(s.matrixRoomId === matrixRoomId && s.sharerIdentity === sharerIdentity),
          ),
        });
      });
    },
    onLocalShareStarted: (state) => {
      setState((prev) => patchServer(prev, serverId, { localShare: state }));
    },
    onLocalShareEnded: () => {
      setState((prev) => patchServer(prev, serverId, { localShare: null }));
    },
  });
}

// The protected envelope is authoritative. A failed settings write must not
// strand a saved device mid-setup; a subsequent restore retries stale metadata.
async function cacheIdentity(serverId: string, { userId, lastLoginMethod }: Pick<ServerEntry, "userId" | "lastLoginMethod">) {
  await window.hailfreq.invoke("servers:update", {
    serverId, patch: { userId, lastLoginMethod },
  }).catch(() => undefined);
}

/**
 * Probe stored credentials and start the Matrix client if valid.
 * Never discard the only copy of the storage key on a network or keyring error.
 */
async function initServer(
  entry: ServerEntry,
  audioDevices: { inputDeviceId?: string; outputDeviceId?: string },
): Promise<ServerInstance> {
  const base = { entry, unreadCount: 0, crewBoardingToasts: [], activeShares: [], localShare: null };
  let handle: ClientHandle | undefined;
  try {
    const stored = await window.hailfreq.invoke("tokens:load", { serverId: entry.id });
    if (!stored) return { ...base, screen: { kind: "login" } };
    const lastLoginMethod = stored.lastLoginMethod ?? (stored.userId === entry.userId ? entry.lastLoginMethod : "");
    if (entry.userId !== stored.userId || entry.lastLoginMethod !== lastLoginMethod) {
      base.entry = { ...entry, userId: stored.userId, lastLoginMethod };
      await cacheIdentity(entry.id, base.entry);
    }
    await validateDevice(stored);
    handle = await startClient(stored);
    const voiceEngine = new VoiceEngine(handle.client);
    void voiceEngine.setAudioDevices(audioDevices);
    const shareEngine = new ShareEngine(voiceEngine);
    return { ...base, handle, voiceEngine, shareEngine, screen: { kind: "home" } };
  } catch (err) {
    await handle?.shutdown();
    const message = err instanceof DeviceError ? err.message :
      "Could not open your saved device. Check your connection, unlock your keyring and close any other instance.";
    return { ...base, screen: { kind: "locked", message, busy: err instanceof DeviceBusyError } };
  }
}

// ---------------------------------------------------------------------------
// Root component
// ---------------------------------------------------------------------------

export function AppState() {
  const [messagesSlot, setMessagesSlot] = useState<HTMLDivElement | null>(null);
  const [application, setApplication] = useState<{
    url: string; policy: Policy; invitation?:Received; done: (username?:string) => void;
  }>();
  const [state, setState] = useState<AppLevelState>({
    servers: new Map(),
    activeServerId: "",
    globalScreen: { kind: "loading" },
    transmittingNet: null,
    bridges: [],
    bridgeRunnerStatuses: new Map(),
  });

  /**
   * Ref that always holds the latest AppLevelState. Used by closures that are
   * created once on mount (e.g., BridgeEngine's getRoom callback) but need to
   * read current values as state changes over time.
   */
  const stateRef = useRef(state);
  stateRef.current = state;

  // Retain ownership across the gap between setState and the render that
  // exposes a new or restored handle. Removal claims the pending result synchronously.
  const deviceTasks = useRef(new Map<string, Promise<ServerInstance> | "removing">());
  const mounted = useRef(false);

  /**
   * Single global BridgeEngine instance (bridges span servers, not per-server).
   * Created once on mount; shut down on unmount.
   */
  const bridgeEngineRef = useRef<BridgeEngine | null>(null);

  // Boot: load settings, initialise one ServerInstance per configured server.
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    function stop(srv: ServerInstance) {
      srv.shareEngine?.shutdown();
      void srv.voiceEngine?.shutdown().catch(() => undefined);
      void srv.handle?.shutdown().catch(() => undefined);
    }

    void (async () => {
      const settings = await window.hailfreq.invoke("settings:get");
      if (cancelled) return;

      const audioDevices = {
        inputDeviceId: settings.inputDeviceId,
        outputDeviceId: settings.outputDeviceId,
      };
      const servers = new Map<string, ServerInstance>();
      for (const entry of settings.servers) {
        const instance = await initServer(entry, audioDevices);
        if (cancelled) {
          servers.forEach(stop);
          stop(instance);
          return;
        }
        // Wire ShareEngine events so active shares mirror into React state.
        // setState is stable across renders; the closures capture entry.id once.
        if (instance.shareEngine) {
          wireShareEngineEvents(instance.shareEngine, entry.id, setState);
        }
        servers.set(entry.id, instance);
      }

      const activeServerId =
        settings.activeServerId || settings.servers[0]?.id || "";

      const globalScreen: AppLevelState["globalScreen"] =
        settings.servers.length === 0 ? { kind: "no-servers" } : { kind: "active" };

      setState({ servers, activeServerId, globalScreen, transmittingNet: null, scInstallPath: settings.scInstallPath, focusedAppPtt: settings.focusedAppPtt, inputDeviceId: settings.inputDeviceId, outputDeviceId: settings.outputDeviceId, bridges: settings.bridges ?? [], bridgeRunnerStatuses: new Map() });
    })();

    // Best-effort shutdown of all resources when the component unmounts.
    return () => {
      cancelled = true;
      mounted.current = false;
      for (const [id, srv] of stateRef.current.servers) {
        const task = deviceTasks.current.get(id);
        if (task === "removing") continue; // Removal already owns teardown.
        if (task && !srv.handle) void task.then(stop).catch(() => undefined);
        else stop(srv);
      }
      deviceTasks.current.clear();
    };
  }, []);

  useEffect(() => {
    for (const [id, task] of deviceTasks.current) {
      if (task === "removing" ? !state.servers.has(id) : state.servers.get(id)?.handle) {
        deviceTasks.current.delete(id);
      }
    }
  }, [state.servers]);

  // -------------------------------------------------------------------------
  // BridgeEngine lifecycle
  // -------------------------------------------------------------------------

  /**
   * Create the single global BridgeEngine on mount; wire status events into
   * React state; shut down on unmount. The getRoom closure reads from stateRef
   * so it always sees the current servers map even though it is created once.
   */
  useEffect(() => {
    const engine = new BridgeEngine({
      getRoom: (serverId, matrixRoomId) => {
        const instance = stateRef.current.servers.get(serverId);
        return instance?.voiceEngine?.getLiveKitRoom(matrixRoomId) ?? null;
      },
      // playBridgeChirp: target room args are ignored by the current Web Audio
      // implementation — the chirp plays on the local audio output regardless.
      playBridgeChirp: (_targetServerId, _targetMatrixRoomId) => {
        playBridgeChirp();
      },
    });

    engine.on({
      onRunnerStatusChanged: (summary) => {
        setState((prev) => {
          const map = new Map(prev.bridgeRunnerStatuses);
          const cur = map.get(summary.bridgeId) ?? {
            forward: "stopped" as BridgeRunnerStatus,
            reverse: null,
          };
          const updated =
            summary.direction === "forward"
              ? { ...cur, forward: summary.status }
              : { ...cur, reverse: summary.status };
          map.set(summary.bridgeId, updated);
          return { ...prev, bridgeRunnerStatuses: map };
        });
      },
    });

    bridgeEngineRef.current = engine;

    return () => {
      void engine.shutdown();
      bridgeEngineRef.current = null;
    };
  }, []);

  /**
   * Sync bridge configs to the engine whenever state.bridges changes.
   * setConfigs is idempotent — it diffs against the current active set.
   */
  useEffect(() => {
    void bridgeEngineRef.current?.setConfigs(state.bridges);
  }, [state.bridges]);

  // -------------------------------------------------------------------------
  // Per-server verification subscriptions
  // -------------------------------------------------------------------------

  /**
   * Derive a stable list of [serverId, MatrixClient] pairs for signed-in servers.
   * Keying the effect on this avoids re-subscribing on every unrelated state change —
   * the effect only re-runs when the set of signed-in clients actually changes.
   */
  const signedInClients = useMemo(
    () =>
      Array.from(state.servers.entries())
        .filter(([, instance]) => instance.handle != null)
        .map(([serverId, instance]) => [serverId, instance.handle!.client] as const),
    // We intentionally depend only on the Map reference itself; a new Map is
    // created by patchServer / immutable helpers whenever the set of clients
    // changes (login, logout, server add/remove), so this is safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.servers],
  );

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    for (const [serverId, client] of signedInClients) {
      const unsub = subscribeToVerificationRequests(client, (request) => {
        // Use functional setState to avoid stale closures — always operate on
        // the latest state snapshot, not the one captured at subscription time.
        setState((prev) => {
          const existing = prev.servers.get(serverId);
          if (!existing) return prev;
          const next = new Map(prev.servers);
          next.set(serverId, { ...existing, pendingVerification: request });
          return {
            ...prev,
            servers: next,
            // Auto-switch the active view to the server receiving the request
            activeServerId: serverId,
            globalScreen: { kind: "active" },
          };
        });
      });
      unsubs.push(unsub);
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [signedInClients]);

  // -------------------------------------------------------------------------
  // Per-server unread badge subscriptions + OS notifications
  // -------------------------------------------------------------------------

  // Per-server notification debounce: track last-notified timestamp per server
  const lastNotifiedRef = useRef<Map<string, number>>(new Map());
  const NOTIFY_DEBOUNCE_MS = 5000;

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    for (const [serverId, client] of signedInClients) {
      const localUserId = client.getUserId();

      const handler = (
        event: MatrixEvent,
        _room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        _removed: boolean,
        data: IRoomTimelineData,
      ): void => {
        // Only count live, forward events (not history pagination)
        if (toStartOfTimeline) return;
        if (!data.liveEvent) return;

        const eventType = event.getType();
        if (eventType !== "m.room.message" && eventType !== "m.room.encrypted") return;

        // Skip messages sent by the local user
        if (localUserId && event.getSender() === localUserId) return;
        if (_removed || !_room) return;
        const isPrivate = isDirectRoom(client, _room);
        if (isPrivate && !privateAlert(
          conversations(client).find(t => t.id === _room.roomId), event.getSender(), event.getWireType(),
        )) return;

        setState((prev) => {
          // Increment unread if this server is not active
          if (prev.activeServerId !== serverId) {
            const existing = prev.servers.get(serverId);
            if (!existing) return prev;
            const next = new Map(prev.servers);
            next.set(serverId, { ...existing, unreadCount: existing.unreadCount + 1 });
            return { ...prev, servers: next };
          }
          return prev;
        });

        // OS notification: fire when this server is not active OR window not focused,
        // gated on per-server notificationsEnabled and debounce.
        setState((prev) => {
          const existing = prev.servers.get(serverId);
          if (!existing) return prev;

          // Per-server notifications toggle (default true)
          const notifEnabled = existing.entry.notificationsEnabled ?? true;
          if (!notifEnabled) return prev;

          // Only notify if server is not active or window not focused
          const isActiveServer = prev.activeServerId === serverId;
          const windowFocused = document.hasFocus();
          if (isActiveServer && windowFocused) return prev;

          // Debounce: cap at 1 notification per server per 5 seconds
          const now = Date.now();
          const lastTime = lastNotifiedRef.current.get(serverId) ?? 0;
          if (now - lastTime < NOTIFY_DEBOUNCE_MS) return prev;
          lastNotifiedRef.current.set(serverId, now);

          const serverLabel = existing.entry.label || existing.entry.serverUrl;
          void window.hailfreq
            .invoke("notify:show", { title: serverLabel, body: isPrivate ? "New private message" : "New message", serverId })
            .catch((err: unknown) => {
              console.error("notify:show failed:", err);
            });

          return prev;
        });
      };

      client.on(RoomEvent.Timeline, handler);
      unsubs.push(() => client.off(RoomEvent.Timeline, handler));
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [signedInClients]);

  // -------------------------------------------------------------------------
  // Per-server ScIntegration lifecycle
  // -------------------------------------------------------------------------

  /**
   * Ref Map of live ScIntegration instances, keyed by serverId.
   * Not React state — mutations here don't trigger re-renders.
   */
  const scIntegrationsRef = useRef<Map<string, ScIntegration>>(new Map());

  /**
   * Derive a stable list of signed-in clients that also have a VoiceEngine.
   * Only servers with both handle and voiceEngine are eligible for ScIntegration.
   * ShareEngine is included (optional) so ScIntegration can attach/detach rooms.
   */
  const signedInWithEngine = useMemo(
    () =>
      Array.from(state.servers.entries())
        .filter(([, instance]) => instance.handle != null && instance.voiceEngine != null)
        .map(
          ([serverId, instance]) =>
            [
              serverId,
              instance.handle!.client,
              instance.voiceEngine!,
              instance.entry,
              instance.shareEngine,
            ] as const,
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.servers],
  );

  // Subscribe to sc:tailerReplaced to stop any ScIntegration whose path is no
  // longer being watched. When the tailer is replaced, all integrations except
  // those whose configured path matches newPath are stopped synchronously so
  // they don't receive stale log lines from the old watcher.
  useEffect(() => {
    const unsub = window.hailfreq.onScTailerReplaced(({ newPath }) => {
      const integrations = scIntegrationsRef.current;
      for (const [serverId, integration] of integrations) {
        // Find the server entry's configured scInstallPath to compare
        // We can't easily access per-server scInstallPath here, so we use the
        // simplest safe strategy: stop all integrations; the SC lifecycle effect
        // will restart the correct one when state next updates.
        // (The newPath parameter is available for future per-server path logic.)
        void integration.stop().catch((err: unknown) => {
          console.error("[AppState] ScIntegration stop (tailerReplaced) failed for %s:", serverId, err);
        });
        integrations.delete(serverId);
      }
      // Suppress unused-variable warning for newPath — retained for future use
      void newPath;
    });
    return unsub;
  }, []);

  useEffect(() => {
    const scPath = state.scInstallPath;
    const integrations = scIntegrationsRef.current;

    // Determine which servers should have an active ScIntegration
    const desired = new Set<string>();
    for (const [serverId, , , entry] of signedInWithEngine) {
      if (entry.scIntegration?.enabled && scPath) {
        desired.add(serverId);
      }
    }

    // Stop and remove integrations for servers no longer eligible
    for (const [serverId, integration] of integrations) {
      if (!desired.has(serverId)) {
        void integration.stop().catch((err: unknown) => {
          console.error("[AppState] ScIntegration stop failed for %s:", serverId, err);
        });
        integrations.delete(serverId);
      }
    }

    // Start new integrations or update existing ones
    for (const [serverId, client, engine, entry, shareEngine] of signedInWithEngine) {
      if (!desired.has(serverId)) continue;

      const existing = integrations.get(serverId);
      if (existing) {
        // Update the server entry in-memory (e.g. allowlist changed)
        existing.setServerEntry(entry);
      } else {
        // Instantiate a new ScIntegration for this server
        const integration = new ScIntegration(client, engine, entry, shareEngine);

        integration.on({
          onCrewBoarded: (info) => {
            setState((prev) => {
              const srv = prev.servers.get(serverId);
              if (!srv) return prev;
              const newToast: CrewBoardingToastEntry = {
                id: crypto.randomUUID(),
                rsiHandle: info.rsiHandle,
                matrixUserId: info.matrixUserId,
                shipNetRoomId: info.shipNetRoomId,
                shipType: info.shipType,
                expiresAt: Date.now() + 30_000,
              };
              // Enforce max-3: drop oldest (first element) if already at cap
              const existing = srv.crewBoardingToasts;
              const next =
                existing.length >= 3
                  ? [...existing.slice(1), newToast]
                  : [...existing, newToast];
              return patchServer(prev, serverId, { crewBoardingToasts: next });
            });
          },
          onShipNetCreated: (matrixRoomId) => {
            console.log(`[AppState] ship-net created: ${matrixRoomId} (server: ${serverId})`);
          },
          onShipNetClosed: (matrixRoomId) => {
            console.log(`[AppState] ship-net closed: ${matrixRoomId} (server: ${serverId})`);
          },
        });

        integrations.set(serverId, integration);

        // Start the watcher; catch errors so a bad path doesn't crash the app
        void integration.start(scPath!).catch((err: unknown) => {
          console.error(
            "[AppState] ScIntegration.start failed for %s (path: %s):",
            serverId,
            scPath,
            err,
          );
          integrations.delete(serverId);
        });
      }
    }

    // Cleanup: stop all integrations when this effect tears down
    return () => {
      for (const [serverId, integration] of integrations) {
        void integration.stop().catch((err: unknown) => {
          console.error("[AppState] ScIntegration stop (cleanup) failed for %s:", serverId, err);
        });
      }
      integrations.clear();
    };
    // Re-run when signed-in servers, their entries, or the SC path changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedInWithEngine, state.scInstallPath]);

  /**
   * Notify BridgeEngine when the set of available LiveKit rooms may have changed
   * (servers added/removed, sign-in/out, monitored nets change). The engine will
   * attempt to start any enabled bridges whose rooms are now available.
   */
  // signedInWithEngine is derived from state.servers, which gets a new Map
  // reference whenever NetListPanel patches a server (e.g., on monitor/unmonitor
  // toggle). That propagates here and re-fires refresh. Fragile because future
  // servers:update patches that don't touch state.servers would skip this path.
  useEffect(() => {
    void bridgeEngineRef.current?.refreshRoomAvailability();
    // signedInWithEngine changes whenever servers/handles/voiceEngines change;
    // that covers login, logout, server add/remove, and monitored-net changes
    // (VoiceEngine only creates a Room when a net is monitored).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedInWithEngine]);

  // -------------------------------------------------------------------------
  // Callbacks
  // -------------------------------------------------------------------------

  /** Called by AddServer screen after a new ServerEntry has been persisted. */
  const handleServerAdded = useCallback(async (entry: ServerEntry, invitation?: Received) => {
    const instance = await initServer(entry, {
      inputDeviceId: stateRef.current.inputDeviceId,
      outputDeviceId: stateRef.current.outputDeviceId,
    });
    setState((s) => ({
      ...s,
      servers: new Map(s.servers).set(entry.id, {...instance,invitation}),
      activeServerId: entry.id,
      globalScreen: { kind: "active" },
    }));
  }, []);

  const handleSelectServer = useCallback((id: string) => {
    // Fire-and-forget: persist the active server so it survives relaunch.
    void window.hailfreq.invoke("servers:setActive", { serverId: id }).catch((err: unknown) => {
      console.error("servers:setActive failed:", err);
    });
    setState((s) => {
      const existing = s.servers.get(id);
      const servers =
        existing && existing.unreadCount !== 0
          ? new Map(s.servers).set(id, { ...existing, unreadCount: 0 })
          : s.servers;
      return { ...s, servers, activeServerId: id, globalScreen: { kind: "active" } };
    });
  }, []);

  // Subscribe to notify:clicked to switch active server when notification is clicked
  useEffect(() => {
    const unsub = window.hailfreq.onNotifyClicked((payload: { serverId?: string }) => {
      if (!payload.serverId) return;
      handleSelectServer(payload.serverId);
    });
    return unsub;
  }, [handleSelectServer]);

  const handleAddClicked = useCallback(() => {
    setState((s) => ({ ...s, globalScreen: { kind: "adding-server" } }));
  }, []);

  const handleCancelAdd = useCallback(() => {
    setState((s) => ({ ...s, globalScreen: { kind: "active" } }));
  }, []);

  /**
   * onLoggedIn: owns token + server-metadata persistence (option b from the plan).
   * Login.tsx just calls this with raw creds; AppState handles IPC side effects.
   */
  const makeLoginHandler = useCallback(
    (serverId: string) =>
      async (creds: Credentials, password: string | null) => {
        const current = stateRef.current.servers.get(serverId);
        if (!mounted.current || current?.screen.kind !== "login" || deviceTasks.current.has(serverId)) return;
        const lastLoginMethod = password !== null ? "local" : "citizenid";
        const login = startClient(creds, async credentials => {
          await window.hailfreq.invoke("tokens:save", {
            serverId, credentials: { ...credentials, setupPending: true, lastLoginMethod },
          });
          await cacheIdentity(serverId, { userId: credentials.userId, lastLoginMethod });
        }).then(async handle => {
          // Teardown can take ownership while the keyring or Matrix is busy.
          if (!mounted.current || deviceTasks.current.get(serverId) === "removing") {
            return { ...current, handle };
          }
          let voiceEngine: VoiceEngine | undefined;
          try {
            voiceEngine = new VoiceEngine(handle.client);
            void voiceEngine.setAudioDevices({
              inputDeviceId: stateRef.current.inputDeviceId,
              outputDeviceId: stateRef.current.outputDeviceId,
            });
            const shareEngine = new ShareEngine(voiceEngine);
            wireShareEngineEvents(shareEngine, serverId, setState);
            return { ...current, handle, voiceEngine, shareEngine };
          } catch (error) {
            await voiceEngine?.shutdown().catch(() => undefined);
            await handle.shutdown();
            throw error;
          }
        });
        deviceTasks.current.set(serverId, login);
        const { handle, voiceEngine, shareEngine } = await login.catch(error => {
          if (deviceTasks.current.get(serverId) === login) deviceTasks.current.delete(serverId);
          throw error;
        });
        if (deviceTasks.current.get(serverId) !== login) return;

        setState((s) =>
          patchServer(s, serverId, {
            handle,
            voiceEngine,
            shareEngine,
            activeShares: [],
            localShare: null,
            entry: {
              ...(s.servers.get(serverId)?.entry ?? current.entry),
              userId: creds.userId,
              lastLoginMethod,
            },
            screen: { kind: "encryption-setup", password },
          }),
        );
      },
    [],
  );

  const makeEncryptionDoneHandler = useCallback(
    (serverId: string, handle?: ClientHandle) => async () => {
      const current = () => handle && stateRef.current.servers.get(serverId)?.handle === handle;
      if (!handle || !current()) return;
      try {
        const record = await window.hailfreq.invoke("tokens:load", { serverId });
        if (!current()) return;
        if (!record?.localDevice || record.deviceId !== handle.client.getDeviceId() ||
            record.userId !== handle.client.getUserId()) throw Error("Device changed");
        await window.hailfreq.invoke("tokens:save", {
          serverId, credentials: { ...record, setupPending: false },
        });
        if (current()) setState(s => patchServer(s, serverId, { screen: { kind: "home" } }));
      } catch {
        if (current()) setState(s => patchServer(s, serverId, { screen: { kind: "save-failed" } }));
      }
    },
    [],
  );

  const makeNeedsExistingRecoveryHandler = useCallback(
    (serverId: string) => () => {
      setState((s) =>
        patchServer(s, serverId, { screen: { kind: "restore-from-recovery" } }),
      );
    },
    [],
  );

  const makeVerificationDoneHandler = useCallback(
    (serverId: string) => (_verified?: boolean) => {
      setState((s) =>
        patchServer(s, serverId, {
          pendingVerification: undefined,
          chosenVerificationMethod: undefined,
        }),
      );
    },
    [],
  );

  const makeVerificationMethodChosenHandler = useCallback(
    (serverId: string) => (method: VerificationMethodChoice) => {
      setState((s) => patchServer(s, serverId, { chosenVerificationMethod: method }));
    },
    [],
  );

  const makeLogoutHandler = useCallback(
    (
      serverId: string,
      handle: ClientHandle | undefined,
      voiceEngine: VoiceEngine | undefined,
      shareEngine: ShareEngine | undefined,
    ) =>
      async () => {
        shareEngine?.shutdown();
        await voiceEngine?.shutdown().catch(() => undefined);
        await handle?.shutdown(true);
        await window.hailfreq.invoke("tokens:clear", { serverId });
        await window.hailfreq.invoke("servers:update", {
          serverId,
          patch: { userId: "", lastLoginMethod: "" },
        });
        setState((s) =>
          patchServer(s, serverId, {
            invitation: undefined,
            handle: undefined,
            voiceEngine: undefined,
            shareEngine: undefined,
            activeShares: [],
            localShare: null,
            entry: {
              ...s.servers.get(serverId)!.entry,
              userId: "",
              lastLoginMethod: "",
            },
            screen: { kind: "login" },
          }),
        );
      },
    [],
  );

  const handleRemoveServer = useCallback(
    async (serverId: string) => {
      const current = stateRef.current.servers.get(serverId);
      const pending = deviceTasks.current.get(serverId);
      if (!current || pending === "removing") return;
      deviceTasks.current.set(serverId, "removing");

      // Stop the SC integration first (creation order: handle → engine → integration;
      // teardown order: integration → engine → handle).
      const scIntegration = scIntegrationsRef.current.get(serverId);
      if (scIntegration) {
        void scIntegration.stop().catch((err) => {
          console.error("[ScIntegration] stop on server removal failed:", err);
        });
        scIntegrationsRef.current.delete(serverId);
      }

      // Teardown order (reverse of creation): shareEngine → voiceEngine → handle
      try {
        // A rejected login owns its startup cleanup, not removal of the server.
        const instance = pending ? await pending.catch(() => current) : current;
        instance.shareEngine?.shutdown();
        await instance.voiceEngine?.shutdown().catch(() => undefined);
        await instance.handle?.shutdown(true);
        await window.hailfreq.invoke("tokens:clear", { serverId });
        await window.hailfreq.invoke("servers:remove", { serverId });
      } catch (error) {
        deviceTasks.current.delete(serverId);
        if (pending) setState(s => patchServer(s, serverId, {
          handle: undefined, voiceEngine: undefined, shareEngine: undefined,
          screen: { kind: "locked", message: "Could not remove this server. Retry when available." },
        }));
        throw error;
      }

      // Update local state: remove server from map
      setState((s) => {
        const next = new Map(s.servers);
        next.delete(serverId);

        // Reassign activeServerId if we just removed the active server
        let newActiveId = s.activeServerId;
        if (s.activeServerId === serverId) {
          const remaining = Array.from(next.values());
          newActiveId = remaining[0]?.entry.id ?? "";
        }

        // Transition to no-servers if the map is now empty
        const newGlobalScreen: AppLevelState["globalScreen"] =
          next.size === 0 ? { kind: "no-servers" } : { kind: "active" };

        return {
          ...s,
          servers: next,
          activeServerId: newActiveId,
          globalScreen: newGlobalScreen,
        };
      });
    },
    [],
  );

  const handleRenameServer = useCallback(
    async (serverId: string, newLabel: string) => {
      const instance = state.servers.get(serverId);
      if (!instance) return;

      // Update persistent store via IPC
      await window.hailfreq.invoke("servers:update", {
        serverId,
        patch: { label: newLabel },
      });

      // Update local state
      setState((s) =>
        patchServer(s, serverId, {
          entry: {
            ...s.servers.get(serverId)!.entry,
            label: newLabel,
          },
        }),
      );
    },
    [state.servers],
  );

  const handleTransmittingChange = useCallback((net: string | null) => {
    setState((s) => ({ ...s, transmittingNet: net }));
  }, []);

  /**
   * Dismiss a single crew-boarding toast by id for a given server.
   * Called by Home when the user picks Invite / Always-invite / Ignore,
   * or when the auto-dismiss timer fires.
   */
  const makeDismissCrewBoardingToast = useCallback(
    (serverId: string) => (toastId: string) => {
      setState((s) => {
        const existing = s.servers.get(serverId);
        if (!existing) return s;
        return patchServer(s, serverId, {
          crewBoardingToasts: existing.crewBoardingToasts.filter((t) => t.id !== toastId),
        });
      });
    },
    [],
  );

  /**
   * Add an RSI handle to a server's SC integration allowlist.
   * - Persists via IPC (servers:update)
   * - Patches local React state (for consistency)
   * - Updates the live ScIntegration instance immediately (no render cycle needed)
   */
  const makeAddToAllowlist = useCallback(
    (serverId: string) => async (rsiHandle: string): Promise<void> => {
      const trimmed = rsiHandle.trim();
      if (!trimmed) throw new Error("Empty handle");

      const instance = state.servers.get(serverId);
      if (!instance) throw new Error("Server not found");

      const current = instance.entry.scIntegration ?? {
        enabled: false,
        autoInviteAllowlist: [],
        autoCloseOnDestruction: true,
      };

      // Case-insensitive dedupe — no-op if already present
      const alreadyPresent = current.autoInviteAllowlist.some(
        (h) => h.toLowerCase() === trimmed.toLowerCase(),
      );
      if (alreadyPresent) return;

      const updatedIntegration = {
        ...current,
        autoInviteAllowlist: [...current.autoInviteAllowlist, trimmed],
      };
      const updatedEntry: ServerEntry = {
        ...instance.entry,
        scIntegration: updatedIntegration,
      };

      // Persist FIRST — if this throws, neither state nor live instance is mutated
      await window.hailfreq.invoke("servers:update", {
        serverId,
        patch: { scIntegration: updatedIntegration },
      });

      // Now safe to update live instance and React state
      scIntegrationsRef.current.get(serverId)?.setServerEntry(updatedEntry);
      setState((prev) => patchServer(prev, serverId, { entry: updatedEntry }));
    },
    [state.servers],
  );

  const handleReorder = useCallback((orderedIds: string[]) => {
    // Persist new order to store
    void window.hailfreq.invoke("servers:reorder", { orderedIds }).catch((err: unknown) => {
      console.error("servers:reorder failed:", err);
    });
    // Update local state: rebuild Map in the new order
    setState((s) => {
      const next = new Map<string, ServerInstance>();
      for (const id of orderedIds) {
        const instance = s.servers.get(id);
        if (instance) next.set(id, instance);
      }
      // Append any servers not in orderedIds (safety net)
      for (const [id, instance] of s.servers) {
        if (!next.has(id)) next.set(id, instance);
      }
      return { ...s, servers: next };
    });
  }, []);

  const handleToggleNotifications = useCallback(
    async (serverId: string, enabled: boolean) => {
      await window.hailfreq.invoke("servers:update", {
        serverId,
        patch: { notificationsEnabled: enabled },
      });
      setState((s) => {
        const existing = s.servers.get(serverId);
        if (!existing) return s;
        return patchServer(s, serverId, {
          entry: { ...existing.entry, notificationsEnabled: enabled },
        });
      });
    },
    [],
  );

  /**
   * Save the global focused-app PTT filter settings.
   * Called by the FocusedAppPttSettings panel via Sidebar.
   */
  const handleSaveFocusedAppPtt = useCallback(
    async (value: FocusedAppPttSettings): Promise<void> => {
      await window.hailfreq.invoke("settings:setFocusedAppPtt", { focusedAppPtt: value });
      setState((prev) => ({ ...prev, focusedAppPtt: value }));
    },
    [],
  );

  /**
   * Save the global audio device selection. Persists to settings, updates React
   * state, and live-applies to every active VoiceEngine.
   */
  const handleChangeAudioDevices = useCallback(
    async (devices: { inputDeviceId?: string; outputDeviceId?: string }): Promise<void> => {
      await window.hailfreq.invoke("settings:setAudioDevices", devices);
      setState((prev) => ({ ...prev, inputDeviceId: devices.inputDeviceId, outputDeviceId: devices.outputDeviceId }));
      for (const [, , engine] of signedInWithEngine) {
        void engine.setAudioDevices(devices);
      }
    },
    [signedInWithEngine],
  );

  /**
   * Save the global Game.log path from ⚙ Settings → Star Citizen. Persists to
   * settings then updates state; the existing watcher effect (keyed on
   * state.scInstallPath) starts/stops/replaces the tailer automatically.
   */
  const handleChangeScInstallPath = useCallback(
    async (path: string | undefined): Promise<void> => {
      await window.hailfreq.invoke("settings:setScInstallPath", { path });
      setState((prev) => ({ ...prev, scInstallPath: path }));
    },
    [],
  );

  /**
   * Save the global bridge configuration. Called by the AdminBoard (Task 9)
   * when the user adds, edits, enables/disables, or removes a bridge.
   * Persists to settings then syncs into React state (which triggers the
   * bridges→setConfigs effect automatically).
   *
   * NOTE: wired to AdminBoard in Task 9. Exposed on window under test flag so
   * noUnusedLocals does not reject it before Task 9 wires it into the render tree.
   */
  const handleSaveBridges = useCallback(
    async (bridges: BridgeConfig[]): Promise<void> => {
      await window.hailfreq.invoke("settings:setBridges", { bridges });
      setState((prev) => ({ ...prev, bridges }));
    },
    [],
  );

  /**
   * Save per-server SC integration settings. Called by the ScIntegrationSettings
   * panel via Sidebar. The global Game.log path is now managed separately in
   * ⚙ Settings → Star Citizen (handleChangeScInstallPath).
   */
  const handleSaveScIntegration = useCallback(
    async (serverId: string, patch: { scIntegration: ScIntegrationSettings }) => {
      await window.hailfreq.invoke("servers:update", {
        serverId,
        patch: { scIntegration: patch.scIntegration },
      });
      setState((s) => {
        const existing = s.servers.get(serverId);
        if (!existing) return s;
        return patchServer(s, serverId, {
          entry: { ...existing.entry, scIntegration: patch.scIntegration },
        });
      });
    },
    [],
  );

  const handleChangePassword = useCallback(
    async (serverId: string, currentPassword: string, newPassword: string): Promise<void> => {
      const client = stateRef.current.servers.get(serverId)?.handle?.client;
      if (!client) throw new Error("Not signed in to this server");
      await changePassword(client, currentPassword, newPassword);
    },
    [],
  );

  const enabledServerNames = useMemo(
    () =>
      Array.from(state.servers.values())
        .filter((s) => s.entry.scIntegration?.enabled)
        .map((s) => s.entry.label),
    [state.servers],
  );

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const { globalScreen } = state;

  if (globalScreen.kind === "loading") {
    return <Centered>Loading…</Centered>;
  }

  if (globalScreen.kind === "no-servers") {
    return (
      <AddServer
        onAdded={handleServerAdded}
        cancellable={false}
      />
    );
  }

  // "active" | "adding-server" — sidebar is always visible here
  const activeInstance = state.servers.get(state.activeServerId);

  /**
   * Build the servers map for the BridgeEditor endpoint selectors.
   * Only includes servers that are signed in (have a handle + client).
   * Derived inline (not memoized) since it re-renders whenever state.servers changes.
   */
  const serversForEditor = new Map(
    Array.from(state.servers.entries())
      .filter(([, inst]) => inst.handle != null)
      .map(([id, inst]) => [
        id,
        {
          label: inst.entry.label || inst.entry.serverUrl,
          client: inst.handle!.client,
        },
      ]),
  );

  const personalOptions: PersonalOptions = {
    onSaveFocusedAppPtt: handleSaveFocusedAppPtt,
    scInstallPath: state.scInstallPath,
    focusedAppPtt: state.focusedAppPtt,
    inputDeviceId: state.inputDeviceId,
    outputDeviceId: state.outputDeviceId,
    onChangeAudioDevices: handleChangeAudioDevices,
    enabledServerNames,
    onChangeScInstallPath: handleChangeScInstallPath,
  };
  return (
    <div className="hf-root flex h-full">
      {application && <ApplicationDialog invitation={application.invitation} url={application.url} policy={application.policy}
        back={(name) => { setApplication(undefined); application.done(name); }} />}
      <Sidebar
        messagesRef={setMessagesSlot}
        servers={Array.from(state.servers.values()).map((s) => ({
          entry: s.entry,
          unreadCount: s.unreadCount,
          transmitting: state.activeServerId === s.entry.id && state.transmittingNet !== null,
        }))}
        activeServerId={state.activeServerId}
        onSelect={handleSelectServer}
        onAddClicked={handleAddClicked}
        onRemoveServer={handleRemoveServer}
        onRenameServer={handleRenameServer}
        onToggleNotifications={handleToggleNotifications}
        onSaveScIntegration={handleSaveScIntegration}
        {...personalOptions}
        onReorder={handleReorder}
        onChangePassword={handleChangePassword}
      />
      <div className="flex-1 overflow-hidden">
        {globalScreen.kind === "adding-server" ? (
          <AddServer
            onAdded={handleServerAdded}
            onCancel={handleCancelAdd}
            cancellable={true}
          />
        ) : activeInstance ? (
          <ActiveServerView
            personalOptions={personalOptions}
            messagesSlot={messagesSlot}
            clearInvite={()=>setState(s=>patchServer(s,activeInstance.entry.id,{invitation:undefined}))}
            rememberInvite={(invitation)=>setState(s=>patchServer(s,activeInstance.entry.id,{invitation}))}
            onRequest={(policy,done,invitation) => {
              const {id,serverUrl}=activeInstance.entry;
              setApplication({url:serverUrl,policy,invitation,done});
              if(invitation)setState(s=>patchServer(s,id,{invitation:undefined}));
            }}
            instance={activeInstance}
            onUnlock={async (replace) => {
              const { entry } = activeInstance;
              const screen = stateRef.current.servers.get(entry.id)?.screen;
              if (deviceTasks.current.has(entry.id) || screen?.kind !== "locked" || (replace && screen.busy)) return;
              if (replace) {
                setState(s => patchServer(s, entry.id, { screen: { kind: "login" } }));
                return;
              }
              setState(s => patchServer(s, entry.id, { screen: { kind: "loading" } }));
              const retry = initServer(entry, stateRef.current);
              deviceTasks.current.set(entry.id, retry);
              const next = await retry;
              if (deviceTasks.current.get(entry.id) !== retry) return;
              if (!next.handle) deviceTasks.current.delete(entry.id);
              if (next.shareEngine) wireShareEngineEvents(next.shareEngine, entry.id, setState);
              setState(s => patchServer(s, entry.id, {
                ...next,
                entry: {
                  ...(s.servers.get(entry.id)?.entry ?? entry),
                  userId: next.entry.userId,
                  lastLoginMethod: next.entry.lastLoginMethod,
                },
              }));
            }}
            onLoggedIn={makeLoginHandler(activeInstance.entry.id)}
            onEncryptionDone={makeEncryptionDoneHandler(activeInstance.entry.id, activeInstance.handle)}
            onNeedsExistingRecovery={makeNeedsExistingRecoveryHandler(activeInstance.entry.id)}
            onRestored={makeEncryptionDoneHandler(activeInstance.entry.id, activeInstance.handle)}
            onLogout={makeLogoutHandler(activeInstance.entry.id, activeInstance.handle, activeInstance.voiceEngine, activeInstance.shareEngine)}
            onVerificationDone={makeVerificationDoneHandler(activeInstance.entry.id)}
            onVerificationMethodChosen={makeVerificationMethodChosenHandler(activeInstance.entry.id)}
            onTransmittingChange={handleTransmittingChange}
            onDismissCrewBoardingToast={makeDismissCrewBoardingToast(activeInstance.entry.id)}
            onAddToAllowlist={makeAddToAllowlist(activeInstance.entry.id)}
            focusedAppPtt={state.focusedAppPtt}
            bridges={state.bridges}
            bridgeRunnerStatuses={state.bridgeRunnerStatuses}
            onSaveBridges={handleSaveBridges}
            serversForEditor={serversForEditor}
          />
        ) : (
          <Centered>No server selected.</Centered>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-server screen router
// ---------------------------------------------------------------------------

interface ActiveServerViewProps {
  personalOptions: PersonalOptions;
  messagesSlot: HTMLDivElement | null;
  clearInvite:()=>void;
  rememberInvite:(value:Received)=>void;
  onRequest: (policy:Policy, done:(name?:string)=>void,invitation?:Received)=>void;
  onUnlock: (replace: boolean) => Promise<void>;
  instance: ServerInstance;
  onLoggedIn: (creds: Credentials, password: string | null) => Promise<void>;
  onEncryptionDone: () => void;
  onNeedsExistingRecovery: () => void;
  onRestored: () => void;
  onLogout: () => Promise<void>;
  onVerificationDone: (verified?: boolean) => void;
  onVerificationMethodChosen: (method: VerificationMethodChoice) => void;
  onTransmittingChange: (net: string | null) => void;
  onDismissCrewBoardingToast: (toastId: string) => void;
  onAddToAllowlist: (rsiHandle: string) => Promise<void>;
  focusedAppPtt?: FocusedAppPttSettings;
  bridges: BridgeConfig[];
  bridgeRunnerStatuses: Map<string, { forward: BridgeRunnerStatus; reverse: BridgeRunnerStatus | null }>;
  onSaveBridges: (bridges: BridgeConfig[]) => Promise<void>;
  /** All signed-in servers for the BridgeEditor endpoint selectors. */
  serversForEditor: Map<string, { label: string; client: MatrixClient }>;
}

function ActiveServerView({
  personalOptions,
  messagesSlot,
  clearInvite,rememberInvite,onRequest,
  onUnlock,
  instance,
  onLoggedIn,
  onEncryptionDone,
  onNeedsExistingRecovery,
  onRestored,
  onLogout,
  onVerificationDone,
  onVerificationMethodChosen,
  onTransmittingChange,
  onDismissCrewBoardingToast,
  onAddToAllowlist,
  focusedAppPtt,
  bridges,
  bridgeRunnerStatuses,
  onSaveBridges,
  serversForEditor,
}: ActiveServerViewProps) {
  const { screen, entry, handle, voiceEngine, shareEngine, activeShares, localShare, pendingVerification, chosenVerificationMethod, crewBoardingToasts } = instance;

  // Expose the Matrix ClientHandle for Plan 6+ E2E tests when running under HAILFREQ_TEST=1.
  // Mirrors the window.__voiceEngine pattern in NetListPanel.
  useEffect(() => {
    if (process.env.HAILFREQ_TEST === "1") {
      (window as any).__matrixHandle = handle;
    }
    return () => {
      if (process.env.HAILFREQ_TEST === "1") {
        delete (window as any).__matrixHandle;
      }
    };
  }, [handle]);

  // If an incoming verification request is pending, render the verification overlay
  // regardless of which screen the server is on (it will be on "home" for
  // signed-in servers, but be defensive).
  if (pendingVerification != null) {
    const methods = availableMethods(pendingVerification);

    // If only SAS is available (or no QR methods), route directly to EmojiVerification.
    const hasQr = methods.includes("qr-show") || methods.includes("qr-scan");

    // If a method has already been chosen, route to the appropriate component.
    if (chosenVerificationMethod === "sas" || (!hasQr && methods.includes("sas"))) {
      return (
        <EmojiVerification
          request={pendingVerification}
          onDone={onVerificationDone}
        />
      );
    }

    if (chosenVerificationMethod === "qr-show" || chosenVerificationMethod === "qr-scan") {
      return (
        <QrVerification
          request={pendingVerification}
          mode={chosenVerificationMethod as QrMode}
          onDone={onVerificationDone}
        />
      );
    }

    // No method chosen yet + QR is available → show the picker.
    if (hasQr) {
      return (
        <VerificationMethodPicker
          methods={methods}
          request={pendingVerification}
          onChoose={onVerificationMethodChosen}
          onCancel={() => onVerificationDone(false)}
        />
      );
    }

    // Fallback: no methods at all or SAS only with no prior choice.
    return (
      <EmojiVerification
        request={pendingVerification}
        onDone={onVerificationDone}
      />
    );
  }

  switch (screen.kind) {
    case "loading":
      return <Centered>Loading…</Centered>;

    case "save-failed":
      return (
        <div className="mx-auto flex h-full max-w-md flex-col justify-center gap-4 p-6">
          <p role="alert">Could not save device setup. Check your keyring and disk space, then retry before closing.</p>
          <button className="underline" onClick={onEncryptionDone}>Retry saving</button>
        </div>
      );
    case "locked":
      return (
        <div className="mx-auto flex h-full max-w-md flex-col justify-center gap-4 p-6">
          <h1 className="text-xl font-semibold">Saved device unavailable</h1>
          <p role="alert">{screen.message}</p>
          <button className="rounded bg-slate-700 p-2" onClick={() => void onUnlock(false)}>Retry saved device</button>
          {!screen.busy && <>
            <p className="text-sm text-slate-300">Signing in again replaces this saved session. Have your Matrix recovery key ready for encrypted history.</p>
            <button className="underline" onClick={() => void onUnlock(true)}>Sign in again</button>
          </>}
        </div>
      );
    case "login":
      return (
        <Login
          invitation={instance.invitation} rememberInvite={rememberInvite} clearInvite={clearInvite}
          onRequest={onRequest}
          key={entry.id}
          serverUrl={entry.serverUrl}
          onLoggedIn={onLoggedIn}
        />
      );

    case "encryption-setup":
      return (
        <EncryptionSetup
          client={handle!.client}
          password={screen.password}
          onDone={onEncryptionDone}
          onNeedsExistingRecovery={onNeedsExistingRecovery}
        />
      );

    case "restore-from-recovery":
      return (
        <RestoreFromRecoveryKey
          client={handle!.client}
          onRestored={onRestored}
        />
      );

    case "home":
      return (
        <Home key={JSON.stringify([entry.id,handle!.client.getSafeUserId()])}
          messagesSlot={messagesSlot}
          personalOptions={personalOptions}
          invitation={instance.invitation} clearInvite={clearInvite}
          client={handle!.client}
          voiceEngine={voiceEngine}
          shareEngine={shareEngine}
          activeShares={activeShares}
          localShare={localShare}
          onLogout={onLogout}
          serverEntry={entry}
          onTransmittingChange={onTransmittingChange}
          crewBoardingToasts={crewBoardingToasts}
          onDismissCrewBoardingToast={onDismissCrewBoardingToast}
          onAddToAllowlist={onAddToAllowlist}
          focusedAppPtt={focusedAppPtt}
          bridges={bridges}
          bridgeRunnerStatuses={bridgeRunnerStatuses}
          onSaveBridges={onSaveBridges}
          serversForEditor={serversForEditor}
        />
      );

  }
}

// ---------------------------------------------------------------------------
// Verification method picker
// ---------------------------------------------------------------------------

interface VerificationMethodPickerProps {
  methods: VerificationMethodChoice[];
  request: VerificationRequest;
  onChoose: (method: VerificationMethodChoice) => void;
  onCancel: () => void;
}

function VerificationMethodPicker({
  methods,
  request,
  onChoose,
  onCancel,
}: VerificationMethodPickerProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div className="w-full max-w-sm rounded-xl bg-slate-800 p-6 shadow-2xl">
        <h2 className="mb-1 text-lg font-semibold text-white">Verify Device</h2>
        <p className="mb-4 text-sm text-slate-400">
          From:{" "}
          <span className="font-mono text-slate-300">
            {request.otherUserId}
            {request.otherDeviceId ? ` / ${request.otherDeviceId}` : ""}
          </span>
        </p>
        <p className="mb-4 text-sm text-slate-300">Choose a verification method:</p>
        <div className="flex flex-col gap-2">
          {methods.includes("sas") && (
            <button
              onClick={() => onChoose("sas")}
              className="rounded-lg bg-slate-700 px-4 py-3 text-left text-sm text-white hover:bg-slate-600"
            >
              <span className="font-semibold">Compare emoji</span>
              <span className="ml-2 text-slate-400">— both devices show matching emoji</span>
            </button>
          )}
          {methods.includes("qr-show") && (
            <button
              onClick={() => onChoose("qr-show")}
              className="rounded-lg bg-slate-700 px-4 py-3 text-left text-sm text-white hover:bg-slate-600"
            >
              <span className="font-semibold">Show QR code</span>
              <span className="ml-2 text-slate-400">— other device scans this QR</span>
            </button>
          )}
          {methods.includes("qr-scan") && (
            <button
              onClick={() => onChoose("qr-scan")}
              className="rounded-lg bg-slate-700 px-4 py-3 text-left text-sm text-white hover:bg-slate-600"
            >
              <span className="font-semibold">Paste QR code</span>
              <span className="ml-2 text-slate-400">— paste the other device&apos;s QR payload</span>
            </button>
          )}
        </div>
        <button
          onClick={onCancel}
          className="mt-4 w-full rounded-lg bg-slate-600 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-500"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared UI primitives
// ---------------------------------------------------------------------------

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center">
      <p className="text-sm text-slate-400">{children}</p>
    </div>
  );
}
