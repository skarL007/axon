import { describe, it, expect } from 'vitest';
import { isNavigationAllowed } from './navigationPolicy';
import { sanitizeConnectedOrigins } from './ipcSender';

const PICKER_URL = 'file:///Applications/Backspace.app/Contents/Resources/resources/instance-picker.html';

describe('isNavigationAllowed', () => {
  it('allows same-origin navigation (a normal in-app link/redirect)', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'https://chat.example.com/channels/123',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(true);
  });

  it('allows navigation to the bundled file:// instance picker', () => {
    expect(
      isNavigationAllowed({
        targetUrl: PICKER_URL,
        currentUrl: null,
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(true);
  });

  it('denies navigation to a file:// URL that is not the picker', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'file:///etc/passwd',
        currentUrl: null,
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(false);
  });

  it('allows navigation to an explicitly user-selected trusted instance origin', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'https://peer.example.org/join/abc123',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(['https://peer.example.org']),
      })
    ).toBe(true);
  });

  it('denies navigation to remote renderer-reported set-connected-origins that were not user-selected (D-02)', () => {
    const trustedUserSelected = new Set(['https://chat.example.com']);
    const remoteReported = new Set(sanitizeConnectedOrigins(['https://attacker.example.net', 'https://peer.example.org']) ?? []);
    // Remote-reported origins must remain isolated from trustedUserSelected
    expect(remoteReported.has('https://attacker.example.net')).toBe(true);
    expect(
      isNavigationAllowed({
        targetUrl: 'https://attacker.example.net/phish',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: trustedUserSelected,
      })
    ).toBe(false);
  });

  it('denies navigation to a foreign http(s) origin not in the trusted set', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'https://evil.example.net/phish',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(['https://peer.example.org']),
      })
    ).toBe(false);
  });

  it('denies plaintext remote http:// targets and embedded credentials while allowing loopback http://', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'http://chat.example.com/app',
        currentUrl: 'http://chat.example.com/login',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(['http://chat.example.com']),
      })
    ).toBe(false);
    expect(
      isNavigationAllowed({
        targetUrl: 'https://user:pass@chat.example.com/app',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(['https://chat.example.com']),
      })
    ).toBe(false);
    expect(
      isNavigationAllowed({
        targetUrl: 'http://127.0.0.1:8130/channels/1',
        currentUrl: 'http://127.0.0.1:8130/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(['http://127.0.0.1:8130']),
      })
    ).toBe(true);
  });

  it('denies a malformed target URL', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'not a url',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(false);
  });

  it('denies a non-http(s)/file protocol (e.g. javascript:)', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'javascript:alert(1)',
        currentUrl: 'https://chat.example.com/app',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(false);
  });

  it('denies a foreign origin even when currentUrl is null/unknown', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'https://evil.example.net/phish',
        currentUrl: null,
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(false);
  });

  it('denies when currentUrl is malformed and target is not otherwise allowlisted', () => {
    expect(
      isNavigationAllowed({
        targetUrl: 'https://chat.example.com/app',
        currentUrl: 'not a url',
        pickerFileUrl: PICKER_URL,
        trustedInstanceOrigins: new Set(),
      })
    ).toBe(false);
  });
});
