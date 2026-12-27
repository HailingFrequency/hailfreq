import { useEffect, useMemo, useRef, useState } from "react";
import { CommunityLayout } from "../components/CommunityLayout";
import { orderedNodes } from "../matrix/layoutApply";
import { registration } from "../matrix/registration";
import type { LayoutState } from "../matrix/layoutTypes";
import { ServerMembers } from "../components/ServerMembers";
import { CommunityRoles } from "../components/CommunityRoles";
import { MyInvitations } from "../components/InviteLinks";
import type { Received } from "../matrix/inviteLinks";
import { RegistrationQueue } from "../components/RegistrationQueue";
import type { MatrixClient, Room } from "matrix-js-sdk";
import type {
  BridgeConfig,
  FocusedAppPttSettings,
  ServerEntry,
} from "@shared/types";
import type { BridgeRunnerStatus } from "../bridge/types";
import { FrequencyBrand, OperationsNav } from "../components/OperationsNav";
import { StationPanel } from "../components/StationPanel";
import { Hangar } from "../components/Hangar";
import { FleetOrganizations } from "../components/FleetOrganizations";
import { StationInvites } from "../components/StationSetup";
import { NetListPanel } from "../components/NetListPanel";
import { LoungeInvite } from "../components/LoungeInvite";
import { LoungeGuide } from "../components/LoungeGuide";
import {
  CreateChannelDialog,
  type ChannelKind,
} from "../components/CreateChannelDialog";
import { CreateNetDialog } from "../components/CreateNetDialog";
import type { SidebarMode } from "../components/ModeTabBar";
import {
  CommunityNav,
  CommunityConsole,
  CommunityContext,
  Initial,
  skinArt,
} from "../components/Community";
import { CommunityChat } from "../components/CommunityChat";
import {
  currentEvent,
  preference,
  roomRoutes,
} from "../components/communityModel";
import { useCommunityRadio } from "../voice/useCommunityRadio";
import { LoungeDialog } from "../components/LoungeDialog";
import { OperationsSidebar } from "../components/OperationsSidebar";
import { ChannelMainPanel } from "../components/ChannelMainPanel";
import { VoiceChannelView } from "../components/VoiceChannelView";
import { RosterPanel } from "../components/RosterPanel";
import { CreateOperationDialog } from "../components/CreateOperationDialog";
import { InviteToOperationModal } from "../components/InviteToOperationModal";
import { toggleExpanded } from "../components/channelListHelpers";
import { resolveSelectedChannel } from "../components/selectedChannelHelpers";
import { ChannelType } from "../matrix/channelTypes";
import type { HierarchyNode } from "../matrix/hierarchyTypes";
import type { Operation } from "../matrix/operationTypes";
import {
  buildLoungeTree,
  buildOperationTree,
} from "../matrix/hierarchyBuilder";
import { OperationCalendar } from "../components/OperationCalendar";
import { crewTarget } from "../matrix/crewInvitations";
import {
  listOperations,
  canSchedule,
  setOperationStart,
} from "../matrix/operations";
import {
  watchOperationActivation,
  placeUserInOperation,
} from "../matrix/autoPlacement";
import { AdminBoard } from "./AdminBoard";
import {
  detectAdminCapabilities,
  type AdminCapabilities,
} from "../matrix/permissions";
import {
  CrewBoardingToast,
  type CrewBoardingToastEntry,
} from "../components/CrewBoardingToast";
import type { VoiceEngine } from "../voice/VoiceEngine";
import type { ShareEngine } from "../share/ShareEngine";
import type { ActiveShareSummary, LocalShareState } from "../share/types";
import { SharingStatusBar } from "../components/SharingStatusBar";
import { listNets, subscribeToNetsChanges } from "../matrix/nets";
import { AudioSetupWizard } from "./AudioSetupWizard";
const MAX_CREW_TOASTS = 3;
/** Auto-dismiss interval in ms. */
const AUTO_DISMISS_INTERVAL_MS = 1000;

