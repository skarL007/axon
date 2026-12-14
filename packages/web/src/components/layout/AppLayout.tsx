import React, { useEffect, useRef, useState } from 'react';
import { isCompactDesktopViewport, isMobileViewport } from '../../platform/interfaceScale';
import { useParams, useNavigate } from 'react-router-dom';
import i18n from '../../i18n';
import { useAuthStore } from '../../stores/authStore';
import { useMotionStore } from '../../stores/motionStore';
import { SpaceSidebar } from './SpaceSidebar';
import { ChannelSidebar } from './ChannelSidebar';
import { MainContent } from './MainContent';
import { RightPanel } from './RightPanel';
import { MobileShell } from './MobileShell';
import { ImagePreview } from '../chat/ImagePreview';
import { CreateSpaceModal } from '../modals/CreateSpace';
import { JoinSpaceModal } from '../modals/JoinSpace';
import { CreateChannelModal } from '../modals/CreateChannel';
import { CreateCategoryModal } from '../modals/CreateCategory';
import { InviteModal } from '../modals/InviteModal';
import { UserSettingsModal } from '../modals/UserSettings';
import { SpaceSettingsModal } from '../modals/SpaceSettings';
import { ChannelSettingsModal } from '../modals/ChannelSettingsModal';
import { CategorySettingsModal } from '../modals/CategorySettingsModal';
import { NewDmModal } from '../modals/NewDmModal';
import { AddDmMemberModal } from '../modals/AddDmMemberModal';
import { GroupDmSettings } from '../modals/GroupDmSettings';
import { UserProfileModal } from '../modals/UserProfileModal';
import { ConnectAndJoinModal } from '../modals/ConnectAndJoinModal';
import { SpaceEventsModal } from '../events/SpaceEventsModal';
import { SpaceEventEditorModal } from '../events/SpaceEventEditorModal';
import { MemberRolesModal } from '../modals/MemberRolesModal';
import { IncomingCallModal } from '../voice/IncomingCallModal';
import { PictureInPicture } from '../voice/PictureInPicture';
import { CallMiniWindow } from '../voice/CallMiniWindow';
import { SoundController } from '../voice/SoundController';
import { SoundboardPreloader } from '../voice/SoundboardPreloader';
import { GlobalAudioRenderer } from '../voice/GlobalAudioRenderer';
import { NotificationController } from '../NotificationController';
import { UserProfilePopout } from '../ui/UserProfilePopout';
import { ToastContainer } from '../ui/ToastContainer';
import { UpdateToast } from '../ui/UpdateToast';
import { InstanceUpdateToast } from '../ui/InstanceUpdateToast';
import { ContextMenuRenderer } from '../ui/ContextMenuRenderer';
import { useAuth } from '../../hooks/useAuth';
import { useDelayedLoading } from '../../hooks/useDelayedLoading';
import { useWebSocket } from '../../hooks/useWebSocket';
import { useFederationToasts } from '../../hooks/useFederationToasts';
import { useLiveKit } from '../../hooks/useLiveKit';
import { useKeybinds } from '../../hooks/useKeybinds';
import { useDeepLinkHandler } from '../../platform/deepLink';
import { isElectron } from '../../platform/platform';
import { initActivityBridge, teardownActivityBridge } from '../../platform/activityBridge';
import { useSpaceStore } from '../../stores/spaceStore';
import { useChatStore } from '../../stores/chatStore';
import { useUIStore } from '../../stores/uiStore';
import { useVoiceFocusMode } from '../../hooks/useVoiceFocusMode';
import { StudyController } from '../study/StudyController';
import { useVoiceStore } from '../../stores/voiceStore';
import { AudioManager } from '../../audio/AudioManager';
import { useDarkRoomDocumentFlag } from '../../hooks/useDarkRoomDocumentFlag';
import { AxonLoadingScreen } from '../ui/AxonLoadingScreen';
import { useSocialStore } from '../../stores/socialStore';

type BootCeremonyStep = 'auth' | 'servers' | 'voice' | 'ready' | 'exiting' | 'done';

const WEB_BOOT_STAGE_MIN_MS = {
  servers: 720,
  voice: 1500,
  ready: 2240,
} as const;

