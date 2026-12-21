import { describe, it, expect } from 'vitest';
import {
  isFromMainWindow,
  isFromBundledPage,
  isRemoteHttpOrigin,
  safeHttpOrigin,
  sanitizeBadgeCount,
  sanitizeConnectedOrigins,
  sanitizeDeepLink,
  sanitizeNotificationPayload,
  validateExternalHttpUrl,
  isPermissionOriginAllowed,
  resolveWindowsSystemBinary,
  MAX_BADGE_COUNT,
  MAX_CONNECTED_ORIGINS,
  MAX_DEEP_LINK_LENGTH,
  MAX_NOTIFICATION_BODY,
  MAX_NOTIFICATION_TITLE,
} from './ipcSender';

const mainFrame = { parent: null, url: 'https://chat.example.com/app' };
const contents = { id: 1, mainFrame };
const win = (destroyed = false) => ({ isDestroyed: () => destroyed, webContents: contents });

describe('isFromMainWindow', () => {
  it('accepts the main window\'s own top-level mainFrame', () => {
    expect(isFromMainWindow(contents, mainFrame, win())).toBe(true);
  });

  it('fails closed when senderFrame is null or undefined', () => {
    expect(isFromMainWindow(contents, null, win())).toBe(false);
    expect(isFromMainWindow(contents, undefined, win())).toBe(false);
  });

  it('refuses a detached/stale top-level frame whose reference is not sender.mainFrame', () => {
    const staleFrame = { parent: null, url: 'https://chat.example.com/old' };
    expect(isFromMainWindow(contents, staleFrame, win())).toBe(false);
    const noMainFrameContents = { id: 1, mainFrame: null };
    expect(isFromMainWindow(noMainFrameContents, { parent: null }, { isDestroyed: () => false, webContents: noMainFrameContents })).toBe(false);
  });

  it('refuses another window', () => {
    expect(isFromMainWindow({ id: 2, mainFrame }, mainFrame, win())).toBe(false);
  });

  it('refuses an iframe inside the main page', () => {
    expect(isFromMainWindow(contents, { parent: { top: true } }, win())).toBe(false);
  });

  it('refuses everything while there is no live main window', () => {
    expect(isFromMainWindow(contents, mainFrame, null)).toBe(false);
    expect(isFromMainWindow(contents, mainFrame, undefined)).toBe(false);
    expect(isFromMainWindow(contents, mainFrame, win(true))).toBe(false);
  });

  it('refuses a missing sender', () => {
    expect(isFromMainWindow(undefined, mainFrame, win())).toBe(false);
  });
});

describe('isFromBundledPage (frame URL lock for set-instance-url & recovery-action)', () => {
  const pickerUrl = 'file:///C:/Program%20Files/Axon/resources/instance-picker.html';
  const recoveryUrl = 'file:///C:/Program%20Files/Axon/resources/recovery.html';
  const makeBundled = (frame: { parent: unknown; url?: string }) => {
    const wc = { id: 10, mainFrame: frame.parent === null ? frame : mainFrame };
    return { wc, window: { isDestroyed: () => false, webContents: wc } };
  };

  it('accepts exact bundled page URL with or without query/hash', () => {
    for (const [url, expected] of [
      [pickerUrl, pickerUrl],
      [`${pickerUrl}?lang=pt-BR#top`, pickerUrl],
      [`${recoveryUrl}?lang=en`, recoveryUrl],
    ] as const) {
      const frame = { parent: null, url };
      const { wc, window } = makeBundled(frame);
      expect(isFromBundledPage(wc, frame, window, expected)).toBe(true);
    }
  });

  it('rejects a loaded remote web instance attempting to call set-instance-url or recovery-action', () => {
    const remoteFrame = { parent: null, url: 'https://chat.example.com/channels/1' };
    const { wc, window } = makeBundled(remoteFrame);
    expect(isFromBundledPage(wc, remoteFrame, window, pickerUrl)).toBe(false);
    expect(isFromBundledPage(wc, remoteFrame, window, recoveryUrl)).toBe(false);
  });

  it('rejects a different bundled file:// page, iframes, and missing frames', () => {
    const recFrame = { parent: null, url: recoveryUrl };
    const { wc: recWc, window: recWin } = makeBundled(recFrame);
    expect(isFromBundledPage(recWc, recFrame, recWin, pickerUrl)).toBe(false);

    const pickFrame = { parent: null, url: pickerUrl };
    const { wc: pickWc, window: pickWin } = makeBundled(pickFrame);
    expect(isFromBundledPage(pickWc, pickFrame, pickWin, recoveryUrl)).toBe(false);

    expect(isFromBundledPage(pickWc, { parent: { top: true }, url: pickerUrl }, pickWin, pickerUrl)).toBe(false);
    expect(isFromBundledPage(pickWc, null, pickWin, pickerUrl)).toBe(false);
    expect(isFromBundledPage(pickWc, { parent: null }, pickWin, pickerUrl)).toBe(false);
  });
});

