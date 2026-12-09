import { create } from 'zustand';
import type { Track } from 'livekit-client';
import {
  closeCallMiniWindow,
  isCallMiniWindowSupported,
  observeTrackAsPictureInPicture,
  openCallMiniWindow,
  SEPARATE_CAMERA_WINDOW_HEIGHT,
  SEPARATE_CAMERA_WINDOW_WIDTH,
  useCallMiniWindowStore,
  type MiniWindowTarget,
} from './callMiniWindow';

/**
 * Exclusive camera / stream Picture-in-Picture manager.
 *
 * Why a root-owned manager is required:
 * 1. VoiceGrid unmounts and remounts <VoiceUser> / <StreamTile> whenever the
 *    user switches grid <-> stage, clicks another participant, starts Watch
 *    Party, or navigates to a text channel/DM. Calling lkTrack.detach(videoEl)
 *    during tile unmount clears srcObject and removes LiveKit's ElementInfo,
 *    which instantly kills browser Video PiP (including Opera's native Video
 *    Popout button) and lets LiveKit adaptiveStream pause the track.
 * 2. CallMiniWindow uses Document Picture-in-Picture (Chromium only, absent or
 *    unreliable in some browsers) and previously had no target lock, so
 *    unfocusing or another participant sharing screen replaced the camera.
 *
 * This module solves both:
 * - Owns a single offscreen root <video> on document.body for native Video PiP
 *   (Opera, Chrome, Edge, Safari) with a LiveKit ElementInfo reporting
 *   pictureInPicture: true and the real PiP window dimensions.
 * - Adopts tile <video> elements that enter PiP directly (e.g. via Opera's
 *   built-in Video Popout overlay) and parks them on document.body if React
 *   unmounts the tile, detaching cleanly only when PiP exits or the call ends.
 * - Delegates to locked CallMiniWindow on Electron desktop (real always-on-top
 *   frameless BrowserWindow) and as a separate resizable 2nd-monitor window
 *   (Document PiP or same-origin popup) on any browser.
 */

export type CameraPipTarget = MiniWindowTarget;

interface CameraPipState {
  /** Active native HTMLVideoElement Picture-in-Picture target, or null. */
  target: CameraPipTarget | null;
}

export const useCameraPipStore = create<CameraPipState>(() => ({
  target: null,
}));

interface ActiveVideoPipSession {
  videoEl: HTMLVideoElement;
  /** True when cameraPip created the persistent host <video>; false when adopted from a tile. */
  isHostElement: boolean;
  /** True when an adopted tile <video> was re-attached to our hidden body container after React unmount. */
  isParked: boolean;
  lkTrack: Track;
  target: CameraPipTarget;
  pipWindow: PictureInPictureWindow | null;
  stopObservation: () => void;
  notifyResize: () => void;
  onPipResize: () => void;
  onLeavePip: () => void;
}

const HOST_CONTAINER_ATTR = 'data-axon-camera-pip-host';
const METADATA_WAIT_MS = 1500;

let hostContainer: HTMLDivElement | null = null;
let hostVideo: HTMLVideoElement | null = null;
let activeSession: ActiveVideoPipSession | null = null;

function isSameTarget(a: CameraPipTarget | null, b: CameraPipTarget | null): boolean {
  return a !== null && b !== null && a.identity === b.identity && a.kind === b.kind;
}

export function isTargetPoppedOut(
  videoPipTarget: CameraPipTarget | null,
  miniWindowOpen: boolean,
  miniWindowLockedTarget: MiniWindowTarget | null,
  identity: string,
  kind: 'camera' | 'screen',
): boolean {
  const probe: CameraPipTarget = { identity, kind };
  if (isSameTarget(videoPipTarget, probe)) return true;
  if (miniWindowOpen && isSameTarget(miniWindowLockedTarget, probe)) return true;
  return false;
}

/** Standard HTMLVideoElement Picture-in-Picture (Opera, Chrome, Edge, Safari). */
export function isVideoPipSupported(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  // Electron exposes the DOM PiP APIs but renders no visible OS PiP window;
  // Electron uses its dedicated always-on-top BrowserWindow in callMiniWindow.ts.
  if (window.backspace) return false;
  return document.pictureInPictureEnabled === true
    && typeof HTMLVideoElement !== 'undefined'
    && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';
}

/** Whether a separate resizable window (Document PiP or browser popup / Electron popup) can open. */
export function isSeparateCameraWindowSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.backspace) return isCallMiniWindowSupported();
  return isCallMiniWindowSupported() || typeof window.open === 'function';
}

