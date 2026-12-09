import { create } from 'zustand';
import { RemoteVideoTrack, type ElementInfo, type Track } from 'livekit-client';

/**
 * Call mini window: an always-on-top Document Picture-in-Picture window that
 * keeps an ongoing call (video or avatar, plus mic/camera/leave controls) in
 * view while the user is in another tab or app, the way messaging apps pop a
 * call out when you leave them.
 *
 * This module owns the window's lifecycle. The React view that fills it is
 * CallMiniWindow.tsx, which portals into `pipWindow.document.body`, so the
 * view runs in this document's JS realm and reads the same stores.
 *
 * Two backends provide the window:
 * - Browser: Document Picture-in-Picture (Chromium only: Chrome/Edge 116+).
 * - Desktop app: a same-origin `window.open('about:blank', CALL_MINI_WINDOW_NAME)`
 *   popup that main.ts turns into a frameless always-on-top BrowserWindow.
 *   Electron exposes the Document PiP API, but the window it creates is never
 *   shown (0x0, hidden), so it is not used there.
 * Without either, `isCallMiniWindowSupported()` is false and the feature is
 * simply absent.
 */

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
  preferInitialWindowPlacement?: boolean;
}

interface DocumentPictureInPictureApi extends EventTarget {
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
  readonly window: Window | null;
}

declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPictureApi;
  }
}

/** Popup target name main.ts recognises; keep in sync with desktop main.ts. */
export const CALL_MINI_WINDOW_NAME = 'backspace-call-mini';
export const CALL_MINI_WINDOW_WIDTH = 320;
export const CALL_MINI_WINDOW_HEIGHT = 240;
export const CAMERA_MINI_WINDOW_WIDTH = 480;
export const CAMERA_MINI_WINDOW_HEIGHT = 270;
export const SEPARATE_CAMERA_WINDOW_WIDTH = 640;
export const SEPARATE_CAMERA_WINDOW_HEIGHT = 360;

/** How the window came to be open; only an automatic one folds away on return. */
export type CallMiniWindowOrigin = 'auto' | 'manual';

/**
 * What the window shows: the call, or the study timer (the pomodoro kept on
 * top of other apps). One window serves both, since a page gets one Document
 * PiP window at a time.
 */
export type MiniWindowContent = 'call' | 'study';

/**
 * Locks the call mini window exclusively to one participant's camera or screen
 * share so navigating, returning to grid, or starting Watch Party cannot swap it.
 */
export interface MiniWindowTarget {
  identity: string;
  kind: 'camera' | 'screen';
}

export type MiniWindowBackend = 'document-pip' | 'popup';

export interface OpenCallMiniWindowOptions {
  target?: MiniWindowTarget | null;
  /** Open a resizable same-origin browser popup (useful on browsers without Document PiP or for a 2nd monitor). */
  preferPopupWindow?: boolean;
  width?: number;
  height?: number;
}

interface CallMiniWindowState {
  pipWindow: Window | null;
  origin: CallMiniWindowOrigin | null;
  content: MiniWindowContent;
  lockedTarget: MiniWindowTarget | null;
  backend: MiniWindowBackend | null;
  setContent: (content: MiniWindowContent) => void;
  setLockedTarget: (target: MiniWindowTarget | null) => void;
}

export const useCallMiniWindowStore = create<CallMiniWindowState>((set) => ({
  pipWindow: null,
  origin: null,
  content: 'call',
  lockedTarget: null,
  backend: null,
  setContent: (content) => set((s) => ({
    content,
    lockedTarget: content === 'call' ? s.lockedTarget : null,
  })),
  setLockedTarget: (lockedTarget) => set({ lockedTarget }),
}));

/** The desktop app's popup backend, when this build provides it. */
function hasDesktopBackend(): boolean {
  return window.backspace?.supportsCallMiniWindow === true;
}

