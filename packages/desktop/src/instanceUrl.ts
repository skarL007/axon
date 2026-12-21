import { app } from 'electron';
import path from 'path';
import fs from 'fs';

export function getInstanceUrlPath(): string {
  return path.join(app.getPath('userData'), 'instance-url.json');
}

/**
 * Validates and normalizes an instance URL before persisting or passing to
 * `BrowserWindow.loadURL()`. Strictly allows `https:` URLs (and `http:` only
 * for loopback hosts `localhost`, `127.0.0.1`, `[::1]`) without embedded
 * credentials, blocking remote plaintext `http:`, `file:`, `javascript:`,
 * `data:`, etc. Returns null if invalid.
 */
export function validateInstanceUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!parsed.hostname || parsed.origin === 'null') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    return null;
  }
  // Normalize trailing slash on bare origins while preserving subpaths.
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash) {
    return parsed.origin;
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Resolves an optional build/launch-time default Axon origin via
 * `AXON_DESKTOP_ORIGIN` (enforcing HTTPS except on loopback). Returns null
 * when unset or invalid so first-run opens the Instance Picker cleanly.
 */
export function resolveDefaultInstanceOrigin(envOrigin = process.env.AXON_DESKTOP_ORIGIN): string | null {
  if (typeof envOrigin === 'string' && envOrigin.trim() !== '') {
    const validated = validateInstanceUrl(envOrigin);
    if (validated) {
      return new URL(validated).origin;
    }
  }
  return null;
}

/**
 * Optional pre-configured instance URL from `AXON_DESKTOP_ORIGIN`. Null in
 * standard public builds so new users enter their own server address in the
 * Instance Picker.
 */
export const DEFAULT_INSTANCE_URL: string | null = resolveDefaultInstanceOrigin();

/**
 * Optional list of retired instance URLs that should be cleared if encountered
 * in saved desktop settings.
 */
export const RETIRED_INSTANCE_URLS: readonly string[] = [];

function isRetired(url: string): boolean {
  const normalized = url.trim().replace(/\/+$/, '').toLowerCase();
  return RETIRED_INSTANCE_URLS.includes(normalized);
}

export function loadSavedInstanceUrl(): string | null {
  try {
    const data = JSON.parse(fs.readFileSync(getInstanceUrlPath(), 'utf-8'));
    if (typeof data.url !== 'string') return null;
    if (isRetired(data.url)) {
      clearInstanceUrl();
      return null;
    }
    const validated = validateInstanceUrl(data.url);
    if (!validated) {
      clearInstanceUrl();
      return null;
    }
    return validated;
  } catch {
    return null;
  }
}

export function loadInstanceUrl(): string | null {
  return loadSavedInstanceUrl() ?? DEFAULT_INSTANCE_URL;
}

export function saveInstanceUrl(url: string): string {
  const validated = validateInstanceUrl(url);
  if (!validated) {
    throw new Error('Invalid instance URL: only https:// (or loopback http://) URLs without credentials are allowed.');
  }
  fs.writeFileSync(getInstanceUrlPath(), JSON.stringify({ url: validated }));
  return validated;
}

export function clearInstanceUrl(): void {
  try {
    fs.unlinkSync(getInstanceUrlPath());
  } catch {
    // File may not exist — ignore
  }
}

export function getPickerPath(): string {
  return path.join(__dirname, '..', 'resources', 'instance-picker.html');
}