/** Whether at least one exclusive camera pop-out backend is available. */
export function isExclusiveCameraPopoutSupported(): boolean {
  return isVideoPipSupported() || isCallMiniWindowSupported() || isSeparateCameraWindowSupported();
}

function ensureHostContainer(): HTMLDivElement {
  if (hostContainer && hostContainer.isConnected) return hostContainer;
  const existing = document.querySelector<HTMLDivElement>(`[${HOST_CONTAINER_ATTR}="true"]`);
  if (existing) {
    hostContainer = existing;
    return existing;
  }
  const el = document.createElement('div');
  el.setAttribute(HOST_CONTAINER_ATTR, 'true');
  el.setAttribute('aria-hidden', 'true');
  el.style.position = 'fixed';
  el.style.width = '1px';
  el.style.height = '1px';
  el.style.bottom = '0';
  el.style.right = '0';
  el.style.opacity = '0';
  el.style.pointerEvents = 'none';
  el.style.overflow = 'hidden';
  el.style.zIndex = '-1';
  document.body.appendChild(el);
  hostContainer = el;
  return el;
}

function ensureHostVideo(): HTMLVideoElement {
  const container = ensureHostContainer();
  if (hostVideo && hostVideo.isConnected) return hostVideo;
  const video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.disablePictureInPicture = false;
  video.style.width = '1px';
  video.style.height = '1px';
  container.appendChild(video);
  hostVideo = video;
  return video;
}

function waitForVideoMetadata(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
  if (video.readyState >= 1) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', done);
      video.removeEventListener('loadeddata', done);
      video.removeEventListener('canplay', done);
      video.removeEventListener('error', done);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    video.addEventListener('loadedmetadata', done, { once: true });
    video.addEventListener('loadeddata', done, { once: true });
    video.addEventListener('canplay', done, { once: true });
    video.addEventListener('error', done, { once: true });
  });
}

function readPipDimensions(pipWin: PictureInPictureWindow | null, videoEl: HTMLVideoElement) {
  if (pipWin && pipWin.width > 0 && pipWin.height > 0) {
    return { width: pipWin.width, height: pipWin.height };
  }
  return {
    width: videoEl.clientWidth > 1 ? videoEl.clientWidth : 960,
    height: videoEl.clientHeight > 1 ? videoEl.clientHeight : 540,
  };
}

function teardownSession(exitBrowserPip: boolean): void {
  const session = activeSession;
  if (!session) {
    if (useCameraPipStore.getState().target !== null) {
      useCameraPipStore.setState({ target: null });
    }
    return;
  }
  activeSession = null;

  session.videoEl.removeEventListener('leavepictureinpicture', session.onLeavePip);
  session.pipWindow?.removeEventListener('resize', session.onPipResize);
  session.stopObservation();

  // Only detach the track if cameraPip owns the element (persistent host) or
  // the originating tile already unmounted (parked / disconnected). If the user
  // closed Opera's native PiP while the source tile is still mounted, keep the
  // track attached so the tile keeps playing seamlessly inside the grid.
  if (session.isHostElement || session.isParked || !session.videoEl.isConnected) {
    try {
      session.lkTrack.detach(session.videoEl);
    } catch {
      // Track may already be ended/detached; clear srcObject defensively.
    }
    session.videoEl.srcObject = null;
    if (session.isParked) {
      session.videoEl.remove();
    }
  }

  if (
    exitBrowserPip
    && typeof document !== 'undefined'
    && document.pictureInPictureElement === session.videoEl
    && typeof document.exitPictureInPicture === 'function'
  ) {
    void document.exitPictureInPicture().catch(() => {});
  }

  useCameraPipStore.setState({ target: null });
}

function startSession(
  videoEl: HTMLVideoElement,
  lkTrack: Track,
  target: CameraPipTarget,
  isHostElement: boolean,
  pipWindow: PictureInPictureWindow | null,
  alreadyAttached: boolean,
): ActiveVideoPipSession {
  if (!alreadyAttached) {
    lkTrack.attach(videoEl);
  }

  const session: ActiveVideoPipSession = {
    videoEl,
    isHostElement,
    isParked: false,
    lkTrack,
    target,
    pipWindow,
    stopObservation: () => {},
    notifyResize: () => {},
    onPipResize: () => {
      session.notifyResize();
    },
    onLeavePip: () => {
      if (activeSession === session) {
        teardownSession(false);
      }
    },
  };

  const observation = observeTrackAsPictureInPicture(
    lkTrack,
    videoEl,
    () => readPipDimensions(session.pipWindow, videoEl),
  );
  session.stopObservation = observation.stop;
  session.notifyResize = observation.notifyResize;

  if (pipWindow) {
    pipWindow.addEventListener('resize', session.onPipResize);
  }
  videoEl.addEventListener('leavepictureinpicture', session.onLeavePip, { once: true });

  activeSession = session;
  useCameraPipStore.setState({ target });
  return session;
}