export function isCallMiniWindowSupported(): boolean {
  if (typeof window === 'undefined') return false;
  // Inside the desktop app only its own backend counts: Electron's Document
  // PiP resolves to a window that never appears.
  if (window.backspace) return hasDesktopBackend();
  return window.isSecureContext
    && typeof window.documentPictureInPicture?.requestWindow === 'function';
}

/** Stops mirroring head changes into the open window; set while one is open. */
let stopStyleMirror: (() => void) | null = null;
/** Guards against a second requestWindow while the first is still resolving. */
let pendingOpen: Promise<boolean> | null = null;

function cloneStyleNode(node: Node, targetDoc: Document): Node | null {
  if (node instanceof HTMLStyleElement) {
    const style = targetDoc.createElement('style');
    style.textContent = node.textContent;
    for (const attr of Array.from(node.attributes)) style.setAttribute(attr.name, attr.value);
    return style;
  }
  if (node instanceof HTMLLinkElement && node.rel === 'stylesheet') {
    const link = targetDoc.createElement('link');
    link.rel = 'stylesheet';
    link.href = node.href;
    if (node.media) link.media = node.media;
    if (node.crossOrigin !== null) link.crossOrigin = node.crossOrigin;
    return link;
  }
  return null;
}

/**
 * Gives the PiP document the app's look: every stylesheet in <head> (Vite
 * injects <style> in dev and <link> in production) and the <html> attributes
 * that carry theme and interface-scale CSS variables. Head additions made later
 * (dev HMR, lazily loaded chunks' CSS) and <html> attribute changes (theme
 * switch) are mirrored for as long as the window stays open.
 */
function mirrorDocumentStyles(targetDoc: Document): () => void {
  const sourceHtml = document.documentElement;
  const targetHtml = targetDoc.documentElement;

  const copyHtmlAttributes = () => {
    for (const attr of Array.from(targetHtml.attributes)) targetHtml.removeAttribute(attr.name);
    for (const attr of Array.from(sourceHtml.attributes)) targetHtml.setAttribute(attr.name, attr.value);
  };
  copyHtmlAttributes();

  for (const node of Array.from(document.head.childNodes)) {
    const clone = cloneStyleNode(node, targetDoc);
    if (clone) targetDoc.head.appendChild(clone);
  }

  const headObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        const clone = cloneStyleNode(node, targetDoc);
        if (clone) targetDoc.head.appendChild(clone);
      }
    }
  });
  headObserver.observe(document.head, { childList: true });

  const htmlObserver = new MutationObserver(copyHtmlAttributes);
  htmlObserver.observe(sourceHtml, { attributes: true });

  return () => {
    headObserver.disconnect();
    htmlObserver.disconnect();
  };
}

function handlePipWindowGone(expectedWindow?: Window): void {
  const current = useCallMiniWindowStore.getState().pipWindow;
  if (expectedWindow && current !== expectedWindow) return;
  stopStyleMirror?.();
  stopStyleMirror = null;
  useCallMiniWindowStore.setState({
    pipWindow: null,
    origin: null,
    content: 'call',
    lockedTarget: null,
    backend: null,
  });
}

/** Styles a freshly opened window (either backend) and publishes it. */
function adoptMiniWindow(
  pipWindow: Window,
  origin: CallMiniWindowOrigin,
  content: MiniWindowContent,
  lockedTarget: MiniWindowTarget | null,
  backend: MiniWindowBackend,
): void {
  stopStyleMirror?.();
  stopStyleMirror = null;
  pipWindow.document.title = document.title;
  // Clear stale nodes if the browser reused an already-named popup window.
  pipWindow.document.head.innerHTML = '';
  pipWindow.document.body.innerHTML = '';
  stopStyleMirror = mirrorDocumentStyles(pipWindow.document);
  pipWindow.document.body.style.margin = '0';
  const onGone = () => handlePipWindowGone(pipWindow);
  pipWindow.addEventListener('pagehide', onGone, { once: true });
  pipWindow.addEventListener('beforeunload', onGone, { once: true });
  useCallMiniWindowStore.setState({ pipWindow, origin, content, lockedTarget, backend });
}