interface HomeProps {
  invitation?: Received;
  clearInvite?: () => void;
  client: MatrixClient;
  /**
   * Shared VoiceEngine for this server — created at AppState level and passed
   * down so NetListPanel does not create a duplicate instance.
   * May be undefined if the server is not yet signed in (shouldn't occur at
   * "home" screen, but kept optional for safety).
   */
  voiceEngine?: VoiceEngine;
  /**
   * Shared ShareEngine for this server — created at AppState level alongside
   * voiceEngine. Forwarded to NetListPanel for attachRoom/detachRoom calls.
   */
  shareEngine?: ShareEngine;
  /**
   * Active remote shares for this server, mirrored from React state (AppState).
   * Forwarded to NetListPanel so it re-renders reactively when shares start/end.
   */
  activeShares: ActiveShareSummary[];
  /**
   * The local user's current share state, mirrored from AppState React state.
   * Used to render the SharingStatusBar when the local user is sharing.
   */
  localShare: LocalShareState | null;
  onLogout: () => Promise<void> | void;
  serverEntry: ServerEntry;
  onTransmittingChange: (net: string | null) => void;
  /**
   * Crew-boarding toasts to display. Populated by ScIntegration when SC
   * integration is enabled; otherwise empty.
   */
  crewBoardingToasts: CrewBoardingToastEntry[];
  /** Called when a toast is dismissed (by user action or auto-expire). */
  onDismissCrewBoardingToast: (toastId: string) => void;
  /** Add an RSI handle to this server's SC integration auto-invite allowlist. */
  onAddToAllowlist: (rsiHandle: string) => Promise<void>;
  /** Global focused-app PTT filter settings. Forwarded to NetListPanel. */
  focusedAppPtt?: FocusedAppPttSettings;
  /** Global bridge configs. Forwarded to AdminBoard. */
  bridges: BridgeConfig[];
  /** Live runner statuses from BridgeEngine. Forwarded to AdminBoard. */
  bridgeRunnerStatuses: Map<
    string,
    { forward: BridgeRunnerStatus; reverse: BridgeRunnerStatus | null }
  >;
  /** Save updated bridge configs. Forwarded to AdminBoard. */
  onSaveBridges: (bridges: BridgeConfig[]) => Promise<void>;
  /**
   * All signed-in servers, keyed by serverId. Forwarded to AdminBoard → BridgeEditor
   * so the editor can populate server + net dropdowns.
   */
  serversForEditor: Map<string, { label: string; client: MatrixClient }>;
}