/**
 * Registers a tile's <video> that entered Picture-in-Picture externally (for
 * example when the user clicks Opera's / Chrome's native Video Popout overlay).
 * Keeps LiveKit adaptiveStream alive and protects the element if the tile unmounts.
 */
export function adoptExistingVideoPip(
  videoEl: HTMLVideoElement,
  lkTrack: Track,
  target: CameraPipTarget,
  pipWindow: PictureInPictureWindow | null = null,
): void {
  if (activeSession && activeSession.videoEl === videoEl) {
    if (pipWindow && activeSession.pipWindow !== pipWindow) {
      activeSession.pipWindow?.removeEventListener('resize', activeSession.onPipResize);
      activeSession.pipWindow = pipWindow;
      pipWindow.addEventListener('resize', activeSession.onPipResize);
      activeSession.notifyResize();
    }
    if (!isSameTarget(activeSession.target, target)) {
      activeSession.target = target;
      useCameraPipStore.setState({ target });
    }
    return;
  }

  if (activeSession) {
    teardownSession(false);
  }

  startSession(videoEl, lkTrack, target, false, pipWindow, true);
}

/**
 * Called by tile components (<VoiceUser>, <StreamTile>, <PictureInPicture>) in
 * their video attachment cleanup instead of unconditionally calling
 * `lkTrack.detach(videoEl)`.
 *
 * Returns `true` if the element is actively in Picture-in-Picture and ownership
 * has been retained (so the caller MUST skip `lkTrack.detach(videoEl)`).
 */
export function releaseTileVideoElement(
  videoEl: HTMLVideoElement,
  lkTrack: Track,
  target: CameraPipTarget,
): boolean {
  const isBrowserPip = typeof document !== 'undefined' && document.pictureInPictureElement === videoEl;
  const isTracked = activeSession?.videoEl === videoEl;
  if (!isBrowserPip && !isTracked) return false;

  if (!isTracked) {
    adoptExistingVideoPip(videoEl, lkTrack, target, null);
  }

  // Defer DOM check until after React completes the unmount commit:
  // if React removed videoEl while PiP is still active, park it in our hidden
  // root container so playback and LiveKit adaptiveStream stay uninterrupted.
  queueMicrotask(() => {
    if (activeSession?.videoEl !== videoEl) return;
    if (typeof document !== 'undefined' && document.pictureInPictureElement !== videoEl) {
      teardownSession(false);
      return;
    }
    if (!videoEl.isConnected) {
      ensureHostContainer().appendChild(videoEl);
      activeSession.isParked = true;
      void videoEl.play().catch(() => {});
    }
  });

  return true;
}

/**
 * Hot-swaps the LiveKit track attached to an active native Video PiP window
 * when the popped-out participant's track renegotiates or restarts mid-call.
 */
export function replaceActiveVideoPipTrack(nextLkTrack: Track): void {
  const session = activeSession;
  if (!session || session.lkTrack === nextLkTrack) return;

  session.stopObservation();
  if (session.isHostElement || session.isParked || !session.videoEl.isConnected) {
    try {
      session.lkTrack.detach(session.videoEl);
    } catch {
      // Ignore already-detached tracks.
    }
    nextLkTrack.attach(session.videoEl);
    void session.videoEl.play().catch(() => {});
  }

  session.lkTrack = nextLkTrack;
  const observation = observeTrackAsPictureInPicture(
    nextLkTrack,
    session.videoEl,
    () => readPipDimensions(session.pipWindow, session.videoEl),
  );
  session.stopObservation = observation.stop;
  session.notifyResize = observation.notifyResize;
}

/** Closes any active native Video PiP session and detaches its host video. */
export function closeCameraPip(): void {
  teardownSession(true);
}

/**
 * Opens an exclusive floating camera/stream window locked to `target`.
 * - Electron desktop: opens the frameless always-on-top BrowserWindow locked to `target`.
 * - Browser with Video PiP (Opera/Chrome/Edge/Safari): opens native OS Video PiP on
 *   our persistent root <video> so switching grid<->stage, changing channels, or
 *   starting Watch Party never interrupts it.
 * - Browser without Video PiP (or if Video PiP rejects): falls back to locked
 *   Document PiP or a same-origin resizable popup window.
 */
