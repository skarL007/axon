export function deriveStartMinimizedFromArgs(args: string[] | undefined): boolean {
  if (!args) return false;
  return args.includes('--hidden');
}

/**
 * Extracts the executable path from a freedesktop .desktop file's Exec= line.
 * Handles double-quoted paths (which may contain spaces). Ignores commented
 * lines (leading #). Returns null if no Exec= line is present or parseable.
 *
 * The .desktop spec also defines field codes (%f, %u, etc.) and backslash
 * escapes; we don't need to honour them here because we only ever compare the
 * leading executable token, never re-execute it.
 */
export function parseExecPathFromDesktopFile(content: string): string | null {
  const lines = content.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (!line.startsWith('Exec=')) continue;
    const value = line.slice('Exec='.length);
    if (!value) continue;
    if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      if (end === -1) return null;
      const extracted = value.slice(1, end);
      return extracted === '' ? null : extracted;
    }
    const sp = value.indexOf(' ');
    return sp === -1 ? value : value.slice(0, sp);
  }
  return null;
}

/**
 * Returns true iff the existing autostart entry's recorded executable path differs
 * from the current AppImage path (i.e., the AppImage moved and the entry is stale).
 *
 * A missing recorded path (recordedExecPath === null, i.e. the .desktop file does
 * not exist) is intentionally treated as "do nothing" — it represents the user
 * disabling autostart via their desktop environment's startup manager or removing
 * the file manually. Re-creating it would override OS-level user intent, which is
 * exactly the bug class this whole refactor exists to fix.
 */
export function shouldReapplyAppImage(
  currentAppImagePath: string | null,
  recordedExecPath: string | null,
): boolean {
  if (!currentAppImagePath) return false;
  if (!recordedExecPath) return false;
  return currentAppImagePath !== recordedExecPath;
}

export interface AutoLaunchSettingsPatch {
  openAtLogin?: boolean;
  startMinimized?: boolean;
}

/**
 * Validates the `set-auto-launch-settings` IPC payload. Requires a non-null
 * plain object whose `openAtLogin` / `startMinimized` fields (when provided)
 * are booleans. Returns `null` on invalid input so the handler fails safely
 * instead of throwing a `TypeError`.
 */
export function parseAutoLaunchSettingsPatch(raw: unknown): AutoLaunchSettingsPatch | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const patch: AutoLaunchSettingsPatch = {};
  if ('openAtLogin' in obj && obj.openAtLogin !== undefined) {
    if (typeof obj.openAtLogin !== 'boolean') return null;
    patch.openAtLogin = obj.openAtLogin;
  }
  if ('startMinimized' in obj && obj.startMinimized !== undefined) {
    if (typeof obj.startMinimized !== 'boolean') return null;
    patch.startMinimized = obj.startMinimized;
  }
  return patch;
}
