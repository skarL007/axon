import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_INSTANCE_URL,
  RETIRED_INSTANCE_URLS,
  getInstanceUrlPath,
  loadInstanceUrl,
  resolveDefaultInstanceOrigin,
  saveInstanceUrl,
  validateInstanceUrl,
} from './instanceUrl';

const paths = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => paths.userData },
}));

describe('instance URL', () => {
  beforeEach(() => {
    paths.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-instance-url-'));
  });

  afterEach(() => {
    fs.rmSync(paths.userData, { recursive: true, force: true });
  });

  it('returns null (opening the Instance Picker) when nothing is saved and no override is set', () => {
    expect(DEFAULT_INSTANCE_URL).toBeNull();
    expect(loadInstanceUrl()).toBeNull();
    expect(RETIRED_INSTANCE_URLS).toEqual([]);
  });

  it('keeps a URL picked by hand', () => {
    saveInstanceUrl('https://example.org');
    expect(loadInstanceUrl()).toBe('https://example.org');
  });

  it('strictly validates https (and loopback http only) and rejects remote plaintext http, dangerous, or credentialed URLs', () => {
    expect(validateInstanceUrl('https://chat.axon.example/')).toBe('https://chat.axon.example');
    expect(validateInstanceUrl('http://127.0.0.1:8130')).toBe('http://127.0.0.1:8130');
    expect(validateInstanceUrl('http://localhost:3005/')).toBe('http://localhost:3005');
    expect(validateInstanceUrl('http://[::1]:8130')).toBe('http://[::1]:8130');
    // Remote plaintext http:// must be rejected
    expect(validateInstanceUrl('http://chat.axon.example')).toBeNull();
    expect(validateInstanceUrl('http://192.168.1.50:8080')).toBeNull();
    expect(validateInstanceUrl('http://10.0.0.1')).toBeNull();
    expect(() => saveInstanceUrl('http://chat.axon.example')).toThrow();
    expect(validateInstanceUrl('file:///etc/passwd')).toBeNull();
    expect(validateInstanceUrl('javascript:alert(1)')).toBeNull();
    expect(validateInstanceUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(validateInstanceUrl('https://user:pass@chat.axon.example')).toBeNull();
    expect(validateInstanceUrl('not a url')).toBeNull();
    expect(() => saveInstanceUrl('file:///C:/Windows/win.ini')).toThrow();
  });

  it('drops a tampered on-disk URL with a disallowed scheme or remote plaintext http', () => {
    fs.writeFileSync(getInstanceUrlPath(), JSON.stringify({ url: 'file:///C:/evil.html' }));
    expect(loadInstanceUrl()).toBe(DEFAULT_INSTANCE_URL);
    expect(fs.existsSync(getInstanceUrlPath())).toBe(false);

    fs.writeFileSync(getInstanceUrlPath(), JSON.stringify({ url: 'http://insecure.example.com' }));
    expect(loadInstanceUrl()).toBe(DEFAULT_INSTANCE_URL);
    expect(fs.existsSync(getInstanceUrlPath())).toBe(false);
  });

  it('supports AXON_DESKTOP_ORIGIN override (https or loopback http only)', () => {
    expect(resolveDefaultInstanceOrigin('https://staging.axon.example/')).toBe('https://staging.axon.example');
    expect(resolveDefaultInstanceOrigin('http://127.0.0.1:8130')).toBe('http://127.0.0.1:8130');
    // Plain http on a non-loopback host or invalid values return null.
    expect(resolveDefaultInstanceOrigin(undefined)).toBeNull();
    expect(resolveDefaultInstanceOrigin('http://evil.example.com')).toBeNull();
    expect(resolveDefaultInstanceOrigin('file:///tmp')).toBeNull();
  });
});