export function Home({
  invitation,
  clearInvite,
  client,
  voiceEngine,
  shareEngine,
  activeShares,
  localShare,
  onLogout,
  serverEntry,
  onTransmittingChange,
  crewBoardingToasts,
  onDismissCrewBoardingToast,
  onAddToAllowlist,
  focusedAppPtt,
  bridges,
  bridgeRunnerStatuses,
  onSaveBridges,
  serversForEditor,
}: HomeProps) {
  const [creating, setCreating] = useState<"net" | "starter" | null>(null);
  const [inviteNet, setInviteNet] = useState<HierarchyNode | null>(null);
  const [guide, showGuide] = useState(false);
  const [adding, setAdding] = useState<{
    netId: string;
    kind: ChannelKind;
  } | null>(null);
  const [refreshId, refreshTree] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [members, setMembers] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const themeKey = preference(serverEntry.id, client.getSafeUserId());
  const [skin, setSkin] = useState(() => {
    try {
      return localStorage.getItem(themeKey) === "rpk" ? "rpk" : "default";
    } catch {
      return "default";
    }
  });
  const [themeWarning, warnTheme] = useState(false);
  const lastText = useRef<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [adminCaps, setAdminCaps] = useState<AdminCapabilities | null>(null);
  const [showAdmin, setShowAdmin] = useState(false);

  // ── Text/voice channel + operations-mode UI state ──────────────────────────
  // Session-only (mirrors how the existing "selected net" UI state is held as
  // Home-local state). There is no per-server settings field reachable here for
  // persisting `mode`/`selectedOperationId`, so these reset on reload — noted in
  // the wiring report.
  const [mode, setMode] = useState<SidebarMode>("lounge");
  const [selectedOperationId, setSelectedOperationId] = useState<string | null>(
    null,
  );
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    null,
  );
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [creatingOp, setCreatingOp] = useState(false);
  const [hangarOpen, setHangarOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [organizationsOpen, setOrganizationsOpen] = useState(false);
  const [inviteFor, setInviteFor] = useState<{
    id: string;
    organization?: string;
  } | null>(null);

  // Operations list for the rail selector — refreshed on Matrix state changes
  // (operation create/activate) and on dialog close.
  const [operations, setOperations] = useState<Operation[]>([]);
  // Lounge hierarchy (nets → channels) and operation hierarchy trees.
  const [rawNodes, setLoungeNodes] = useState<HierarchyNode[]>([]);
  const [layoutOpen, setLayoutOpen] = useState<false | "channels" | "discord">(false);
  const [layout, setLayout] = useState<LayoutState>();
  const currentLayout =
    layout?.actor === client.getSafeUserId() ? layout : undefined;
  const loungeNodes = useMemo(
    () => orderedNodes(rawNodes, currentLayout?.categories ?? []),
    [rawNodes, currentLayout],
  );
  const [opNodes, setOpNodes] = useState<HierarchyNode[]>([]);
  // Discord-style sidebar participant display: poll voiceEngine every 500 ms to
  // build per-net participant and speaker maps for the lounge sidebar.
  const [voiceParticipants, setVoiceParticipants] = useState<
    ReadonlyMap<string, readonly string[]>
  >(new Map());
  const [activeSpeakers, setActiveSpeakers] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(new Map());

  const [isTransmitting, setIsTransmitting] = useState(false);
  const rooms = useMemo(() => roomRoutes(loungeNodes), [loungeNodes]);
  const [serverMembers, setServerMembers] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const registrationServer = useMemo(
    () => ({
      url: client.getHomeserverUrl(),
      token: () => client.getAccessToken(),
    }),
    [client],
  );
  useEffect(() => setRequestsOpen(false), [client]);
  useEffect(() => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let supported = false;
    async function refreshLayout() {
      try {
        if (!supported) {
          const policy = await registration(
            { url: registrationServer.url },
            { action: "info" },
            ctl.signal,
          );
          if (!policy.layouts) return;
          supported = true;
        }
        const next = await registration(
          registrationServer,
          { action: "layoutState" },
          ctl.signal,
        );
        if (!ctl.signal.aborted && next.actor === client.getSafeUserId())
          setLayout((previous) =>
            previous?.actor === next.actor && previous.revision > next.revision
              ? previous
              : next,
          );
      } catch {
        /* Matrix membership and Synapse remain authoritative during outages. */
      } finally {
        if (!ctl.signal.aborted && supported)
          timer = setTimeout(refreshLayout, 45000);
      }
    }
    void refreshLayout();
    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, [client, registrationServer, refreshId, rolesOpen]);
  const overlays = !!(
    layoutOpen ||
    serverMembers ||
    rolesOpen ||
    linksOpen ||
    requestsOpen ||
    guide ||
    inviteNet ||
    adding ||
    creating ||
    creatingOp ||
    members ||
    showAdmin ||
    hangarOpen ||
    calendarOpen ||
    organizationsOpen ||
    inviteFor ||
    loggingOut
  );
  const radio = useCommunityRadio(
    client,
    voiceEngine,
    rooms,
    serverEntry,
    focusedAppPtt,
    !overlays,
  );
  const { primary, listeners, busy } = radio.state;
  const inVoice = !!primary || listeners.length > 0 || busy;
  const report = useRef(onTransmittingChange);
  report.current = onTransmittingChange;
  useEffect(() => {
    let previous: string | null = null;
    const update = () => {
      const now = voiceEngine?.getActivePttNet() ?? null;
      setIsTransmitting(!!primary && now === primary);
      if (previous !== now) {
        previous = now;
        report.current(now);
      }
    };
    update();
    const timer = setInterval(update, 100);
    return () => {
      clearInterval(timer);
      if (previous) report.current(null);
    };
  }, [voiceEngine, primary]);
  useEffect(() => {
    if (overlays) void radio.controller.current?.release();
  }, [overlays]);
  // Refresh the operations list from joined rooms when Matrix state changes.
  useEffect(() => {
    const refresh = () => setOperations(listOperations(client));
    refresh();
    // During invite acceptance the room state can arrive before getMyMembership changes.
    const stop = subscribeToNetsChanges(client, refresh);
    client.on("Room.myMembership" as any, refresh);
    return () => {
      stop();
      client.off("Room.myMembership" as any, refresh);
    };
  }, [client]);

  useEffect(() => {
    if (!voiceEngine) return;
    const poll = () => {
      const participants = new Map<string, readonly string[]>();
      const speakers = new Map<string, ReadonlySet<string>>();
      for (const netId of [...listeners, ...(primary ? [primary] : [])]) {
        const ids = voiceEngine.getConnectedParticipantIds(netId);
        if (ids.length > 0) {
          participants.set(netId, ids);
          speakers.set(netId, new Set(voiceEngine.getActiveSpeakers(netId)));
        }
      }
      setVoiceParticipants(participants);
      setActiveSpeakers(speakers);
    };
    poll();
    const id = setInterval(poll, 500);
    return () => clearInterval(id);
  }, [voiceEngine, listeners, primary]);

  // Build the lounge hierarchy tree (nets + nested channels) whenever the net
  // rooms change. netRooms are sourced the same way NetListPanel sources nets:
  // listNets → resolve each matrixRoomId back to a Room object.
  // subscribeToNetsChanges fires on bursty Matrix events and each rebuild issues
  // one getRoomHierarchy per net, so the rebuild is debounced to collapse bursts.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let revision = 0;
    const build = () => {
      const turn = ++revision;
      const netRooms = listNets(client)
        .map((n) => client.getRoom(n.matrixRoomId))
        .filter((r): r is Room => r?.getMyMembership() === "join");
      void buildLoungeTree(client, netRooms).then((nodes) => {
        if (!cancelled && revision === turn) setLoungeNodes(nodes);
      });
    };
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(build, 150);
    };
    build();
    const unsub = subscribeToNetsChanges(client, refresh);
    client.on("Room.myMembership" as any, refresh);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsub();
      client.off("Room.myMembership" as any, refresh);
    };
  }, [client, refreshId]);

  // Build the operation hierarchy tree when an operation is selected in ops mode.
  useEffect(() => {
    if (mode !== "ops" || !selectedOperationId) {
      setOpNodes([]);
      return;
    }
    let cancelled = false;
    void buildOperationTree(client, selectedOperationId).then((nodes) => {
      if (!cancelled) setOpNodes(nodes);
    });
    return () => {
      cancelled = true;
    };
  }, [client, mode, selectedOperationId]);

  // Auto-placement: when an operation transitions to ACTIVE, join the local
  // user's assigned channels per the roster. Subscribed for the lifetime of the
  // home screen (i.e. while the Matrix client is ready) and torn down on unmount.
  useEffect(() => {
    const unsub = watchOperationActivation(client, (opId) => {
      const userId = client.getUserId();
      if (!userId) return;
      void placeUserInOperation(client, opId, userId);
    });
    return unsub;
  }, [client]);

  // The currently-active hierarchy nodes (lounge vs ops) — used to resolve the
  // selected channel into a Channel + parent-net name for the main panel.
  const activeNodes = mode === "ops" ? opNodes : loungeNodes;

  const resolved = useMemo(
    () =>
      selectedChannelId
        ? resolveSelectedChannel(client, selectedChannelId, activeNodes)
        : null,
    [client, selectedChannelId, activeNodes],
  );

  const selected =
    mode === "ops" ||
    (resolved?.channel.type === ChannelType.TEXT &&
      loungeNodes.some((n) =>
        n.children.some((c) => c.id === selectedChannelId && c.type === "text"),
      ) &&
      client.getRoom(resolved.channel.id)?.getMyMembership() === "join")
      ? resolved
      : null;
  const selectedOperation =
    operations.find((op) => op.id === selectedOperationId) ?? null;

  function handleSetMode(next: SidebarMode) {
    if (mode === "lounge") lastText.current = selectedChannelId;
    setDrawer(false);
    setAdvanced(false);
    setMembers(false);
    setMode(next);
    setSelectedChannelId(next === "lounge" ? lastText.current : null);
  }

  function handleSelectOperation(id: string) {
    setAdvanced(false);
    setSelectedOperationId(id);
    setSelectedChannelId(null);
  }

  function handleToggleExpand(id: string) {
    setExpandedIds((prev) => toggleExpanded(prev, id));
  }

  // First-run audio wizard — null while loading, false = show wizard, true = done
  const [audioSetupComplete, setAudioSetupComplete] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    void window.hailfreq.invoke("settings:get").then((s) => {
      setAudioSetupComplete(!!s.audioSetupComplete);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const recompute = () => {
      if (cancelled) return;
      void detectAdminCapabilities(client).then((caps) => {
        if (!cancelled) setAdminCaps(caps);
      });
    };
    recompute();

    // Re-run when membership / power level changes, or rooms are created
    const events = ["Room", "Room.myMembership", "RoomState.events"];
    for (const evt of events) {
      client.on(evt as never, recompute as never);
    }
    return () => {
      cancelled = true;
      for (const evt of events) {
        client.off(evt as never, recompute as never);
      }
    };
  }, [client]);

  // Auto-dismiss toasts whose expiresAt has passed.
  // A single interval is cheaper than one timeout per toast.
  const onDismissRef = useRef(onDismissCrewBoardingToast);
  onDismissRef.current = onDismissCrewBoardingToast;

  useEffect(() => {
    if (crewBoardingToasts.length === 0) return;
    const id = setInterval(() => {
      const now = Date.now();
      for (const toast of crewBoardingToasts) {
        if (toast.expiresAt < now) {
          onDismissRef.current(toast.id);
        }
      }
    }, AUTO_DISMISS_INTERVAL_MS);
    return () => clearInterval(id);
  }, [crewBoardingToasts]);

  // Slice to MAX_CREW_TOASTS; oldest entries (lowest index) are dropped first
  // when the queue exceeds the cap (producer side enforces this in Task 11,
  // but guard here too).
  const visibleToasts = crewBoardingToasts.slice(0, MAX_CREW_TOASTS);

  // Delegate directly to the AppState handler which persists + live-updates
  // the ScIntegration instance for this server.
  async function handleAddToAllowlist(rsiHandle: string): Promise<void> {
    await onAddToAllowlist(rsiHandle);
  }

  /** Resolve a Matrix user ID to a display name for sidebar participant sub-rows. */
  function resolveDisplayName(userId: string): string {
    // Try to find the member in any joined room where we know them
    for (const room of client.getRooms()) {
      const member = room.getMember(userId);
      if (member?.name) return member.name;
    }
    return userId.split(":")[0].replace("@", "");
  }

  const info = {
    radio,
    rooms,
    participants: voiceParticipants,
    speakers: activeSpeakers,
    tx: isTransmitting,
    me: client.getSafeUserId(),
    display: resolveDisplayName,
  };
  const featured = currentEvent(operations, selectedOperationId);
  const openEvent = (id: string) => {
    if (!operations.some((o) => o.id === id)) return;
    handleSetMode("ops");
    handleSelectOperation(id);
  };
  const calendar = () => setCalendarOpen(true);
  const showMembers = () => setMembers(true);
  function resolveNetName(share: LocalShareState | null): string | null {
    if (!share) return null;
    const nets = listNets(client);
    const match = nets.find((n) => n.matrixRoomId === share.matrixRoomId);
    if (match) return match.properties.name;
    // Fallback: strip leading "!" and server part from the room id
    return share.matrixRoomId.split(":")[0].replace("!", "");
  }

  // Show first-run audio wizard until the user completes or skips it.
  // null = still loading settings (don't flash wizard), false = show wizard.
  if (audioSetupComplete === false) {
    return <AudioSetupWizard onComplete={() => setAudioSetupComplete(true)} />;
  }

  // When admin board is open, render it full-screen instead of the normal content
  if (showAdmin) {
    return (
      <AdminBoard
        client={client}
        servers={serversForEditor}
        bridges={bridges}
        runnerStatuses={bridgeRunnerStatuses}
        onSaveBridges={onSaveBridges}
        onClose={() => setShowAdmin(false)}
      />
    );
  }

  // Legacy fallback for Operations without an active desk.
  const netListPanel = (
    <NetListPanel
      client={client}
      voiceEngine={voiceEngine}
      shareEngine={shareEngine}
      activeShares={activeShares}
      localShare={localShare}
      serverEntry={serverEntry}
      onTransmittingChange={onTransmittingChange}
      focusedAppPtt={focusedAppPtt}
      bridges={bridges}
      bridgeRunnerStatuses={bridgeRunnerStatuses}
    />
  );

  const openText = (_net: string, id: string) => {
    setDrawer(false);
    setSelectedChannelId(id);
    showGuide(false);
  };
  const addingNet = loungeNodes.find((n) => n.id === adding?.netId);
  const channelGuide = (modal: boolean) => (
    <LoungeGuide
      client={client}
      nodes={loungeNodes}
      selected={selected?.channel.netId}
      close={modal ? () => showGuide(false) : undefined}
      invite={(net) => {
        showGuide(false);
        setInviteNet(net);
      }}
      setup={(starter) => {
        showGuide(false);
        setCreating(starter ? "starter" : "net");
      }}
      openText={openText}
      add={(net, kind) => {
        showGuide(false);
        setAdding({ netId: net.id, kind });
      }}
      operations={() => {
        showGuide(false);
        handleSetMode("ops");
      }}
    />
  );
  let mainArea: React.ReactNode;
  if (selected && mode === "lounge") {
    mainArea = (
      <CommunityChat
        client={client}
        channel={selected.channel}
        netName={selected.netName}
        operation={featured}
        open={openEvent}
        calendar={calendar}
        members={showMembers}
      />
    );
  } else if (selected) {
    // Ops mode: keep VoiceChannelView for voice channels (unchanged)
    mainArea = (
      <ChannelMainPanel
        client={client}
        channel={selected.channel}
        netName={selected.netName}
        onSelectChannel={setSelectedChannelId}
        voiceContent={
          selected.channel.type === ChannelType.VOICE ? (
            <VoiceChannelView
              client={client}
              netId={selected.channel.netId}
              netName={selected.netName}
              channelName={selected.channel.name}
              voiceEngine={voiceEngine}
              serverEntry={serverEntry}
              onTransmittingChange={onTransmittingChange}
              focusedAppPtt={focusedAppPtt}
            />
          ) : undefined
        }
      />
    );
  } else if (mode === "ops" && selectedOperation && voiceEngine) {
    mainArea = (
      <StationPanel
        key={selectedOperation.id}
        operation={selectedOperation}
        client={client}
        engine={voiceEngine}
      />
    );
  } else if (mode === "lounge") {
    mainArea = channelGuide(false);
  } else {
    // Ops mode fallback — keep NetListPanel for operations voice controls
    mainArea =
      advanced && !inVoice ? (
        <div className="h-full overflow-auto">{netListPanel}</div>
      ) : (
        <section className="hf-empty-ops">
          <div className="hf-overline">Fleet operations</div>
          <h2>
            {operations.length
              ? "Choose an operation"
              : "Plan your first operation"}
          </h2>
          <p>
            Open an event to see the briefing, sign up and find your crew.
            Browsing events does not join a call.
          </p>
          <div className="hf-buttons">
            {featured && (
              <button
                className="community-action"
                onClick={() => openEvent(featured.id)}
              >
                Open {featured.name}
              </button>
            )}
            <button
              className="community-action"
              onClick={() => setCreatingOp(true)}
            >
              Plan an operation
            </button>
            {!inVoice && (
              <button
                className="community-action"
                onClick={() => setAdvanced(true)}
              >
                Advanced net controls
              </button>
            )}
          </div>
        </section>
      );
  }

  return (
    <div
      className="hf-shell flex h-full flex-col"
      data-skin={skin}
      style={skin === "rpk" ? skinArt() : undefined}
    >
      <SharingStatusBar
        localShare={localShare}
        netName={resolveNetName(localShare)}
        onStop={() => void shareEngine?.stopLocalShare()}
      />
      <header className="hf-header">
        <FrequencyBrand />
        {mode === "lounge" && (
          <button
            className="community-action hf-menu"
            aria-expanded={drawer}
            onClick={() => setDrawer(!drawer)}
          >
            {drawer ? "Close" : "Rooms"}
          </button>
        )}
        <div className="hf-headtools">
          <RegistrationQueue
            key={themeKey}
            nodes={loungeNodes}
            server={registrationServer}
            open={requestsOpen}
            setOpen={setRequestsOpen}
          />
          {mode === "lounge" && (
            <button className="hf-plain" onClick={() => showGuide(true)}>
              Channel guide
            </button>
          )}
          {adminCaps?.isAnyAdmin && (
            <button
              className="hf-plain"
              disabled={inVoice}
              title={
                inVoice
                  ? "Leave voice to open administration"
                  : "Administration"
              }
              onClick={() => setShowAdmin(true)}
            >
              Admin
            </button>
          )}
          <label className="hf-theme">
            Theme
            <select
              aria-label="Theme"
              value={skin}
              onChange={(e) => {
                const value = e.target.value;
                setSkin(value);
                try {
                  localStorage.setItem(themeKey, value);
                  warnTheme(false);
                } catch {
                  warnTheme(true);
                }
              }}
            >
              <option value="default">Dark</option>
              <option value="rpk">RPK!</option>
            </select>
          </label>
          {themeWarning && <small role="status">Theme not saved</small>}
          <div className="hf-identity" title={client.getSafeUserId()}>
            <Initial name={resolveDisplayName(info.me)} />
            <bdi>{info.me}</bdi>
          </div>
          <button
            className="hf-plain"
            disabled={loggingOut}
            onClick={async () => {
              setLoggingOut(true);
              try {
                await radio.controller.current?.leaveAll();
                await onLogout();
              } finally {
                setLoggingOut(false);
              }
            }}
          >
            {loggingOut ? "Logging out…" : "Log out"}
          </button>
        </div>
      </header>
      {/* Crew-boarding toast stack — fixed top-right, max 3 visible */}
      {visibleToasts.length > 0 && (
        <div className="fixed right-4 top-4 z-50 flex w-80 flex-col gap-2">
          {visibleToasts.map((toast) => (
            <CrewBoardingToast
              key={toast.id}
              client={client}
              rsiHandle={toast.rsiHandle}
              matrixUserId={toast.matrixUserId}
              shipNetRoomId={toast.shipNetRoomId}
              shipType={toast.shipType}
              onDismiss={() => onDismissCrewBoardingToast(toast.id)}
              onAddToAllowlist={handleAddToAllowlist}
            />
          ))}
        </div>
      )}

      {/* Mode rail | channel sidebar | main area */}
      <div
        className={
          mode === "ops" ? "ops-layout" : "hf-lounge flex min-h-0 flex-1"
        }
      >
        {mode === "ops" ? (
          <OperationsNav
            operations={operations}
            selected={selectedOperation?.id ?? null}
            onOpen={handleSelectOperation}
            calendar={() => setCalendarOpen(true)}
            organizations={() => setOrganizationsOpen(true)}
            hangar={() => setHangarOpen(true)}
            create={() => setCreatingOp(true)}
            lounge={() => handleSetMode("lounge")}
          >
            <StationInvites client={client} />
            {selectedOperation && voiceEngine && selected && (
              <button
                className="m-3 rounded bg-brand-600 px-3 py-2 text-sm font-semibold text-white"
                onClick={() => setSelectedChannelId(null)}
              >
                Operation desk
              </button>
            )}
            {selectedOperation || !operations.length ? (
              <OperationsSidebar
                operation={selectedOperation}
                nodes={opNodes}
                selectedChannelId={selectedChannelId}
                expandedIds={expandedIds}
                onSelectChannel={setSelectedChannelId}
                onToggleExpand={handleToggleExpand}
                onInvite={
                  selectedOperation && crewTarget(client, selectedOperation.id)
                    ? () => setInviteFor({ id: selectedOperation.id })
                    : undefined
                }
                onCreateOperation={() => setCreatingOp(true)}
              />
            ) : (
              <p className="px-3 py-4 text-sm text-slate-400">
                Choose an event to open its desk.
              </p>
            )}
          </OperationsNav>
        ) : (
          <CommunityNav
            showLayout={(start = "channels") => {
              setDrawer(false);
              setLayoutOpen(start);
            }}
            layout={currentLayout}
            showServerMembers={() => {
              setDrawer(false);
              setServerMembers(true);
            }}
            showRoles={() => {
              setDrawer(false);
              setRolesOpen(true);
            }}
            showLinks={() => {
              setDrawer(false);
              setLinksOpen(true);
            }}
            hasInvite={!!invitation}
            client={client}
            server={serverEntry.label || client.getDomain() || "Community"}
            nodes={loungeNodes}
            selected={selected?.channel.id ?? null}
            info={info}
            operations={operations}
            event={featured}
            open={openEvent}
            select={openText}
            calendar={calendar}
            hangar={() => setHangarOpen(true)}
            organizations={() => setOrganizationsOpen(true)}
            ops={() => handleSetMode("ops")}
            create={() => setCreatingOp(true)}
            newNet={() => setCreating("net")}
            add={(netId) => setAdding({ netId, kind: "text" })}
            invite={setInviteNet}
            guide={() => showGuide(true)}
            drawer={drawer}
            close={() => setDrawer(false)}
          />
        )}
        <div className="ops-main min-w-0 flex-1 overflow-hidden">
          {mainArea}
        </div>
        {mode === "lounge" ? (
          <CommunityContext
            client={client}
            event={featured}
            open={openEvent}
            calendar={calendar}
            info={info}
            channelId={selected?.channel.id ?? null}
            showMembers={showMembers}
          />
        ) : (
          selected && (
            <div className="hf-channel-roster w-48 shrink-0 border-l border-slate-800 bg-slate-950">
              <RosterPanel
                client={client}
                netId={selected.channel.netId}
                voiceEngine={voiceEngine}
              />
            </div>
          )
        )}
      </div>
      {(mode === "lounge" || inVoice) && (
        <CommunityConsole
          info={info}
          enabled={!overlays}
          guide={() => showGuide(true)}
        />
      )}
      {layoutOpen && (
        <CommunityLayout
          startDiscord={layoutOpen === "discord"}
          key={themeKey}
          client={client}
          server={registrationServer}
          nodes={rawNodes}
          close={() => setLayoutOpen(false)}
          changed={(next) => {
            setLayout(next);
            refreshTree((v) => v + 1);
          }}
        />
      )}
      {serverMembers && (
        <ServerMembers
          key={themeKey}
          server={registrationServer}
          close={() => setServerMembers(false)}
          roles={() => {
            setServerMembers(false);
            setRolesOpen(true);
          }}
        />
      )}
      {rolesOpen && (
        <CommunityRoles
          key={themeKey}
          server={registrationServer}
          close={() => setRolesOpen(false)}
        />
      )}
      {linksOpen && (
        <MyInvitations
          server={registrationServer}
          initial={invitation}
          close={() => {
            clearInvite?.();
            setLinksOpen(false);
          }}
        />
      )}
      {members && selected && (
        <LoungeDialog title="Room members" close={() => setMembers(false)}>
          <div className="lg-stack">
            {client
              .getRoom(selected.channel.id)
              ?.getJoinedMembers()
              .map((m) => (
                <div key={m.userId} className="hf-ship">
                  <Initial name={m.name} />
                  <bdi>{m.userId}</bdi>
                </div>
              ))}
            <button
              className="community-action"
              onClick={() => setMembers(false)}
            >
              Close
            </button>
          </div>
        </LoungeDialog>
      )}
      {guide && channelGuide(true)}
      {inviteNet && (
        <LoungeInvite
          net={inviteNet}
          client={client}
          close={() => setInviteNet(null)}
          connected={inVoice}
        />
      )}
      {adding && addingNet && (
        <CreateChannelDialog
          client={client}
          net={addingNet}
          initial={adding.kind}
          onClose={() => setAdding(null)}
          onCreated={(id, kind) => {
            refreshTree((v) => v + 1);
            if (kind === "text") openText(adding.netId, id);
          }}
        />
      )}
      {creating && (
        <CreateNetDialog
          client={client}
          starter={creating === "starter"}
          onClose={() => setCreating(null)}
          onCreated={(id, textId) => {
            refreshTree((v) => v + 1);
            if (mode === "lounge") openText(id, textId);
          }}
        />
      )}

      {hangarOpen && (
        <Hangar
          key={client.getSafeUserId()}
          owner={client.getSafeUserId()}
          close={() => setHangarOpen(false)}
        />
      )}
      {organizationsOpen && (
        <FleetOrganizations
          server={registrationServer}
          key={client.getSafeUserId()}
          client={client}
          close={() => setOrganizationsOpen(false)}
          operation={
            selectedOperation && crewTarget(client, selectedOperation.id)
              ? {
                  name: selectedOperation.name,
                  open: (organization) => {
                    setOrganizationsOpen(false);
                    setInviteFor({ id: selectedOperation.id, organization });
                  },
                }
              : undefined
          }
        />
      )}

      {calendarOpen && (
        <OperationCalendar
          key={client.getSafeUserId()}
          operations={operations}
          current={selectedOperationId}
          canEdit={(op) => canSchedule(client, op)}
          save={(op, value) => setOperationStart(client, op, value)}
          onClose={() => setCalendarOpen(false)}
          onOpen={(op) => {
            if (mode === "lounge") openEvent(op.id);
            else handleSelectOperation(op.id);
            setCalendarOpen(false);
          }}
        />
      )}

      <CreateOperationDialog
        server={registrationServer}
        client={client}
        open={creatingOp}
        onClose={() => setCreatingOp(false)}
        onCreated={(op) => {
          setOperations(listOperations(client));
          handleSetMode("ops");
          handleSelectOperation(op.id);
        }}
      />

      {inviteFor && (
        <InviteToOperationModal
          key={JSON.stringify([client.getSafeUserId(), inviteFor])}
          client={client}
          operationId={inviteFor.id}
          initialOrganization={inviteFor.organization}
          onClose={() => setInviteFor(null)}
        />
      )}
    </div>
  );
}
