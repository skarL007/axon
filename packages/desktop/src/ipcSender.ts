import path from 'node:path';

export interface MainWindowFrame {
  parent: unknown;
  url?: string;
}

/**
 * Whether an IPC message came from the app's own top-level page.
 *
 * Fails closed when `senderFrame` is missing (`null` / `undefined`), has a
 * parent (an iframe embedded in the page), or does not match `sender.mainFrame`
 * (e.g. a detached/stale top-level frame or non-main frame).
 */
export function isFromMainWindow(
  sender: unknown,
  senderFrame: MainWindowFrame | null | undefined,
  mainWindow: { isDestroyed(): boolean; webContents: unknown } | null | undefined,
): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (!sender || sender !== mainWindow.webContents) return false;
  if (!senderFrame || senderFrame.parent !== null) return false;
  if (typeof sender === 'object' && 'mainFrame' in sender) {
    const mainFrame = (sender as { mainFrame?: unknown }).mainFrame;
    if (!mainFrame || senderFrame !== mainFrame) return false;
  }
  return true;
}

/**
 * Whether an IPC call came from the main window's top-level frame AND that
 * frame's URL (ignoring query string and fragment) matches a specific bundled
 * `file://` page (e.g. `instance-picker.html` or `recovery.html`).
 */
export function isFromBundledPage(
  sender: unknown,
  senderFrame: MainWindowFrame | null | undefined,
  mainWindow: { isDestroyed(): boolean; webContents: unknown } | null | undefined,
  expectedFileUrl: string,
): boolean {
  if (!isFromMainWindow(sender, senderFrame, mainWindow)) return false;
  if (!senderFrame || typeof senderFrame.url !== 'string' || senderFrame.url === '') return false;
  try {
    const actual = new URL(senderFrame.url);
    const expected = new URL(expectedFileUrl);
    if (actual.protocol !== 'file:' || expected.protocol !== 'file:') return false;
    actual.search = '';
    actual.hash = '';
    expected.search = '';
    expected.hash = '';
    if (process.platform === 'win32') {
      return actual.href.toLowerCase() === expected.href.toLowerCase();
    }
    return actual.href === expected.href;
  } catch {
    return false;
  }
}

export const MAX_CONNECTED_ORIGINS = 64;
export const MAX_BADGE_COUNT = 9999;
export const MAX_NOTIFICATION_TITLE = 256;
export const MAX_NOTIFICATION_BODY = 1024;
export const MAX_NOTIFICATION_OPTION_ID = 128;
export const MAX_DEEP_LINK_LENGTH = 2048;

export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses an `http:` or `https:` URL safely without throwing and returns its
 * normalized origin, or `null` if invalid, non-http(s), or opaque (`'null'`).
 */
export function safeHttpOrigin(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname || parsed.origin === 'null') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Returns true when `rawUrl` is a web (`http:` or `https:`) origin rather than
 * a bundled local `file://` page.
 */
export function isRemoteHttpOrigin(rawUrl: string | null | undefined): boolean {
  return safeHttpOrigin(rawUrl) !== null;
}

/**
 * Validates and normalizes the connected-origins list pushed from the renderer.
 * Only `https:` origins and loopback `http:` origins without embedded
 * credentials are accepted, capped at `MAX_CONNECTED_ORIGINS`.
 *
 * Security invariant: remote renderer-reported origins are ONLY used for
 * `/join/*` internal route interception (`setWindowOpenHandler`) and must NEVER
 * be added to the allowlist for top-level navigation or `media`/`display-capture`
 * permissions.
 */
export function sanitizeConnectedOrigins(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of raw) {
    if (clean.length >= MAX_CONNECTED_ORIGINS) break;
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      continue;
    }
    if (parsed.username !== '' || parsed.password !== '') continue;
    if (!parsed.hostname || parsed.origin === 'null') continue;
    const allowed =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
    if (!allowed) continue;
    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin);
      clean.push(parsed.origin);
    }
  }
  return clean;
}

/**
 * Strictly validates an external `http:` or `https:` URL before passing it to
 * `shell.openExternal()` or `fetch()`. Rejects malformed URLs, non-http(s)
 * schemes, empty hostnames, and embedded credentials.
 */
export function validateExternalHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!parsed.hostname || parsed.origin === 'null') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  return parsed.toString();
}