describe('sanitizeConnectedOrigins', () => {
  it('accepts https and loopback http origins, strips paths, deduplicates, and enforces cap', () => {
    const result = sanitizeConnectedOrigins([
      'https://chat.example.com/some/path',
      'https://chat.example.com',
      'http://127.0.0.1:8130/app',
      'http://localhost:3005',
      'http://evil.example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pass@creds.example.com',
      123,
    ]);
    expect(result).toEqual([
      'https://chat.example.com',
      'http://127.0.0.1:8130',
      'http://localhost:3005',
    ]);

    const flooded = Array.from({ length: MAX_CONNECTED_ORIGINS + 30 }, (_, i) => `https://peer-${i}.example.com`);
    expect(sanitizeConnectedOrigins(flooded)).toHaveLength(MAX_CONNECTED_ORIGINS);
    expect(sanitizeConnectedOrigins('not-an-array')).toBeNull();
  });
});

describe('validateExternalHttpUrl', () => {
  it('accepts well-formed http/https URLs and rejects malformed, credentialed, or non-http schemes', () => {
    expect(validateExternalHttpUrl('https://github.com/skarL007/axon')).toBe('https://github.com/skarL007/axon');
    expect(validateExternalHttpUrl('http://127.0.0.1:8130/join/abc')).toBe('http://127.0.0.1:8130/join/abc');
    expect(validateExternalHttpUrl('javascript:alert(1)')).toBeNull();
    expect(validateExternalHttpUrl('file:///etc/passwd')).toBeNull();
    expect(validateExternalHttpUrl('axon://join/123')).toBeNull();
    expect(validateExternalHttpUrl('http://')).toBeNull();
    expect(validateExternalHttpUrl('https://user:pass@example.com')).toBeNull();
    expect(validateExternalHttpUrl(null)).toBeNull();
  });
});

describe('isPermissionOriginAllowed', () => {
  it('allows current connected instance or explicitly trusted user-selected origin and denies foreign, remote http, or file origins', () => {
    const trusted = new Set(['https://selected.example.com']);
    expect(isPermissionOriginAllowed('https://chat.example.com/call', 'https://chat.example.com/channels/1', trusted)).toBe(true);
    expect(isPermissionOriginAllowed('https://selected.example.com', 'https://chat.example.com/channels/1', trusted)).toBe(true);
    expect(isPermissionOriginAllowed('http://127.0.0.1:8130/call', 'http://127.0.0.1:8130/app', trusted)).toBe(true);
    // Remote renderer-reported origin not in trusted set is denied (D-02)
    expect(isPermissionOriginAllowed('https://renderer-claimed-peer.example.net', 'https://chat.example.com/channels/1', trusted)).toBe(false);
    // Non-loopback plaintext HTTP is denied even if passed
    expect(isPermissionOriginAllowed('http://remote.example.com/call', 'http://remote.example.com/app', new Set(['http://remote.example.com']))).toBe(false);
    expect(isPermissionOriginAllowed('https://user:pass@chat.example.com', 'https://chat.example.com/app', trusted)).toBe(false);
    expect(isPermissionOriginAllowed('file:///C:/picker.html', 'file:///C:/picker.html', trusted)).toBe(false);
    expect(isPermissionOriginAllowed('', 'https://chat.example.com', trusted)).toBe(false);
  });
});

describe('safeHttpOrigin & isRemoteHttpOrigin', () => {
  it('safely extracts http/https origins without throwing on invalid or file:// URLs', () => {
    expect(safeHttpOrigin('https://chat.example.com/room/1')).toBe('https://chat.example.com');
    expect(safeHttpOrigin('http://127.0.0.1:8130/app')).toBe('http://127.0.0.1:8130');
    expect(safeHttpOrigin('file:///C:/Axon/resources/instance-picker.html')).toBeNull();
    expect(safeHttpOrigin('about:blank')).toBeNull();
    expect(safeHttpOrigin('not a url')).toBeNull();
    expect(safeHttpOrigin('')).toBeNull();
    expect(isRemoteHttpOrigin('https://chat.example.com')).toBe(true);
    expect(isRemoteHttpOrigin('file:///C:/Axon/recovery.html')).toBe(false);
  });
});

