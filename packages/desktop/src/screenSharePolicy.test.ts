import { describe, it, expect, vi } from 'vitest';
import {
  screenSharePickerMode,
  isPendingSelectionFresh,
  screenEnumerationDecision,
  canPreselectScreenSource,
  canStartSystemAudioLoopback,
  canSetSystemAudioLoopbackGain,
  ScreenShareSessionTracker,
  OriginPermissionConsent,
  PENDING_SCREEN_SELECTION_TTL_MS,
  SCREEN_SOURCES_CACHE_MS,
} from './screenSharePolicy';

describe('screenSharePickerMode', () => {
  it('lists sources in-app on macOS and Windows whatever the environment says', () => {
    expect(screenSharePickerMode('darwin', { XDG_SESSION_TYPE: 'wayland' })).toBe('app');
    expect(screenSharePickerMode('win32', { WAYLAND_DISPLAY: 'wayland-0' })).toBe('app');
  });

  it('defers to the system picker on a Wayland session', () => {
    expect(screenSharePickerMode('linux', { XDG_SESSION_TYPE: 'wayland' })).toBe('system');
    expect(screenSharePickerMode('linux', { XDG_SESSION_TYPE: 'Wayland' })).toBe('system');
    expect(screenSharePickerMode('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe('system');
  });

  it('lists sources in-app on X11, including XWayland where WAYLAND_DISPLAY is still set', () => {
    expect(screenSharePickerMode('linux', { XDG_SESSION_TYPE: 'x11' })).toBe('app');
    expect(screenSharePickerMode('linux', { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0' })).toBe('app');
    expect(screenSharePickerMode('linux', {})).toBe('app');
  });
});

describe('isPendingSelectionFresh', () => {
  const pending = { sourceId: 'screen:0:0', shareAudio: false, at: 1_000 };

  it('rejects the absent selection', () => {
    expect(isPendingSelectionFresh(null, 1_000)).toBe(false);
  });

  it('accepts a selection inside the TTL', () => {
    expect(isPendingSelectionFresh(pending, 1_000)).toBe(true);
    expect(isPendingSelectionFresh(pending, 1_000 + PENDING_SCREEN_SELECTION_TTL_MS)).toBe(true);
  });

  it('rejects a selection past the TTL, so it cannot hijack a later share', () => {
    expect(isPendingSelectionFresh(pending, 1_000 + PENDING_SCREEN_SELECTION_TTL_MS + 1)).toBe(false);
  });
});

describe('screenEnumerationDecision', () => {
  const base = { fromMainWindow: true, windowFocused: true, lastEnumeratedAt: null, now: 10_000 };

  it('enumerates for the focused app window', () => {
    expect(screenEnumerationDecision(base)).toBe('enumerate');
  });

  it('denies any sender that is not the app window', () => {
    expect(screenEnumerationDecision({ ...base, fromMainWindow: false })).toBe('deny');
  });

  it('never takes a fresh capture while the app is in the background', () => {
    expect(screenEnumerationDecision({ ...base, windowFocused: false })).toBe('serve-cache');
  });

  it('serves the last snapshot to a caller polling inside the cache window', () => {
    expect(screenEnumerationDecision({ ...base, lastEnumeratedAt: 10_000 - (SCREEN_SOURCES_CACHE_MS - 1) }))
      .toBe('serve-cache');
  });

  it('enumerates again once the cache window has passed', () => {
    expect(screenEnumerationDecision({ ...base, lastEnumeratedAt: 10_000 - SCREEN_SOURCES_CACHE_MS }))
      .toBe('enumerate');
  });
});

describe('canPreselectScreenSource (D-01)', () => {
  it('requires main window, focus, and a non-empty string sourceId', () => {
    expect(canPreselectScreenSource({ fromMainWindow: true, windowFocused: true, sourceId: 'screen:0:0' })).toBe(true);
    expect(canPreselectScreenSource({ fromMainWindow: true, windowFocused: false, sourceId: 'screen:0:0' })).toBe(false);
    expect(canPreselectScreenSource({ fromMainWindow: false, windowFocused: true, sourceId: 'screen:0:0' })).toBe(false);
    expect(canPreselectScreenSource({ fromMainWindow: true, windowFocused: true, sourceId: '' })).toBe(false);
    expect(canPreselectScreenSource({ fromMainWindow: true, windowFocused: true, sourceId: '   ' })).toBe(false);
    expect(canPreselectScreenSource({ fromMainWindow: true, windowFocused: true, sourceId: null })).toBe(false);
  });
});

describe('ScreenShareSessionTracker & system-audio loopback gates (D-01)', () => {
  it('rejects system-audio-loopback-start when there is no active approved screen-share session', () => {
    const tracker = new ScreenShareSessionTracker();
    expect(canStartSystemAudioLoopback({
      fromMainWindow: true,
      windowFocused: true,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
    })).toBe(false);
  });

  it('allows loopback start & gain only for the focused main window matching the active share origin', () => {
    const tracker = new ScreenShareSessionTracker();
    const session = tracker.markApproved('https://chat.example.com', 'screen:0:0', 1_000);

    expect(canStartSystemAudioLoopback({
      fromMainWindow: true,
      windowFocused: true,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
    })).toBe(true);

    // Unfocused or different origin or non-main-window must be rejected
    expect(canStartSystemAudioLoopback({
      fromMainWindow: true,
      windowFocused: false,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
    })).toBe(false);
    expect(canStartSystemAudioLoopback({
      fromMainWindow: true,
      windowFocused: true,
      senderOrigin: 'https://evil.example.net',
      activeSession: tracker.getActive(),
    })).toBe(false);
    expect(canStartSystemAudioLoopback({
      fromMainWindow: false,
      windowFocused: true,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
    })).toBe(false);

    // Gain requires an attached loopback capture as well as active session + focus
    expect(canSetSystemAudioLoopbackGain({
      fromMainWindow: true,
      windowFocused: true,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
      hasActiveLoopback: tracker.hasActiveLoopbackForCurrentSession(),
    })).toBe(false);

    expect(tracker.attachLoopbackCapture(1, session.seq)).toBe(true);
    expect(canSetSystemAudioLoopbackGain({
      fromMainWindow: true,
      windowFocused: true,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
      hasActiveLoopback: tracker.hasActiveLoopbackForCurrentSession(),
    })).toBe(true);
    expect(canSetSystemAudioLoopbackGain({
      fromMainWindow: true,
      windowFocused: false,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
      hasActiveLoopback: tracker.hasActiveLoopbackForCurrentSession(),
    })).toBe(false);

    // Detaching the only capture clears the session so a later unprompted start is blocked
    tracker.detachLoopbackCapture(1);
    expect(tracker.getActive()).toBeNull();
    expect(canStartSystemAudioLoopback({
      fromMainWindow: true,
      windowFocused: true,
      senderOrigin: 'https://chat.example.com',
      activeSession: tracker.getActive(),
    })).toBe(false);
  });

  it('keeps a restaged screen-share session alive when stopping the previous capture and clears all on navigation', () => {
    const tracker = new ScreenShareSessionTracker();
    const first = tracker.markApproved('https://chat.example.com', 'window:10:0', 1_000);
    expect(tracker.attachLoopbackCapture(1, first.seq)).toBe(true);

    const second = tracker.markApproved('https://chat.example.com', 'window:20:0', 2_000);
    expect(tracker.attachLoopbackCapture(2, second.seq)).toBe(true);
    // Stopping capture #1 (belonging to first session) does not clear second session
    tracker.detachLoopbackCapture(1);
    expect(tracker.getActive()?.seq).toBe(second.seq);
    expect(tracker.hasActiveLoopbackForCurrentSession()).toBe(true);

    // Navigation / crash / close clears everything
    tracker.clear();
    expect(tracker.getActive()).toBeNull();
    expect(tracker.hasActiveLoopbackForCurrentSession()).toBe(false);
    // Stale attach from before navigation is rejected
    expect(tracker.attachLoopbackCapture(3, second.seq)).toBe(false);
  });
});

describe('OriginPermissionConsent (D-01)', () => {
  it('prompts once per origin+permission, caches both allow and deny, and isolates origins and permissions', async () => {
    const consent = new OriginPermissionConsent();
    const prompt = vi.fn(async (origin: string, perm: 'media' | 'display-capture') => {
      return origin === 'https://trusted.example' && perm === 'media';
    });

    expect(consent.isGranted('https://trusted.example', 'media')).toBe(false);
    expect(await consent.request('https://trusted.example', 'media', prompt)).toBe(true);
    expect(consent.isGranted('https://trusted.example', 'media')).toBe(true);
    // Cached hit does not re-prompt
    expect(await consent.request('https://trusted.example', 'media', prompt)).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(1);

    // Different permission on same origin prompts separately
    expect(await consent.request('https://trusted.example', 'display-capture', prompt)).toBe(false);
    expect(consent.isGranted('https://trusted.example', 'display-capture')).toBe(false);
    expect(await consent.request('https://trusted.example', 'display-capture', prompt)).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(2);

    // Different origin prompts separately and does not inherit consent
    expect(await consent.request('https://evil.example', 'media', prompt)).toBe(false);
    expect(consent.isGranted('https://evil.example', 'media')).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  it('coalesces concurrent prompts for the same origin+permission and fails closed on prompt errors', async () => {
    const consent = new OriginPermissionConsent();
    let resolvePrompt!: (v: boolean) => void;
    const prompt = vi.fn(
      () => new Promise<boolean>((resolve) => { resolvePrompt = resolve; }),
    );

    const p1 = consent.request('https://chat.example', 'media', prompt);
    const p2 = consent.request('https://chat.example', 'media', prompt);
    expect(prompt).toHaveBeenCalledTimes(1);
    resolvePrompt(true);
    expect(await Promise.all([p1, p2])).toEqual([true, true]);

    const failing = vi.fn(async () => { throw new Error('window closed'); });
    expect(await consent.request('https://err.example', 'display-capture', failing)).toBe(false);
    expect(consent.getCached('https://err.example', 'display-capture')).toBeUndefined();
  });
});
