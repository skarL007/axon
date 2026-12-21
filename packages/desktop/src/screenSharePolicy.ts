/**
 * Screen-share policy — the decisions behind the screen-share IPC, kept pure
 * so they can be tested without an Electron session.
 *
 * `main.ts` owns the state (the pending preselection, the last enumeration and
 * its timestamp) and the side effects (`desktopCapturer`, the display-media
 * callback); this module only answers the questions.
 */

export type ScreenSharePickerMode = 'app' | 'system';

/**
 * Who picks the source. On a Wayland session the compositor's screencast
 * portal does: `desktopCapturer.getSources()` opens the portal dialog and
 * returns only what the user chose there, so an in-app grid is pointless and
 * listing sources up front would prompt the user on every open. The renderer
 * then shows a "choose" card that triggers the portal on click, like a browser.
 * X11, macOS and Windows list everything without a prompt.
 *
 * This reads the session type, which is a guess: the app can run under XWayland
 * inside a Wayland session, where the capture stack behaves like X11. A wrong
 * guess costs one extra click — the renderer's prompted fallback handles the
 * source list arriving after the request instead of before it.
 */
export function screenSharePickerMode(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ScreenSharePickerMode {
  if (platform !== 'linux') return 'app';
  const sessionType = (env.XDG_SESSION_TYPE ?? '').toLowerCase();
  if (sessionType === 'wayland' || (!!env.WAYLAND_DISPLAY && sessionType !== 'x11')) return 'system';
  return 'app';
}

export interface PendingScreenSelection {
  sourceId: string;
  shareAudio: boolean;
  at: number;
}

/** A preselection older than this is stale: the setup screen was closed without starting. */
export const PENDING_SCREEN_SELECTION_TTL_MS = 30_000;

/** A preselection is only good for the request it was armed for, and only briefly. */
export function isPendingSelectionFresh(
  pending: PendingScreenSelection | null,
  now: number,
): boolean {
  if (!pending) return false;
  return now - pending.at <= PENDING_SCREEN_SELECTION_TTL_MS;
}

/**
 * How long a serialized enumeration stands in for a fresh one. The setup screen
 * enumerates once per open, so no legitimate flow ever notices the window.
 */
export const SCREEN_SOURCES_CACHE_MS = 1_000;

export type ScreenEnumerationDecision = 'enumerate' | 'serve-cache' | 'deny';

/**
 * Whether a `get-screen-sources` call may take a fresh capture.
 *
 * Every enumeration returns thumbnail pixels of every open window, and the
 * renderer runs the instance's web client, which is remote code. Before the
 * setup screen existed that pixel data only ever reached the renderer as the
 * result of a `getDisplayMedia()` call, which Chromium gates behind transient
 * activation; an IPC handler has no such gate, so the policy is:
 *
 *   - only the app's own window may ask at all;
 *   - only while that window is focused, so a page polling on a timer cannot
 *     photograph whatever the user has since switched to;
 *   - and not faster than the cache window, so a poll that does slip through
 *     gets the snapshot it already has rather than a new one.
 *
 * None of this is a substitute for trusting the instance you connect to; it
 * bounds what a hostile or compromised web client can collect silently.
 */
export function screenEnumerationDecision(input: {
  fromMainWindow: boolean;
  windowFocused: boolean;
  lastEnumeratedAt: number | null;
  now: number;
}): ScreenEnumerationDecision {
  if (!input.fromMainWindow) return 'deny';
  if (!input.windowFocused) return 'serve-cache';
  if (input.lastEnumeratedAt !== null && input.now - input.lastEnumeratedAt < SCREEN_SOURCES_CACHE_MS) {
    return 'serve-cache';
  }
  return 'enumerate';
}

/**
 * Whether `screen-share-preselect` may arm a pending capture source.
 * Requires the main window's top-level frame, window focus (so an unfocused
 * background page cannot pre-arm a silent capture), and a non-empty string id.
 */
export function canPreselectScreenSource(input: {
  fromMainWindow: boolean;
  windowFocused: boolean;
  sourceId: unknown;
}): boolean {
  return (
    input.fromMainWindow &&
    input.windowFocused &&
    typeof input.sourceId === 'string' &&
    input.sourceId.trim().length > 0
  );
}

export interface ActiveScreenShareSession {
  seq: number;
  origin: string;
  sourceId: string;
  startedAt: number;
}

/**
 * Tracks the currently active user-approved screen-share session granted by
 * `setDisplayMediaRequestHandler` in the main process, along with which native
 * loopback captures belong to it.
 *
 * Cleared when:
 * - all loopback captures belonging to the active share stop/end,
 * - the main frame navigates away, crashes, or closes.
 */
export class ScreenShareSessionTracker {
  private seq = 0;
  private active: ActiveScreenShareSession | null = null;
  private readonly loopbackCaptures = new Map<number, number>();

  getActive(): ActiveScreenShareSession | null {
    return this.active;
  }

  markApproved(origin: string, sourceId: string, now: number): ActiveScreenShareSession {
    this.seq += 1;
    this.active = { seq: this.seq, origin, sourceId, startedAt: now };
    return this.active;
  }

  attachLoopbackCapture(captureId: number, sessionSeq: number): boolean {
    if (!this.active || this.active.seq !== sessionSeq) return false;
    this.loopbackCaptures.set(captureId, sessionSeq);
    return true;
  }

  hasActiveLoopbackForCurrentSession(): boolean {
    if (!this.active) return false;
    for (const seq of this.loopbackCaptures.values()) {
      if (seq === this.active.seq) return true;
    }
    return false;
  }

  detachLoopbackCapture(captureId: number): void {
    const seq = this.loopbackCaptures.get(captureId);
    if (seq === undefined) return;
    this.loopbackCaptures.delete(captureId);
    if (this.active && this.active.seq === seq && !this.hasActiveLoopbackForCurrentSession()) {
      this.active = null;
    }
  }

  clear(): void {
    this.active = null;
    this.loopbackCaptures.clear();
  }
}

/**
 * Whether `system-audio-loopback-start` is permitted.
 * Requires main-window top-level frame, window focus, and an active
 * user-approved screen-share session owned by the same origin.
 */
export function canStartSystemAudioLoopback(input: {
  fromMainWindow: boolean;
  windowFocused: boolean;
  senderOrigin: string | null;
  activeSession: ActiveScreenShareSession | null;
}): boolean {
  if (!input.fromMainWindow || !input.windowFocused) return false;
  if (!input.activeSession || !input.senderOrigin) return false;
  return input.activeSession.origin === input.senderOrigin;
}

/**
 * Whether `system-audio-loopback-set-gain` is permitted.
 * Requires main-window top-level frame, window focus, an active user-approved
 * screen-share session for the same origin, and a live loopback capture.
 */
export function canSetSystemAudioLoopbackGain(input: {
  fromMainWindow: boolean;
  windowFocused: boolean;
  senderOrigin: string | null;
  activeSession: ActiveScreenShareSession | null;
  hasActiveLoopback: boolean;
}): boolean {
  if (!canStartSystemAudioLoopback(input)) return false;
  return input.hasActiveLoopback;
}

export type PromptedPermission = 'media' | 'display-capture';

/**
 * Main-process per-origin session consent cache for sensitive media/screen
 * permissions. Coalesces concurrent prompts for the same `(origin, permission)`
 * so a remote page cannot stack dialogs or silently activate webcam/mic/screen
 * capture on a newly connected server without explicit user consent.
 */
export class OriginPermissionConsent {
  private readonly cache = new Map<string, boolean>();
  private readonly inflight = new Map<string, Promise<boolean>>();

  private key(origin: string, permission: PromptedPermission): string {
    return `${origin}|${permission}`;
  }

  getCached(origin: string, permission: PromptedPermission): boolean | undefined {
    return this.cache.get(this.key(origin, permission));
  }

  isGranted(origin: string, permission: PromptedPermission): boolean {
    return this.cache.get(this.key(origin, permission)) === true;
  }

  request(
    origin: string,
    permission: PromptedPermission,
    promptUser: (origin: string, permission: PromptedPermission) => Promise<boolean>,
  ): Promise<boolean> {
    const k = this.key(origin, permission);
    const cached = this.cache.get(k);
    if (cached !== undefined) return Promise.resolve(cached);
    const existing = this.inflight.get(k);
    if (existing) return existing;

    let promptPromise: Promise<boolean>;
    try {
      promptPromise = Promise.resolve(promptUser(origin, permission));
    } catch {
      return Promise.resolve(false);
    }

    const promise = promptPromise
      .then((granted) => {
        const decision = granted === true;
        this.cache.set(k, decision);
        return decision;
      })
      .catch(() => false)
      .finally(() => {
        this.inflight.delete(k);
      });

    this.inflight.set(k, promise);
    return promise;
  }

  clear(): void {
    this.cache.clear();
  }
}
