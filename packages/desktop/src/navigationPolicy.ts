import { isLoopbackHost } from './ipcSender';

// Pure decision logic for the `will-navigate` deny handler wired up in
// main.ts's createWindow(). Extracted so it can be unit-tested without
// booting Electron; main.ts owns the wiring (webContents.on('will-navigate',
// ...) + event.preventDefault()), this module owns the policy (which
// top-level navigations are allowed).
//
// `will-navigate` fires only for page/user-initiated top-level navigation
// (a clicked link, `window.location` assignment, a meta-refresh) — never for
// main-process `webContents.loadURL()`/`loadFile()` calls. That means the
// app's own initial instance load, the file:// picker load, and
// cross-instance switching (all done via loadURL/loadFile in main.ts) never
// reach this policy. It allows same-origin navigation, the bundled picker,
// and explicitly user-selected instance origins (from config / bundled
// instance-picker.html). Untrusted remote renderer-reported origins
// (`set-connected-origins`) must NEVER be included in `trustedInstanceOrigins`.

export interface NavigationPolicyInput {
  /** The navigation target, exactly as received from the `will-navigate` / `will-redirect` event. */
  targetUrl: string;
  /** The window's current top-level URL (webContents.getURL()), or null if unavailable/unparseable. */
  currentUrl: string | null;
  /** file:// URL of the bundled instance picker (pathToFileURL(getPickerPath()).href). */
  pickerFileUrl: string;
  /**
   * User-selected instance origins (from saved config / local instance-picker.html).
   * Remote renderer-reported origins (`set-connected-origins`) must NEVER be added here.
   */
  trustedInstanceOrigins: ReadonlySet<string>;
}

export function isNavigationAllowed(input: NavigationPolicyInput): boolean {
  const { targetUrl, currentUrl, pickerFileUrl, trustedInstanceOrigins } = input;

  let target: URL;
  try {
    target = new URL(targetUrl);
  } catch {
    return false;
  }

  if (target.protocol === 'file:') {
    return target.href === pickerFileUrl;
  }

  if (target.username !== '' || target.password !== '') {
    return false;
  }
  if (!target.hostname || target.origin === 'null') {
    return false;
  }
  const allowedScheme =
    target.protocol === 'https:' ||
    (target.protocol === 'http:' && isLoopbackHost(target.hostname));
  if (!allowedScheme) {
    return false;
  }

  let currentOrigin: string | null = null;
  if (currentUrl !== null) {
    try {
      const current = new URL(currentUrl);
      const currentAllowed =
        current.protocol === 'https:' ||
        (current.protocol === 'http:' && isLoopbackHost(current.hostname));
      if (currentAllowed && current.origin !== 'null') {
        currentOrigin = current.origin;
      }
    } catch {
      currentOrigin = null;
    }
  }

  return target.origin === currentOrigin || trustedInstanceOrigins.has(target.origin);
}