/**
 * Opens the mini window, or keeps the open one. Call it inside a user
 * activation (Document PiP requires one; the desktop popup does not): a click, the browser's `enterpictureinpicture` media-session
 * action, or the desktop app's gesture-flagged visibility signal. Resolves to
 * whether a window is open afterwards; never throws.
 */
export function openCallMiniWindow(
  origin: CallMiniWindowOrigin,
  content: MiniWindowContent = 'call',
  options?: OpenCallMiniWindowOptions,
): Promise<boolean> {
  const target = content === 'call' ? (options?.target ?? null) : null;
  const preferPopupWindow = options?.preferPopupWindow === true;
  const state = useCallMiniWindowStore.getState();
  const existing = state.pipWindow;
  if (existing && !existing.closed) {
    if (preferPopupWindow && state.backend !== 'popup') {
      closeCallMiniWindow();
    } else {
      // An automatic call pop-out never takes the window from the study timer.
      if (origin === 'manual') {
        useCallMiniWindowStore.setState({
          content,
          origin: 'manual',
          lockedTarget: target,
        });
        try {
          existing.focus();
        } catch {
          // Focus can be restricted across window types; ignore.
        }
      }
      return Promise.resolve(true);
    }
  }
  if (pendingOpen) return pendingOpen;

  const width = options?.width
    ?? (preferPopupWindow
      ? SEPARATE_CAMERA_WINDOW_WIDTH
      : target
        ? CAMERA_MINI_WINDOW_WIDTH
        : CALL_MINI_WINDOW_WIDTH);
  const height = options?.height
    ?? (preferPopupWindow
      ? SEPARATE_CAMERA_WINDOW_HEIGHT
      : target
        ? CAMERA_MINI_WINDOW_HEIGHT
        : CALL_MINI_WINDOW_HEIGHT);

  if (hasDesktopBackend()) {
    const popup = window.open(
      'about:blank',
      CALL_MINI_WINDOW_NAME,
      `popup,width=${width},height=${height}`,
    );
    if (!popup) return Promise.resolve(false);
    adoptMiniWindow(popup, origin, content, target, 'popup');
    return Promise.resolve(true);
  }

  // Inside an older desktop app without supportsCallMiniWindow, never open
  // a raw popup or broken Electron Document PiP window.
  if (typeof window !== 'undefined' && window.backspace) {
    return Promise.resolve(false);
  }

  if (preferPopupWindow && typeof window !== 'undefined' && typeof window.open === 'function') {
    const popup = window.open(
      'about:blank',
      CALL_MINI_WINDOW_NAME,
      `popup,resizable=yes,width=${width},height=${height}`,
    );
    if (popup) {
      adoptMiniWindow(popup, origin, content, target, 'popup');
      return Promise.resolve(true);
    }
    // Popup blocked — fall through to Document PiP if supported.
  }

  if (!isCallMiniWindowSupported()) return Promise.resolve(false);

  const api = window.documentPictureInPicture;
  if (!api) return Promise.resolve(false);
  pendingOpen = api
    .requestWindow({ width, height })
    .then((pipWindow) => {
      adoptMiniWindow(pipWindow, origin, content, target, 'document-pip');
      return true;
    })
    .catch((err: unknown) => {
      // NotAllowedError means the trigger carried no user activation, which
      // the browser decides; anything else is worth seeing.
      if (!(err instanceof DOMException && err.name === 'NotAllowedError')) {
        console.warn('[callMiniWindow] could not open the mini window', err);
      }
      return false;
    })
    .finally(() => {
      pendingOpen = null;
    });
  return pendingOpen;
}

/** Closes the mini window if one is open. */
export function closeCallMiniWindow(): void {
  const { pipWindow } = useCallMiniWindowStore.getState();
  if (!pipWindow) return;
  if (!pipWindow.closed) pipWindow.close();
  handlePipWindowGone(pipWindow);
}