export async function openExclusiveCameraPip(
  target: CameraPipTarget,
  lkTrack: Track,
  sourceVideoEl?: HTMLVideoElement | null,
): Promise<boolean> {
  // Electron desktop: always use its native frameless always-on-top popup.
  if (typeof window !== 'undefined' && window.backspace) {
    return openCallMiniWindow('manual', 'call', { target });
  }

  if (isVideoPipSupported()) {
    // If a locked CallMiniWindow was open from before, close it so only one
    // exclusive camera window is shown (never touch an active study timer!).
    const mini = useCallMiniWindowStore.getState();
    if (mini.pipWindow && mini.content === 'call' && mini.lockedTarget !== null) {
      closeCallMiniWindow();
    }

    // Hot-swap inside an already-open host Video PiP window without closing it.
    if (
      activeSession
      && activeSession.isHostElement
      && typeof document !== 'undefined'
      && document.pictureInPictureElement === activeSession.videoEl
    ) {
      if (isSameTarget(activeSession.target, target)) {
        replaceActiveVideoPipTrack(lkTrack);
        return true;
      }
      const session = activeSession;
      session.stopObservation();
      try {
        session.lkTrack.detach(session.videoEl);
      } catch {
        // Ignore already-detached tracks.
      }
      lkTrack.attach(session.videoEl);
      void session.videoEl.play().catch(() => {});
      session.lkTrack = lkTrack;
      session.target = target;
      const obs = observeTrackAsPictureInPicture(
        lkTrack,
        session.videoEl,
        () => readPipDimensions(session.pipWindow, session.videoEl),
      );
      session.stopObservation = obs.stop;
      session.notifyResize = obs.notifyResize;
      useCameraPipStore.setState({ target });
      return true;
    }

    if (activeSession) {
      teardownSession(false);
    }

    const host = ensureHostVideo();
    lkTrack.attach(host);
    void host.play().catch(() => {});
    try {
      await waitForVideoMetadata(host, METADATA_WAIT_MS);
      const pipWin = await host.requestPictureInPicture();
      startSession(host, lkTrack, target, true, pipWin, true);
      return true;
    } catch {
      // Host PiP rejected (e.g. strict synchronous activation policy or media
      // readiness race) — clean up host and fall back gracefully.
      try {
        lkTrack.detach(host);
      } catch {
        // Ignore.
      }
      host.srcObject = null;

      if (sourceVideoEl && typeof sourceVideoEl.requestPictureInPicture === 'function') {
        try {
          const pipWin = await sourceVideoEl.requestPictureInPicture();
          adoptExistingVideoPip(sourceVideoEl, lkTrack, target, pipWin);
          return true;
        } catch {
          // Fall through to Document PiP / popup fallback.
        }
      }
    }
  }

  if (isCallMiniWindowSupported()) {
    return openCallMiniWindow('manual', 'call', { target });
  }
  if (isSeparateCameraWindowSupported()) {
    return openCallMiniWindow('manual', 'call', {
      target,
      preferPopupWindow: true,
      width: SEPARATE_CAMERA_WINDOW_WIDTH,
      height: SEPARATE_CAMERA_WINDOW_HEIGHT,
    });
  }
  return false;
}

/**
 * Opens the exclusive camera/stream in a dedicated resizable OS/browser window
 * suitable for dragging to a second monitor and maximizing.
 */
export async function openDedicatedCameraWindow(target: CameraPipTarget): Promise<boolean> {
  if (activeSession) {
    teardownSession(true);
  }
  const preferPopupWindow = typeof window !== 'undefined' && !window.backspace;
  return openCallMiniWindow('manual', 'call', {
    target,
    preferPopupWindow,
    width: SEPARATE_CAMERA_WINDOW_WIDTH,
    height: SEPARATE_CAMERA_WINDOW_HEIGHT,
  });
}

/** Toggles exclusive floating PiP for `target`: closes if already active, otherwise opens. */
export async function toggleExclusiveCameraPip(
  target: CameraPipTarget,
  lkTrack: Track,
  sourceVideoEl?: HTMLVideoElement | null,
): Promise<boolean> {
  const videoPipTarget = useCameraPipStore.getState().target;
  if (isSameTarget(videoPipTarget, target)) {
    closeCameraPip();
    return false;
  }
  const mini = useCallMiniWindowStore.getState();
  if (mini.pipWindow && !mini.pipWindow.closed && isSameTarget(mini.lockedTarget, target)) {
    closeCallMiniWindow();
    return false;
  }
  return openExclusiveCameraPip(target, lkTrack, sourceVideoEl);
}

/** Test-only cleanup helper to remove the singleton offscreen host container. */
export function resetCameraPipHostForTests(): void {
  teardownSession(true);
  hostVideo?.remove();
  hostVideo = null;
  hostContainer?.remove();
  hostContainer = null;
}