/**
 * Whether a browser permission request/check (media, notifications,
 * display-capture) originates from the currently connected user-selected
 * instance or an explicitly user-selected trusted origin.
 *
 * Denies foreign pages, remote renderer-reported origins (never passed in
 * `trustedInstanceOrigins`), non-loopback `http:`, `file://`, and opaque origins.
 */
export function isPermissionOriginAllowed(
  requestingOriginOrUrl: string | null | undefined,
  currentUrl: string | null,
  trustedInstanceOrigins: ReadonlySet<string>,
): boolean {
  if (!requestingOriginOrUrl) return false;
  let reqOrigin: string;
  try {
    const parsed = new URL(requestingOriginOrUrl);
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (!parsed.hostname || parsed.origin === 'null') return false;
    const allowedScheme =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
    if (!allowedScheme) return false;
    reqOrigin = parsed.origin;
  } catch {
    return false;
  }

  if (trustedInstanceOrigins.has(reqOrigin)) return true;

  if (currentUrl) {
    try {
      const current = new URL(currentUrl);
      const currentAllowedScheme =
        current.protocol === 'https:' ||
        (current.protocol === 'http:' && isLoopbackHost(current.hostname));
      if (currentAllowedScheme && current.origin === reqOrigin) {
        return true;
      }
    } catch {
      // Ignore unparseable currentUrl
    }
  }

  return false;
}

/**
 * Validates and bounds a dock/taskbar badge count to an integer in `0..9999`.
 * Returns `null` for non-integers, NaN/Infinity, negative values, or non-numbers.
 */
export function sanitizeBadgeCount(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) return null;
  return Math.min(MAX_BADGE_COUNT, raw);
}

export interface SanitizedNotificationPayload {
  title: string;
  body: string;
  options?: {
    channelId?: string;
    spaceId?: string;
    userId?: string;
  };
}

function cleanBoundedText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  return value.replace(/\0/g, '').slice(0, maxLength);
}

/**
 * Validates the `show-notification` IPC payload: must be a non-null plain
 * object with bounded `title`/`body` strings and optional bounded string IDs.
 */
export function sanitizeNotificationPayload(raw: unknown): SanitizedNotificationPayload | null {
  if (!isPlainObject(raw)) return null;
  const title = cleanBoundedText(raw.title, MAX_NOTIFICATION_TITLE);
  const body = cleanBoundedText(raw.body, MAX_NOTIFICATION_BODY);
  if (title === null || body === null) return null;

  let options: SanitizedNotificationPayload['options'];
  if (raw.options !== undefined) {
    if (!isPlainObject(raw.options)) return null;
    const cleanOpts: NonNullable<SanitizedNotificationPayload['options']> = {};
    let hasAny = false;
    for (const key of ['channelId', 'spaceId', 'userId'] as const) {
      const val = raw.options[key];
      if (val === undefined) continue;
      const cleaned = cleanBoundedText(val, MAX_NOTIFICATION_OPTION_ID);
      if (cleaned === null) return null;
      cleanOpts[key] = cleaned;
      hasAny = true;
    }
    if (hasAny) options = cleanOpts;
  }

  return options ? { title, body, options } : { title, body };
}

/**
 * Validates and normalizes an `axon://` deep link case-insensitively:
 * - Enforces `MAX_DEEP_LINK_LENGTH` (2048 chars).
 * - Rejects ASCII (0x00–0x1F, 0x7F) and C1 (0x80–0x9F) control characters.
 * - Normalizes the scheme prefix to lowercase `axon://`.
 */
export function sanitizeDeepLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DEEP_LINK_LENGTH) return null;
  if (!/^axon:\/\//i.test(trimmed)) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return null;
  }
  const normalized = `axon://${trimmed.slice('axon://'.length)}`;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'axon:') return null;
  } catch {
    return null;
  }
  return normalized;
}

/**
 * Resolves a Windows system executable under `%SystemRoot%\System32\` by
 * absolute drive-qualified path so Windows never searches the current working
 * directory before `System32` (CWD binary planting defense).
 */
export function resolveWindowsSystemBinary(
  binaryName: string,
  systemRoot: string | undefined = process.env['SystemRoot'] ?? process.env['WINDIR'],
): string | null {
  if (!systemRoot || !/^[A-Za-z]:[\\/]/.test(systemRoot)) return null;
  if (!/^[A-Za-z0-9._-]+\.exe$/i.test(binaryName)) return null;
  return path.win32.join(systemRoot, 'System32', binaryName);
}