// Desktop already plays the cold-boot ceremony in splash.html; keep post-splash reveal crisp.
const ELECTRON_BOOT_STAGE_MIN_MS = {
  servers: 180,
  voice: 420,
  ready: 680,
} as const;

const BOOT_READY_DWELL_MS = 540;
const BOOT_EXIT_DWELL_MS = 320;
const ELECTRON_READY_DWELL_MS = 260;
const ELECTRON_EXIT_DWELL_MS = 220;

let bootCeremonyCompletedForToken: string | null = null;
let coldBootHandledBySplash = isElectron() && Boolean(useAuthStore.getState().token);
useAuthStore.subscribe((state) => {
  if (!state.token) {
    bootCeremonyCompletedForToken = null;
    coldBootHandledBySplash = false;
  }
});

export function AppLayout() {
  const { spaceId, channelId } = useParams<{ spaceId?: string; channelId?: string }>();
  const navigate = useNavigate();

  // Cinema mode: dark room dims the room around the stage (globals.css).
  useDarkRoomDocumentFlag();
  
  // Global interaction handler to resume AudioContext
  useEffect(() => {
    const resume = () => {
      AudioManager.getInstance().resumeContext().then(() => {
        window.removeEventListener('click', resume);
        window.removeEventListener('keydown', resume);
        window.removeEventListener('touchstart', resume);
      });
    };
    window.addEventListener('click', resume);
    window.addEventListener('keydown', resume);
    window.addEventListener('touchstart', resume);
    return () => {
      window.removeEventListener('click', resume);
      window.removeEventListener('keydown', resume);
      window.removeEventListener('touchstart', resume);
    };
  }, []);

  // MutationObserver: neutralize rogue LiveKit <audio> elements that bypass our Web Audio pipeline.
  // LiveKit can re-attach hidden <audio> elements after .detach(), causing full-volume playback
  // that ignores our volume/mute controls. Any <audio> without data-backspace is immediately killed.
  useEffect(() => {
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLAudioElement && !node.dataset.backspace) {
            node.muted = true;
            node.volume = 0;
            node.pause();
            node.srcObject = null;
          }
        });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // Sync persisted output device preference to AudioManager.
  // AudioManager defers setSinkId until the AudioContext is actually created,
  // so this is safe to call before any user interaction.
  const outputDeviceId = useVoiceStore((s) => s.outputDeviceId);
  useEffect(() => {
    AudioManager.getInstance().setOutputDevice(outputDeviceId);
  }, [outputDeviceId]);

  // Audio device hot-plug handler.
  //
  // Three jobs on every devicechange event:
  //   (1) Prune persisted IDs that no longer exist (delegated to voiceStore).
  //   (2) Force re-acquire the live mic stream when the user's chosen input is
  //       'default' AND a stream is already live. Chromium does NOT migrate an
  //       existing getUserMedia track to the new OS-default — it stays bound to
  //       the device that was default at acquisition time. Setting the input
  //       again with 'default' triggers a fresh getUserMedia, which picks up
  //       the new OS default. The downstream syncMic effect republishes.
  //   (3) Force re-apply setSinkId('') for output when 'default' is selected,
  //       for the same reason on the output side.
  //   (4) Toast on a *new* audioinput appearance (debounced + dedupe by groupId).
  //       Removals do not toast — the user already knows they unplugged it.
  useEffect(() => {
    const prune = useVoiceStore.getState().pruneStaleDevices;
    let lastInputGroupIds = new Set<string>();
    const recentToastByGroup = new Map<string, number>(); // groupId -> timestamp ms
    const TOAST_DEBOUNCE_MS = 1000;
    const TOAST_DEDUPE_WINDOW_MS = 30_000;
    let pendingDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    // Handler-level debounce: collapses devicechange storms (BT re-pair, USB
    // hub enumeration can fire 5-10x/sec) into a single prune + reacquire pass.
    // The toast logic has its own longer debounce (TOAST_DEBOUNCE_MS) layered
    // on top so user-visible toasts collapse storms even more aggressively.
    let pendingHandlerTimer: ReturnType<typeof setTimeout> | null = null;
    const HANDLER_DEBOUNCE_MS = 250;

    const seedBaseline = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        lastInputGroupIds = new Set(
          devices.filter(d => d.kind === 'audioinput' && d.groupId).map(d => d.groupId)
        );
      } catch { /* enumeration may be blocked pre-permission; baseline is empty */ }
    };

    const handleNewDeviceToasts = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const currentInputGroupIds = new Set(
          devices.filter(d => d.kind === 'audioinput' && d.groupId).map(d => d.groupId)
        );
        const now = Date.now();
        const newGroups: string[] = [];
        for (const gid of currentInputGroupIds) {
          if (lastInputGroupIds.has(gid)) continue;
          const lastToast = recentToastByGroup.get(gid) ?? 0;
          if (now - lastToast < TOAST_DEDUPE_WINDOW_MS) continue;
          newGroups.push(gid);
          recentToastByGroup.set(gid, now);
        }
        // GC dedupe map entries older than the window so it doesn't leak.
        for (const [gid, ts] of recentToastByGroup) {
          if (now - ts > TOAST_DEDUPE_WINDOW_MS) recentToastByGroup.delete(gid);
        }
        lastInputGroupIds = currentInputGroupIds;

        if (newGroups.length > 0) {
          const newest = devices.find(d =>
            d.kind === 'audioinput' && d.groupId && newGroups.includes(d.groupId) && d.label,
          );
          // `i18n.t` rather than the hook's `t`: this closure lives for the
          // component's lifetime and must follow later language changes.
          const label = newest?.label || i18n.t('common:devices.unnamedAudioInput');
          useUIStore.getState().addToast(
            i18n.t('common:devices.newAudioInput', { label }),
            'info',
            6000,
          );
        }
      } catch { /* enumeration failure is non-fatal */ }
    };

    const reacquireLiveStream = async () => {
      const am = AudioManager.getInstance();
      const inputId = useVoiceStore.getState().inputDeviceId;
      const outputId = useVoiceStore.getState().outputDeviceId;
      // Re-acquire input only if user is on 'default' AND a stream is live.
      // Anything else: persisted ID is concrete, stream stays bound correctly.
      if (inputId === 'default' && am.hasActiveStream()) {
        try { await am.setInputDevice('default'); } catch { /* serialized chain handles errors */ }
      }
      if (outputId === 'default') {
        try { await am.setOutputDevice('default'); } catch { /* setSinkId may not exist on Safari */ }
      }
    };

    const handler = () => {
      if (pendingHandlerTimer) clearTimeout(pendingHandlerTimer);
      pendingHandlerTimer = setTimeout(async () => {
        await prune();
        await reacquireLiveStream();
        if (pendingDebounceTimer) clearTimeout(pendingDebounceTimer);
        pendingDebounceTimer = setTimeout(() => { handleNewDeviceToasts(); }, TOAST_DEBOUNCE_MS);
      }, HANDLER_DEBOUNCE_MS);
    };

    // Seed baseline so the first event after mount doesn't false-positive every
    // existing device as "new". Register the listener only AFTER baseline is
    // seeded so the first real event compares against a populated set.
    let listenerRegistered = false;
    let cancelled = false;
    seedBaseline()
      .then(() => prune())
      .then(() => {
        if (cancelled) return;
        navigator.mediaDevices.addEventListener('devicechange', handler);
        listenerRegistered = true;
      });
    return () => {
      cancelled = true;
      if (pendingHandlerTimer) clearTimeout(pendingHandlerTimer);
      if (pendingDebounceTimer) clearTimeout(pendingDebounceTimer);
      if (listenerRegistered) {
        navigator.mediaDevices.removeEventListener('devicechange', handler);
      }
    };
  }, []);

  const { user, isLoading } = useAuth();
  const token = useAuthStore((s) => s.token);
  const socialLoading = useSocialStore((s) => s.isLoading);
  const reducedMotion = useMotionStore((s) => s.reducedMotion);
  const showBootSkeleton = useDelayedLoading(isLoading);

  const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
  const inDesktopShell = isElectron();
  const skipForDesktopSplash = inDesktopShell && coldBootHandledBySplash;
  const shouldSkipCeremony =
    isJsdom ||
    reducedMotion ||
    skipForDesktopSplash ||
    Boolean(token && bootCeremonyCompletedForToken === token);

  const [ceremonyStep, setCeremonyStep] = useState<BootCeremonyStep>(() =>
    shouldSkipCeremony ? 'done' : 'auth',
  );
  const ceremonyStartRef = useRef<number>(Date.now());
  const [documentVisible, setDocumentVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => {
      const visible = !document.hidden;
      if (visible) {
        ceremonyStartRef.current = Date.now();
      }
      setDocumentVisible(visible);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Desktop cold-boot handoff: splash.html already owns the boot animation while
  // mainWindow hydrates in the background. Signal completion as soon as auth is
  // hydrated so splash fades straight onto the ready workspace with zero double loading.
  const desktopHydrationSignaledRef = useRef(false);
  useEffect(() => {
    if (!inDesktopShell || desktopHydrationSignaledRef.current) return;
    if (user && !showBootSkeleton) {
      desktopHydrationSignaledRef.current = true;
      bootCeremonyCompletedForToken = token ?? '__ready__';
      coldBootHandledBySplash = false;
      if (typeof window.backspace?.rendererReady === 'function') {
        window.backspace.rendererReady();
      }
    }
  }, [inDesktopShell, user, showBootSkeleton, token]);

  const stageMinMs = inDesktopShell ? ELECTRON_BOOT_STAGE_MIN_MS : WEB_BOOT_STAGE_MIN_MS;
  const readyDwellMs = inDesktopShell ? ELECTRON_READY_DWELL_MS : BOOT_READY_DWELL_MS;
  const exitDwellMs = inDesktopShell ? ELECTRON_EXIT_DWELL_MS : BOOT_EXIT_DWELL_MS;

  useEffect(() => {
    if (shouldSkipCeremony) {
      if (ceremonyStep !== 'done') setCeremonyStep('done');
      return;
    }
    if (ceremonyStep === 'done' || !documentVisible) return;

    const elapsed = Date.now() - ceremonyStartRef.current;

    if (ceremonyStep === 'auth') {
      if (!user) return;
      const wait = Math.max(0, stageMinMs.servers - elapsed);
      const t = setTimeout(() => setCeremonyStep('servers'), wait);
      return () => clearTimeout(t);
    }

    if (ceremonyStep === 'servers') {
      if (!user || isLoading) return;
      const wait = Math.max(0, stageMinMs.voice - elapsed);
      const t = setTimeout(() => setCeremonyStep('voice'), wait);
      return () => clearTimeout(t);
    }

    if (ceremonyStep === 'voice') {
      if (!user || showBootSkeleton) return;
      if (socialLoading && elapsed < stageMinMs.ready + 1400) {
        const capWait = Math.max(80, stageMinMs.ready + 1400 - elapsed);
        const t = setTimeout(() => setCeremonyStep('ready'), capWait);
        return () => clearTimeout(t);
      }
      const wait = Math.max(0, stageMinMs.ready - elapsed);
      const t = setTimeout(() => setCeremonyStep('ready'), wait);
      return () => clearTimeout(t);
    }

    if (ceremonyStep === 'ready') {
      const t = setTimeout(() => setCeremonyStep('exiting'), readyDwellMs);
      return () => clearTimeout(t);
    }

    if (ceremonyStep === 'exiting') {
      const t = setTimeout(() => {
        bootCeremonyCompletedForToken = token ?? '__ready__';
        setCeremonyStep('done');
      }, exitDwellMs);
      return () => clearTimeout(t);
    }
  }, [shouldSkipCeremony, ceremonyStep, documentVisible, user, isLoading, showBootSkeleton, socialLoading, token, stageMinMs, readyDwellMs, exitDwellMs]);
  const setCurrentSpace = useSpaceStore((s) => s.setCurrentSpace);
  const loadSpaceDetail = useSpaceStore((s) => s.loadSpaceDetail);
  const setCurrentChannel = useChatStore((s) => s.setCurrentChannel);
  const loadMessages = useChatStore((s) => s.loadMessages);
  const setIsMobile = useUIStore((s) => s.setIsMobile);
  const setShowDms = useUIStore((s) => s.setShowDms);

  const sidebarOpen = useUIStore((s) => s.sidebarOpen);
  const memberListOpen = useUIStore((s) => s.memberListOpen);
  const toggleMemberList = useUIStore((s) => s.toggleMemberList);
  // Call focus mode: both side columns step aside for the call stage.
  const { active: voiceFocus } = useVoiceFocusMode();
  const isMobile = useUIStore((s) => s.isMobile);
  const [compactDesktop, setCompactDesktop] = useState<boolean>(() => isCompactDesktopViewport());
  const prevCompactRef = useRef<boolean | null>(null);
  const savedWideMemberListRef = useRef<boolean | null>(null);
  const userProfilePopout = useUIStore((s) => s.userProfilePopout);
  const closeUserProfile = useUIStore((s) => s.closeUserProfile);
  
  const channels = useSpaceStore((s) => s.channels);
  const hasSpacesOrLoaded = useSpaceStore((s) => s.spaces.length > 0 || s.loadedSpaceIds.size > 0);

  const {
    connect: connectVoice,
    disconnect: disconnectVoice,
  } = useLiveKit();

  // Register connect/disconnect refs in voiceStore so click handlers can access them
  // without calling useLiveKit() (which would create duplicate Room instances).
  useEffect(() => {
    useVoiceStore.getState().setConnectFn(connectVoice);
    useVoiceStore.getState().setDisconnectFn(disconnectVoice);
    return () => {
      useVoiceStore.getState().setConnectFn(null);
      useVoiceStore.getState().setDisconnectFn(null);
    };
  }, [connectVoice, disconnectVoice]);

  // Initialize WebSocket
  useWebSocket();

  // Federation toast notifications for remote instance connection state changes
  useFederationToasts();

  // Keybinds handler
  useKeybinds();

  // Deep link handler for Electron (backspace:// protocol)
  useDeepLinkHandler();

  // Electron activity detection bridge (game/app process scanning → activityStore)
  useEffect(() => {
    initActivityBridge();
    return () => teardownActivityBridge();
  }, []);

  // Responsive detection
  useEffect(() => {
    const checkViewport = () => {
      const mobile = isMobileViewport();
      const compact = !mobile && isCompactDesktopViewport();
      setIsMobile(mobile);
      setCompactDesktop(compact);
      if (compact && prevCompactRef.current !== true) {
        // On tablet / compact desktop (<1120px), start with the right overlay
        // drawer closed so MainContent is never crushed by 3 simultaneous panes,
        // while remembering the wide-desktop preference to restore on expansion.
        const currentOpen = useUIStore.getState().memberListOpen;
        if (prevCompactRef.current === false) {
          savedWideMemberListRef.current = currentOpen;
        }
        if (currentOpen) {
          useUIStore.setState({ memberListOpen: false });
        }
      } else if (!compact && !mobile && prevCompactRef.current === true) {
        if (savedWideMemberListRef.current === true) {
          useUIStore.setState({ memberListOpen: true });
        }
        savedWideMemberListRef.current = null;
      }
      prevCompactRef.current = compact;
    };
    checkViewport();
    window.addEventListener('resize', checkViewport);
    return () => window.removeEventListener('resize', checkViewport);
  }, [setIsMobile]);

  // Handle route params
  useEffect(() => {
    if (spaceId === '@me') {
      setShowDms(true);
      setCurrentSpace(null);
    } else if (spaceId) {
      setShowDms(false);
      setCurrentSpace(spaceId);
      loadSpaceDetail(spaceId);
    } else {
      setShowDms(false);
      setCurrentSpace(null);
    }
  }, [spaceId, setCurrentSpace, loadSpaceDetail, setShowDms]);

  useEffect(() => {
    if (channelId) {
      setCurrentChannel(channelId);
      loadMessages(channelId);
      if (spaceId && spaceId !== '@me') {
        useUIStore.getState().setLastChannel(spaceId, channelId);
      }
    } else {
      setCurrentChannel(null);
    }
  }, [channelId, spaceId, setCurrentChannel, loadMessages]);

  // Auto-select last visited (or first) channel when opening a server without a channelId.
  // Desktop-only: on mobile, `/channels/<spaceId>` should leave the user at the channel
  // sidebar overview (MobileSpacesScreen), not auto-jump into a text channel — otherwise
  // joining a space via SpaceInviteCard or tapping the Spaces bottom-nav tab catapults the
  // user past the sidebar straight into a chat screen, with no clean back path.
  useEffect(() => {
    if (useUIStore.getState().isMobile) return;
    if (!spaceId || spaceId === '@me' || channelId) return;
    if (channels.length === 0) return;

    const firstChannel = channels[0];
    if (!firstChannel) return;

    // Guard: only redirect when channels belong to the target server.
    // `channels` is shared per-view state set by loadSpaceDetail (async).
    // Without this check, stale channels from a previously viewed server
    // would cause a wrong redirect during the fetch window.
    const { channelToSpaceMap } = useSpaceStore.getState();
    if (channelToSpaceMap.get(firstChannel.id) !== spaceId) return;

    const lastId = useUIStore.getState().lastChannelPerSpace[spaceId];
    const target = (lastId && channels.find((c) => c.id === lastId)) || firstChannel;
    if (target) {
      navigate(`/channels/${spaceId}/${target.id}`, { replace: true });
    }
  }, [spaceId, channelId, channels, navigate]);

  // Guard: redirect when URL channelId no longer exists (deleted, permission revoked, etc.)
  useEffect(() => {
    if (!spaceId || spaceId === '@me' || !channelId) return;
    if (channels.length === 0) return;

    const { channelToSpaceMap } = useSpaceStore.getState();
    const firstCh = channels[0];
    if (!firstCh || channelToSpaceMap.get(firstCh.id) !== spaceId) return;

    if (!channels.some(c => c.id === channelId)) {
      navigate(`/channels/${spaceId}`, { replace: true });
    }
  }, [spaceId, channelId, channels, navigate]);

  const isBootHydrating = !user || showBootSkeleton;
  const showCeremonyOverlay = isBootHydrating || ceremonyStep !== 'done';

  // Single persistent AxonLoadingScreen instance covering the full edge-to-edge
  // viewport (`inset-0` even in Electron — AxonLoadingScreen renders its own
  // transparent titlebar drag strip so there is never an opaque black header seam).
  const ceremonyActive = ceremonyStep !== 'done';
  const bootCeremonyOverlay = showCeremonyOverlay ? (
    <div
      key="axon-boot-ceremony"
      className="fixed inset-0 z-[250]"
    >
      <AxonLoadingScreen
        initialProgress={skipForDesktopSplash ? 86 : undefined}
        authReady={ceremonyActive ? ceremonyStep !== 'auth' : Boolean(user)}
        serversReady={
          ceremonyActive
            ? ceremonyStep === 'voice' ||
              ceremonyStep === 'ready' ||
              ceremonyStep === 'exiting'
            : Boolean(user) && hasSpacesOrLoaded
        }
        voiceReady={ceremonyActive && (ceremonyStep === 'ready' || ceremonyStep === 'exiting')}
        exiting={ceremonyActive && ceremonyStep === 'exiting'}
      />
    </div>
  ) : null;

  const workspaceBody = isBootHydrating ? (
    <div className="h-full w-full bg-surface-base" />
  ) : isMobile ? (
    <>
      <MobileShell />
      <CreateSpaceModal />
      <JoinSpaceModal />
      <CreateChannelModal />
      <CreateCategoryModal />
      <InviteModal />
      <SpaceSettingsModal />
      <ChannelSettingsModal />
      <CategorySettingsModal />
      <NewDmModal />
      <AddDmMemberModal />
      <GroupDmSettings />
      <UserProfileModal />
      <ConnectAndJoinModal />
      <SpaceEventsModal />
      <SpaceEventEditorModal />
      <IncomingCallModal />
      <ImagePreview />
      <SoundController />
      <SoundboardPreloader />
      <GlobalAudioRenderer />
      <StudyController />
      <NotificationController />
      <UpdateToast />
      <InstanceUpdateToast />
      <ToastContainer />
      <ContextMenuRenderer />
    </>
  ) : (
    <div
      className={`h-full flex flex-col desktop:grid ${voiceFocus || (compactDesktop && !sidebarOpen) ? 'desktop:grid-cols-[0px_1fr]' : 'desktop:grid-cols-[312px_1fr]'} desktop:grid-rows-[minmax(0,1fr)] desktop:transition-[grid-template-columns] desktop:duration-300 desktop:ease-out motion-reduce:transition-none bg-surface-base overflow-hidden`}
      style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}
      data-voice-focus={voiceFocus ? '' : undefined}
    >
      {/* Space sidebar - visible on desktop, collapsible on compact tablet widths and in call focus mode */}
      <div
        className={`dark-room-recede fixed inset-y-0 left-0 z-40 flex w-[312px] transition-transform duration-200 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full wide:translate-x-0'} desktop:static desktop:z-auto desktop:w-auto desktop:transform-none desktop:min-w-0 desktop:overflow-hidden ${voiceFocus || (compactDesktop && !sidebarOpen) ? 'desktop:opacity-0 desktop:pointer-events-none' : 'desktop:opacity-100'} desktop:transition-opacity desktop:duration-200`}
        aria-hidden={voiceFocus || (compactDesktop && !sidebarOpen) || undefined}
        {...(voiceFocus || (compactDesktop && !sidebarOpen) ? { inert: '' } : {})}
      >
        <SpaceSidebar />
        <ChannelSidebar />
      </div>

      {/* Main content area */}
      <div className="flex-1 flex min-w-0 min-h-0 bg-surface-chat relative">
        <MainContent />
        {compactDesktop ? (
          memberListOpen && !voiceFocus && (
            <>
              <div
                className="absolute top-12 inset-x-0 bottom-0 z-[120] bg-black/45 animate-fade-in"
                onClick={toggleMemberList}
                aria-hidden="true"
              />
              <div className="dark-room-recede absolute top-12 bottom-0 right-0 z-[130] flex min-h-0 max-w-[min(280px,calc(calc(100*var(--app-vw))-3rem))] shadow-elevation-high">
                <RightPanel />
              </div>
            </>
          )
        ) : (
          <div
            className={`dark-room-recede flex min-h-0 overflow-hidden transition-[max-width,opacity] duration-300 ease-out motion-reduce:transition-none ${voiceFocus ? 'max-w-0 opacity-0 pointer-events-none' : 'max-w-[480px] opacity-100'}`}
            aria-hidden={voiceFocus || undefined}
            {...(voiceFocus ? { inert: '' } : {})}
          >
            <RightPanel />
          </div>
        )}
      </div>

      {/* Modals */}
      <CreateSpaceModal />
      <JoinSpaceModal />
      <CreateChannelModal />
      <CreateCategoryModal />
      <InviteModal />
      <UserSettingsModal />
      <SpaceSettingsModal />
      <ChannelSettingsModal />
      <CategorySettingsModal />
      <NewDmModal />
      <AddDmMemberModal />
      <GroupDmSettings />
      <UserProfileModal />
      <ConnectAndJoinModal />
      <SpaceEventsModal />
      <SpaceEventEditorModal />
      <MemberRolesModal />
      <IncomingCallModal />
      <ImagePreview />
      <PictureInPicture />
      <CallMiniWindow />
      <SoundController />
      <SoundboardPreloader />
      <GlobalAudioRenderer />
      <StudyController />
      <NotificationController />
      <UpdateToast />

      {/* User Profile Popout */}
      {userProfilePopout.user && userProfilePopout.anchor && (
        <>
          <div
            className="fixed inset-0 z-[145]"
            onClick={closeUserProfile}
          />
          <UserProfilePopout
            user={userProfilePopout.user}
            onClose={closeUserProfile}
            anchor={userProfilePopout.anchor}
            placement={userProfilePopout.placement}
            member={userProfilePopout.member}
          />
        </>
      )}

      {/* Federation toasts render through ToastContainer below */}
      <InstanceUpdateToast />
      <ToastContainer />
      <ContextMenuRenderer />
    </div>
  );

  return (
    <>
      {workspaceBody}
      {bootCeremonyOverlay}
    </>
  );
}