/**
 * Brings the main app back to the front: the desktop window via the preload
 * bridge (an older app without it falls back), the browser tab via focus().
 */
export function focusMainWindow(): void {
  if (window.backspace?.showWindow) {
    window.backspace.showWindow();
  } else {
    window.focus();
  }
}

/**
 * The browser's automatic trigger. Chromium fires the `enterpictureinpicture`
 * media-session action when the user switches tabs while this page captures
 * the microphone or camera, granting the activation requestWindow needs.
 * TypeScript's DOM lib does not list the action yet, hence the widened type.
 * Returns whether the handler was accepted.
 */
export function setEnterPictureInPictureHandler(handler: (() => void) | null): boolean {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return false;
  const setActionHandler = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession) as (
    action: string,
    handler: (() => void) | null,
  ) => void;
  try {
    setActionHandler('enterpictureinpicture', handler);
    return true;
  } catch {
    // Browsers that do not know the action throw TypeError.
    return false;
  }
}

/**
 * Registers a LiveKit ElementInfo marked `pictureInPicture: true` on a video
 * element without attaching/detaching the track itself. Used both by
 * `attachToMiniWindow` and by native HTMLVideoElement Picture-in-Picture
 * (including adopted Opera/Chrome Video Popout elements) so LiveKit's adaptive
 * stream keeps sending full-quality video while the main tab is hidden or the
 * source tile is unmounted.
 */
export function observeTrackAsPictureInPicture(
  track: Track,
  videoEl: HTMLVideoElement,
  getDimensions?: () => { width: number; height: number },
): { stop: () => void; notifyResize: () => void } {
  if (!(track instanceof RemoteVideoTrack) || !track.isAdaptiveStream) {
    return { stop: () => {}, notifyResize: () => {} };
  }

  const ownerWindow = videoEl.ownerDocument?.defaultView;
  const ResizeObserverCtor = ownerWindow?.ResizeObserver
    ?? (typeof window !== 'undefined' ? window.ResizeObserver : undefined);
  let resizeObserver: ResizeObserver | null = null;
  const resolveDims = () => {
    const custom = getDimensions?.();
    if (custom && custom.width > 0 && custom.height > 0) return custom;
    return {
      width: videoEl.clientWidth > 1 ? videoEl.clientWidth : 960,
      height: videoEl.clientHeight > 1 ? videoEl.clientHeight : 540,
    };
  };
  const info: ElementInfo = {
    element: videoEl,
    width: () => resolveDims().width,
    height: () => resolveDims().height,
    visible: true,
    pictureInPicture: true,
    visibilityChangedAt: Date.now(),
    observe: () => {
      if (!ResizeObserverCtor) return;
      resizeObserver = new ResizeObserverCtor(() => info.handleResize?.());
      resizeObserver.observe(videoEl);
    },
    stopObserving: () => {
      resizeObserver?.disconnect();
      resizeObserver = null;
    },
  };
  track.observeElementInfo(info);
  return {
    stop: () => {
      track.stopObservingElementInfo(info);
    },
    notifyResize: () => {
      info.handleResize?.();
    },
  };
}

/**
 * Attaches a LiveKit video track to a <video> inside the mini window and keeps
 * it flowing while the main page is hidden. Returns the cleanup.
 *
 * With adaptive stream on, LiveKit pauses a remote video once the page that
 * owns the track is hidden, unless one of the track's elements reports
 * `pictureInPicture`. It recognises Document PiP windows by itself, but not
 * the desktop app's popup, and the whole point of the mini window is to be
 * seen while the main page is hidden. So remote tracks also get an
 * ElementInfo (LiveKit's public extension point for custom render targets)
 * that is always in picture-in-picture and sized after the element.
 */
export function attachToMiniWindow(track: Track, videoEl: HTMLVideoElement): () => void {
  track.attach(videoEl);
  const observation = observeTrackAsPictureInPicture(track, videoEl);
  return () => {
    observation.stop();
    track.detach(videoEl);
  };
}
