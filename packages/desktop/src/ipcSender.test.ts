import { describe, it, expect } from 'vitest';
import {
  isFromMainWindow,
  isFromBundledPage,
  sanitizeConnectedOrigins,
  validateExternalHttpUrl,
  isPermissionOriginAllowed,
  resolveWindowsSystemBinary,
  MAX_CONNECTED_ORIGINS,
} from './ipcSender';

const contents = { id: 1 };
const win = (destroyed = false) => ({ isDestroyed: () => destroyed, webContents: contents });

describe('isFromMainWindow', () => {
  it('accepts the main window\'s own top-level page', () => {
    expect(isFromMainWindow(contents, { parent: null }, win())).toBe(true);
  });

  it('fails closed when senderFrame is null or undefined', () => {
    expect(isFromMainWindow(contents, null, win())).toBe(false);
    expect(isFromMainWindow(contents, undefined, win())).toBe(false);
  });

  it('refuses another window', () => {
    expect(isFromMainWindow({ id: 2 }, { parent: null }, win())).toBe(false);
  });

  it('refuses an iframe inside the main page', () => {
    expect(isFromMainWindow(contents, { parent: { top: true } }, win())).toBe(false);
  });

  it('refuses everything while there is no live main window', () => {
    expect(isFromMainWindow(contents, { parent: null }, null)).toBe(false);
    expect(isFromMainWindow(contents, { parent: null }, undefined)).toBe(false);
    expect(isFromMainWindow(contents, { parent: null }, win(true))).toBe(false);
  });

  it('refuses a missing sender', () => {
    expect(isFromMainWindow(undefined, { parent: null }, win())).toBe(false);
  });
});

describe('isFromBundledPage (frame URL lock for set-instance-url & recovery-action)', () => {
  const pickerUrl = 'file:///C:/Program%20Files/Axon/resources/instance-picker.html';
  const recoveryUrl = 'file:///C:/Program%20Files/Axon/resources/recovery.html';

  it('accepts exact bundled page URL with or without query/hash', () => {
    expect(isFromBundledPage(contents, { parent: null, url: pickerUrl }, win(), pickerUrl)).toBe(true);
    expect(isFromBundledPage(contents, { parent: null, url: `${pickerUrl}?lang=pt-BR#top` }, win(), pickerUrl)).toBe(true);
    expect(isFromBundledPage(contents, { parent: null, url: `${recoveryUrl}?lang=en` }, win(), recoveryUrl)).toBe(true);
  });

  it('rejects a loaded remote web instance attempting to call set-instance-url or recovery-action', () => {
    expect(isFromBundledPage(contents, { parent: null, url: 'https://chat.example.com/channels/1' }, win(), pickerUrl)).toBe(false);
    expect(isFromBundledPage(contents, { parent: null, url: 'https://chat.example.com/channels/1' }, win(), recoveryUrl)).toBe(false);
  });

  it('rejects a different bundled file:// page, iframes, and missing frames', () => {
    expect(isFromBundledPage(contents, { parent: null, url: recoveryUrl }, win(), pickerUrl)).toBe(false);
    expect(isFromBundledPage(contents, { parent: null, url: pickerUrl }, win(), recoveryUrl)).toBe(false);
    expect(isFromBundledPage(contents, { parent: { top: true }, url: pickerUrl }, win(), pickerUrl)).toBe(false);
    expect(isFromBundledPage(contents, null, win(), pickerUrl)).toBe(false);
    expect(isFromBundledPage(contents, { parent: null }, win(), pickerUrl)).toBe(false);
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
  it('allows current connected instance or allowlisted peer and denies foreign or file origins', () => {
    const known = new Set(['https://peer.example.com']);
    expect(isPermissionOriginAllowed('https://chat.example.com/call', 'https://chat.example.com/channels/1', known)).toBe(true);
    expect(isPermissionOriginAllowed('https://peer.example.com', 'https://chat.example.com/channels/1', known)).toBe(true);
    expect(isPermissionOriginAllowed('https://evil.example.net', 'https://chat.example.com/channels/1', known)).toBe(false);
    expect(isPermissionOriginAllowed('file:///C:/picker.html', 'file:///C:/picker.html', known)).toBe(false);
    expect(isPermissionOriginAllowed('', 'https://chat.example.com', known)).toBe(false);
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