describe('sanitizeBadgeCount', () => {
  it('accepts integers in 0..9999 (clamping large integers) and rejects invalid values', () => {
    expect(sanitizeBadgeCount(0)).toBe(0);
    expect(sanitizeBadgeCount(42)).toBe(42);
    expect(sanitizeBadgeCount(MAX_BADGE_COUNT)).toBe(MAX_BADGE_COUNT);
    expect(sanitizeBadgeCount(MAX_BADGE_COUNT + 500)).toBe(MAX_BADGE_COUNT);
    expect(sanitizeBadgeCount(-1)).toBeNull();
    expect(sanitizeBadgeCount(1.5)).toBeNull();
    expect(sanitizeBadgeCount(Number.NaN)).toBeNull();
    expect(sanitizeBadgeCount(Number.POSITIVE_INFINITY)).toBeNull();
    expect(sanitizeBadgeCount('5')).toBeNull();
    expect(sanitizeBadgeCount(null)).toBeNull();
  });
});

describe('sanitizeNotificationPayload', () => {
  it('validates plain objects, bounds title/body/options, strips NULs, and rejects malformed payloads', () => {
    expect(sanitizeNotificationPayload(null)).toBeNull();
    expect(sanitizeNotificationPayload('hello')).toBeNull();
    expect(sanitizeNotificationPayload([])).toBeNull();
    expect(sanitizeNotificationPayload({ title: 123, body: 'ok' })).toBeNull();
    expect(sanitizeNotificationPayload({ title: 'ok', body: null })).toBeNull();
    expect(sanitizeNotificationPayload({ title: 'ok', body: 'msg', options: 'bad' })).toBeNull();
    expect(sanitizeNotificationPayload({ title: 'ok', body: 'msg', options: { channelId: 42 } })).toBeNull();

    const clean = sanitizeNotificationPayload({
      title: `A\0${'x'.repeat(MAX_NOTIFICATION_TITLE + 20)}`,
      body: 'y'.repeat(MAX_NOTIFICATION_BODY + 50),
      options: { channelId: 'ch-1', spaceId: 'sp-2', extra: 'ignored' },
    });
    expect(clean).not.toBeNull();
    expect(clean!.title).toHaveLength(MAX_NOTIFICATION_TITLE);
    expect(clean!.title).not.toContain('\0');
    expect(clean!.body).toHaveLength(MAX_NOTIFICATION_BODY);
    expect(clean!.options).toEqual({ channelId: 'ch-1', spaceId: 'sp-2' });
  });
});

describe('sanitizeDeepLink', () => {
  it('normalizes axon:// case-insensitively and rejects control chars, oversized links, or other schemes', () => {
    expect(sanitizeDeepLink('axon://join/abc123')).toBe('axon://join/abc123');
    expect(sanitizeDeepLink('AXON://Join/ABC?x=1')).toBe('axon://Join/ABC?x=1');
    expect(sanitizeDeepLink('  AxOn://space/42  ')).toBe('axon://space/42');
    expect(sanitizeDeepLink('https://example.com')).toBeNull();
    expect(sanitizeDeepLink('javascript:alert(1)')).toBeNull();
    expect(sanitizeDeepLink('axon://join/bad\r\nheader')).toBeNull();
    expect(sanitizeDeepLink('axon://join/bad\0null')).toBeNull();
    expect(sanitizeDeepLink('axon://join/bad\x7fdel')).toBeNull();
    expect(sanitizeDeepLink('axon://join/bad\x85c1')).toBeNull();
    expect(sanitizeDeepLink(`axon://join/${'a'.repeat(MAX_DEEP_LINK_LENGTH)}`)).toBeNull();
    expect(sanitizeDeepLink(null)).toBeNull();
  });
});

describe('resolveWindowsSystemBinary', () => {
  it('resolves absolute System32 paths and fails closed on missing/relative SystemRoot or traversal names', () => {
    expect(resolveWindowsSystemBinary('tasklist.exe', 'C:\\Windows')).toBe('C:\\Windows\\System32\\tasklist.exe');
    expect(resolveWindowsSystemBinary('wsl.exe', 'D:\\Windows')).toBe('D:\\Windows\\System32\\wsl.exe');
    expect(resolveWindowsSystemBinary('wsl.exe', '')).toBeNull();
    expect(resolveWindowsSystemBinary('wsl.exe', '\\Windows')).toBeNull();
    expect(resolveWindowsSystemBinary('wsl.exe', 'Windows')).toBeNull();
    expect(resolveWindowsSystemBinary('..\\evil.exe', 'C:\\Windows')).toBeNull();
  });
});
