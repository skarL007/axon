import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  nativeImage,
  ipcMain,
  shell,
  screen,
  session,
  desktopCapturer,
  dialog,
  type IpcMainInvokeEvent,
  net,
} from 'electron';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import os from 'os';
import { pathToFileURL } from 'url';
import { startActivityDetection, stopActivityDetection, getCurrentActivity } from './activityDetector';
import { createOwnerPanelIpc } from './ownerPanel';
import { KeybindManager } from './keybindManager';
import {
  deriveStartMinimizedFromArgs,
  parseAutoLaunchSettingsPatch,
  parseExecPathFromDesktopFile,
  shouldReapplyAppImage,
} from './autoLaunch';
import {
  loadInstanceUrl,
  saveInstanceUrl,
  clearInstanceUrl,
  getPickerPath,
  validateInstanceUrl,
} from './instanceUrl';
import { getUpdateCapability, isPortable, isSandboxed } from './updateCapability';
import {
  PortableUpdater,
  PortableUpdateError,
  parseFeedBaseUrl,
  portableArch,
  removeLeftovers,
  type FetchLike,
} from './portableUpdate';
import { loadDismissedVersion, setDismissedVersion } from './updateDismissal';
import { purgeUpdaterCache } from './updaterCache';
import {
  UpdateStatusStore,
  RELEASES_URL,
  shouldPromptForUpdate,
  statusVersion,
  type UpdateSnapshot,
} from './updateStatus';
import {
  recoveryStore,
  attachRecoveryHandlers,
  extractErrorCode,
  setAutoUpdater,
  type UpdaterHandle,
  setMainWindow,
  setOnQuitRequested,
  setOnBeforeBundledPage,
  handleRendererReady,
  handleRecoveryAction,
  isValidRecoveryAction,
  getRecoveryPath,
  buildTrayMenuTemplate,
  buildAppMenuTemplate,
  type RecoveryState,
} from './recovery';
import { migrateUserData } from './userDataMigration';
import { isNavigationAllowed } from './navigationPolicy';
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
} from './ipcSender';
import {
  screenSharePickerMode,
  isPendingSelectionFresh,
  screenEnumerationDecision,
  canPreselectScreenSource,
  canStartSystemAudioLoopback,
  canSetSystemAudioLoopbackGain,
  ScreenShareSessionTracker,
  OriginPermissionConsent,
  type PendingScreenSelection,
  type PromptedPermission,
  type ScreenSharePickerMode,
} from './screenSharePolicy';
import { getDesktopLanguage, isDesktopLanguage, loadStoredLanguage, saveStoredLanguage, translateDesktop } from './l10n';
import { SystemAudioLoopback, type SystemAudioStartResult } from './systemAudioLoopback';
import {
  APP_WINDOW_MIN_SIZE,
  AUTH_WINDOW_SIZE,
  PICKER_WINDOW_SIZE,
  RECOVERY_WINDOW_SIZE,
  SPLASH_WINDOW_SIZE,
  computeCenteredBounds,
  isValidWindowMode,
  type DesktopWindowMode,
} from './windowMode';
import { createLocalServer, createWslExecutor } from './localServer';
import { createLocalServerIpc, createNativeConfirm, type LocalServerCaller } from './localServerIpc';
import { createResourceMonitor } from './resourceMonitor';

// Override Electron's package.json-derived app name so userData lives at
// "<appData>/Axon" instead of leaking the monorepo's "@backspace/desktop"
// package name. Axon keeps its own folder (and so its own single-instance
// lock) cleanly under its own application name.
// Must run before any app.getPath('userData') consumer.
app.setName('Axon');

// One-time migration from the historical scoped path. After the move the old
// folder is gone, so subsequent launches hit the old-missing no-op branch.
{
  const appDataDir = app.getPath('appData');
  const oldParent = path.join(appDataDir, '@backspace');
  const result = migrateUserData({
    oldDir: path.join(oldParent, 'desktop'),
    newDir: path.join(appDataDir, 'Axon'),
    oldParent,
  });
  if (result.kind === 'migrated') {
    console.log(`[userData] migrated ${result.from} → ${result.to}`);
  } else if (result.kind === 'failed') {
    console.error('[userData] migration failed:', result.error);
  }
}

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let splashMinTimer: ReturnType<typeof setTimeout> | null = null;
let splashFailsafeTimer: ReturnType<typeof setTimeout> | null = null;
let splashHydrationFailsafeTimer: ReturnType<typeof setTimeout> | null = null;
let splashRevealTimer: ReturnType<typeof setTimeout> | null = null;
let splashFadeTimer: ReturnType<typeof setInterval> | null = null;
let mainWindowRevealed = false;
let mainReadyToShow = false;
let rendererReadyForReveal = false;
let splashMinElapsed = false;
let launchHiddenFlag = false;
let currentWindowMode: DesktopWindowMode | 'picker' | 'recovery' = 'app';
let savedAppWindowState: WindowState | null = null;
const keybindManager = new KeybindManager();
const resourceMonitor = createResourceMonitor({
  getAppMetrics: () => app.getAppMetrics(),
  getGPUInfo: (infoType) => app.getGPUInfo(infoType),
  onUpdate: (snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('resource-monitor:update', snapshot);
    }
  },
});
let tray: Tray | null = null;
let isQuitting = false;
let pendingDeepLink: string | null = null;

/**
 * User-selected instance origins (initial configured URL and origins chosen
 * explicitly via bundled `instance-picker.html`). Used for top-level navigation
 * (`will-navigate` / `will-redirect`) and permission origin checks. NEVER
 * modified by untrusted remote renderer `set-connected-origins` IPC.
 */
const trustedInstanceOrigins = new Set<string>();
/**
 * Remote renderer-reported connected origins (`set-connected-origins`).
 * Isolated strictly to `/join/*` in-app route interception in
 * `setWindowOpenHandler` (which always denies popup creation). Never grants
 * top-level navigation or `media`/`display-capture` permissions.
 */
const remoteReportedJoinOrigins = new Set<string>();

function recordTrustedInstanceOrigin(url: string | null): void {
  const origin = safeHttpOrigin(url);
  if (origin) trustedInstanceOrigins.add(origin);
}

const screenShareSessions = new ScreenShareSessionTracker();
const originPermissionConsent = new OriginPermissionConsent();
let installConfirmInFlight = false;

// ─── AGPL-3.0 § 13 source offer ─────────────────────────────────────────────
// Upstream fallback for the "Source code" menu items and the About panel.
// Used when the connected instance can't be reached or advertises no source URL.
const UPSTREAM_SOURCE_URL = 'https://github.com/skarL007/axon';

/**
 * Resolve the Corresponding Source URL for the instance the desktop app is
 * pointed at, honouring an operator's modified fork via GET /api/instance/info.
 * Falls back to the upstream repo when no instance is loaded or the probe fails.
 */
async function resolveSourceUrl(): Promise<string> {
  let base: string | null = validateExternalHttpUrl(process.env.BACKSPACE_URL) ?? loadInstanceUrl();
  if (!base && mainWindow && !mainWindow.isDestroyed()) {
    base = validateExternalHttpUrl(mainWindow.webContents.getURL());
  }
  if (!base) return UPSTREAM_SOURCE_URL;

  try {
    const origin = new URL(base).origin;
    const res = await fetch(`${origin}/api/instance/info`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return UPSTREAM_SOURCE_URL;
    const info = (await res.json()) as { sourceCodeUrl?: unknown };
    const validated = validateExternalHttpUrl(info.sourceCodeUrl);
    if (validated) {
      return validated;
    }
  } catch {
    // Unreachable / malformed — fall back to upstream.
  }
  return UPSTREAM_SOURCE_URL;
}

/** Open the resolved source URL externally; upstream fallback on any failure. */
function openSourceCode(): void {
  resolveSourceUrl()
    .then((url) => shell.openExternal(url))
    .catch(() => { void shell.openExternal(UPSTREAM_SOURCE_URL); });
}

// ─── Window State Persistence ───────────────────────────────────────────────

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
}

const DEFAULT_WINDOW_STATE: WindowState = {
  width: 1280,
  height: 800,
  isMaximized: false,
};

function getWindowStatePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState(): WindowState {
  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    return {
      width: typeof parsed.width === 'number' ? parsed.width : DEFAULT_WINDOW_STATE.width,
      height: typeof parsed.height === 'number' ? parsed.height : DEFAULT_WINDOW_STATE.height,
      x: typeof parsed.x === 'number' ? parsed.x : undefined,
      y: typeof parsed.y === 'number' ? parsed.y : undefined,
      isMaximized: typeof parsed.isMaximized === 'boolean' ? parsed.isMaximized : false,
    };
  } catch {
    return { ...DEFAULT_WINDOW_STATE };
  }
}

function validateWindowBounds(state: WindowState): WindowState {
  if (state.x === undefined || state.y === undefined) return state;

  const bounds = { x: state.x, y: state.y, width: state.width, height: state.height };
  const display = screen.getDisplayMatching(bounds);
  const { x, y, width, height } = display.workArea;

  // Check if window is at least partially visible on the display
  const visible =
    bounds.x + bounds.width > x &&
    bounds.x < x + width &&
    bounds.y + bounds.height > y &&
    bounds.y < y + height;

  if (!visible) {
    // Strip position — let Electron auto-center
    return { width: state.width, height: state.height, isMaximized: state.isMaximized };
  }

  return state;
}

function saveWindowState(win: BrowserWindow): void {
  if (currentWindowMode !== 'app') return;
  try {
    const isMaximized = win.isMaximized();
    // Use the bounds from before maximize, to restore the un-maximized size
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const state: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    };
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(state));
  } catch {
    // Non-critical — silently ignore write failures
  }
}

// ─── Auto-Launch Settings ────────────────────────────────────────────────────

interface AutoLaunchSettings {
  openAtLogin: boolean;
  startMinimized: boolean;
}

const DEFAULT_AUTO_LAUNCH: AutoLaunchSettings = {
  openAtLogin: false,
  startMinimized: true,
};

function getAutoLaunchSettingsPath(): string {
  return path.join(app.getPath('userData'), 'auto-launch.json');
}

function loadAutoLaunchSettings(): AutoLaunchSettings {
  try {
    const raw = fs.readFileSync(getAutoLaunchSettingsPath(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AutoLaunchSettings>;
    return {
      openAtLogin: typeof parsed.openAtLogin === 'boolean' ? parsed.openAtLogin : DEFAULT_AUTO_LAUNCH.openAtLogin,
      startMinimized: typeof parsed.startMinimized === 'boolean' ? parsed.startMinimized : DEFAULT_AUTO_LAUNCH.startMinimized,
    };
  } catch {
    return { ...DEFAULT_AUTO_LAUNCH };
  }
}

function saveAutoLaunchSettings(settings: AutoLaunchSettings): void {
  fs.writeFileSync(getAutoLaunchSettingsPath(), JSON.stringify(settings));
}

function applyLoginItemSettings(openAtLogin: boolean, startMinimized: boolean): void {
  if (process.platform === 'darwin') {
    // macOS: pass `args` in addition to `openAsHidden` so the renderer/main can
    // detect a hidden launch via `process.argv.includes('--hidden')` on macOS 13+
    // where the new ServiceManagement-backed implementation may not honour
    // `wasOpenedAsHidden`. Both detection paths now work (defence in depth).
    app.setLoginItemSettings({
      openAtLogin,
      openAsHidden: startMinimized,
      args: startMinimized ? ['--hidden'] : [],
    });
  } else if (process.platform === 'win32') {
    // Windows: `enabled` is REQUIRED to undo a Task-Manager-side disable.
    // Without it, re-enabling our toggle leaves the StartupApproved\Run
    // "disabled" marker in place and the user's Run entry still won't fire.
    // We pass `enabled: openAtLogin` so toggling ON re-enables, toggling OFF
    // removes the entry entirely (deletion supersedes the disable marker).
    // `path` and `args` are passed explicitly so subsequent get() calls can
    // match the right launchItems[] entry.
    app.setLoginItemSettings({
      openAtLogin,
      enabled: openAtLogin,
      path: process.execPath,
      args: startMinimized ? ['--hidden'] : [],
      name: 'Axon',
    });
  } else {
    // Linux: setLoginItemSettings creates ~/.config/autostart/<name>.desktop.
    // - We pass an explicit `name: 'axon'` so the filename is deterministic
    //   across deb/AppImage installs and Electron versions, and clean up any
    //   legacy `backspace.desktop` file left by older builds.
    // - For AppImage, $APPIMAGE points to the (possibly newly-updated) AppImage
    //   path; pass it as `path` so the autostart entry tracks updates.
    //   Electron's TypeScript types don't list `path`/`args`/`name` on Linux,
    //   but the runtime accepts them.
    const opts: Record<string, unknown> = {
      openAtLogin,
      name: 'axon',
    };
    if (process.env.APPIMAGE) {
      opts.path = process.env.APPIMAGE;
    }
    if (startMinimized) {
      opts.args = ['--hidden'];
    }
    app.setLoginItemSettings(opts as Electron.Settings);
    // Clean up legacy autostart file from pre-Axon builds if present.
    try {
      const legacyDesktop = path.join(os.homedir(), '.config', 'autostart', 'backspace.desktop');
      if (fs.existsSync(legacyDesktop)) fs.unlinkSync(legacyDesktop);
    } catch {
      // Non-fatal cleanup
    }
  }
}

// ─── Tray Icon ──────────────────────────────────────────────────────────────

function generateFallbackTrayIcon(): Electron.NativeImage {
  const size = 16;
  const canvas = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (dist <= r) {
        // NativeImage raw buffer uses BGRA on most platforms
        canvas[idx] = 0xf6;     // B (#7c6cf6)
        canvas[idx + 1] = 0x6c; // G
        canvas[idx + 2] = 0x7c; // R
        canvas[idx + 3] = 0xff; // A
      } else {
        canvas[idx] = 0;
        canvas[idx + 1] = 0;
        canvas[idx + 2] = 0;
        canvas[idx + 3] = 0;
      }
    }
  }
  return nativeImage.createFromBuffer(canvas, { width: size, height: size });
}

function loadTrayIcon(): Electron.NativeImage {
  const resourcesDir = path.join(__dirname, '..', 'resources');
  try {
    if (process.platform === 'darwin') {
      // macOS template image: Electron auto-resolves @2x from the base path.
      // Template images adapt to light/dark menu bar automatically.
      const templatePath = path.join(resourcesDir, 'tray-iconTemplate.png');
      const icon = nativeImage.createFromPath(templatePath);
      if (!icon.isEmpty()) {
        icon.setTemplateImage(true);
        return icon;
      }
    } else if (process.platform === 'win32') {
      // Windows: multi-size .ico — Windows + Electron auto-pick best size for current DPI.
      const icoPath = path.join(resourcesDir, 'tray-icon.ico');
      const icon = nativeImage.createFromPath(icoPath);
      if (!icon.isEmpty()) {
        return icon;
      }
    } else {
      // Linux: single 22x22 PNG (AppIndicator / StatusNotifier convention).
      // No runtime resize — the source is already at correct tray size.
      const iconPath = path.join(resourcesDir, 'tray-icon.png');
      const icon = nativeImage.createFromPath(iconPath);
      if (!icon.isEmpty()) {
        return icon;
      }
    }
  } catch {
    // Fall through to generated icon
  }
  return generateFallbackTrayIcon();
}

// ─── Window & Tray Creation ─────────────────────────────────────────────────

function clearSplashTimers(): void {
  if (splashMinTimer) {
    clearTimeout(splashMinTimer);
    splashMinTimer = null;
  }
  if (splashFailsafeTimer) {
    clearTimeout(splashFailsafeTimer);
    splashFailsafeTimer = null;
  }
  if (splashHydrationFailsafeTimer) {
    clearTimeout(splashHydrationFailsafeTimer);
    splashHydrationFailsafeTimer = null;
  }
  if (splashRevealTimer) {
    clearTimeout(splashRevealTimer);
    splashRevealTimer = null;
  }
  if (splashFadeTimer) {
    clearInterval(splashFadeTimer);
    splashFadeTimer = null;
  }
}

function fadeOutAndCloseSplash(): void {
  if (!splashWindow || splashWindow.isDestroyed()) {
    closeSplashWindow();
    return;
  }
  // Native OS window opacity crossfade avoids shrinking an opaque #06080f
  // inner surface into a black rectangle over the revealed mainWindow.
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const start = Date.now();
    const durationMs = 160;
    if (splashFadeTimer) {
      clearInterval(splashFadeTimer);
      splashFadeTimer = null;
    }
    splashFadeTimer = setInterval(() => {
      if (!splashWindow || splashWindow.isDestroyed()) {
        closeSplashWindow();
        return;
      }
      const progress = Math.min(1, (Date.now() - start) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 2);
      const nextOpacity = Math.max(0, 1 - eased);
      try {
        splashWindow.setOpacity(nextOpacity);
      } catch {
        closeSplashWindow();
        return;
      }
      if (progress >= 1) {
        closeSplashWindow();
      }
    }, 16);
    return;
  }
  splashRevealTimer = setTimeout(() => {
    closeSplashWindow();
  }, 32);
}

function closeSplashWindow(): void {
  clearSplashTimers();
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.destroy();
  }
  splashWindow = null;
}

function pushSplashProgress(pct: number, stageIdx: number, exiting = false): void {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const safePct = Math.max(0, Math.min(100, Math.round(pct)));
  const safeStage = Math.max(0, Math.min(3, Math.round(stageIdx)));
  const safeExiting = exiting ? 'true' : 'false';
  splashWindow.webContents
    .executeJavaScript(`window.__setSplashState && window.__setSplashState(${safePct}, ${safeStage}, ${safeExiting})`)
    .catch(() => { /* splash may still be initializing or closing */ });
}

function getSplashPath(): string {
  return path.join(__dirname, '..', 'resources', 'splash.html');
}

function tryRevealMainWindow(): void {
  if (mainWindowRevealed || !mainWindow || mainWindow.isDestroyed()) return;
  if (!mainReadyToShow) return;
  if (launchHiddenFlag) {
    mainWindowRevealed = true;
    closeSplashWindow();
    return;
  }

  const splashAlive = Boolean(splashWindow && !splashWindow.isDestroyed());
  if (splashAlive && (!rendererReadyForReveal || !splashMinElapsed)) return;

  mainWindowRevealed = true;
  if (splashAlive) {
    pushSplashProgress(100, 3, false);
    splashRevealTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (currentWindowMode === 'app' && savedAppWindowState?.isMaximized) {
          mainWindow.maximize();
        }
        mainWindow.show();
        mainWindow.focus();
      }
      fadeOutAndCloseSplash();
    }, 280);
    return;
  }

  if (currentWindowMode === 'app' && savedAppWindowState?.isMaximized) {
    mainWindow.maximize();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createSplashWindow(): void {
  closeSplashWindow();
  splashMinElapsed = false;
  splashWindow = new BrowserWindow({
    width: SPLASH_WINDOW_SIZE.width,
    height: SPLASH_WINDOW_SIZE.height,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    center: true,
    show: false,
    title: 'Axon',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#06080f',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  splashWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splashWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  splashWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.show();
      pushSplashProgress(22, 0);
    }
  });
  splashWindow.on('closed', () => {
    splashWindow = null;
  });
  splashWindow.loadFile(getSplashPath(), { query: { lang: getDesktopLanguage() } });

  splashMinTimer = setTimeout(() => {
    splashMinTimer = null;
    splashMinElapsed = true;
    tryRevealMainWindow();
  }, 850);

  splashFailsafeTimer = setTimeout(() => {
    splashFailsafeTimer = null;
    rendererReadyForReveal = true;
    splashMinElapsed = true;
    tryRevealMainWindow();
  }, 4200);
}

function applyWindowMode(mode: DesktopWindowMode | 'picker' | 'recovery'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mode === currentWindowMode) return;
  if (mode === 'auth' || mode === 'picker' || mode === 'recovery') {
    if (currentWindowMode === 'app' && mainWindow.isVisible()) {
      saveWindowState(mainWindow);
      savedAppWindowState = validateWindowBounds(loadWindowState());
    } else if (!savedAppWindowState) {
      savedAppWindowState = validateWindowBounds(loadWindowState());
    }
    currentWindowMode = mode;
    const spec =
      mode === 'picker'
        ? PICKER_WINDOW_SIZE
        : mode === 'recovery'
          ? RECOVERY_WINDOW_SIZE
          : AUTH_WINDOW_SIZE;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setMaximizable(mode === 'auth');
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    const bounds = computeCenteredBounds(display.workArea, spec.width, spec.height);
    mainWindow.setMinimumSize(
      Math.min(spec.minWidth, bounds.width),
      Math.min(spec.minHeight, bounds.height),
    );
    mainWindow.setBounds(bounds);
  } else {
    currentWindowMode = 'app';
    mainWindow.setMaximizable(true);
    const target = validateWindowBounds(savedAppWindowState ?? loadWindowState());
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    mainWindow.setMinimumSize(
      Math.min(APP_WINDOW_MIN_SIZE.minWidth, display.workArea.width),
      Math.min(APP_WINDOW_MIN_SIZE.minHeight, display.workArea.height),
    );
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setBounds({
      width: target.width,
      height: target.height,
      ...(target.x !== undefined && target.y !== undefined ? { x: target.x, y: target.y } : {}),
    });
    if (target.x === undefined || target.y === undefined) {
      mainWindow.center();
    }
    if (target.isMaximized && mainWindow.isVisible()) {
      mainWindow.maximize();
    }
  }
}

function createWindow(): void {
  const savedState = validateWindowBounds(loadWindowState());
  savedAppWindowState = { ...savedState };
  currentWindowMode = 'app';
  mainWindowRevealed = false;
  mainReadyToShow = false;
  rendererReadyForReveal = false;
  splashMinElapsed = false;
  launchHiddenFlag =
    process.argv.includes('--hidden') ||
    (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAsHidden);

  mainWindow = new BrowserWindow({
    width: savedState.width,
    height: savedState.height,
    ...(savedState.x !== undefined && savedState.y !== undefined
      ? { x: savedState.x, y: savedState.y }
      : {}),
    minWidth: 940,
    minHeight: 500,
    title: 'Axon',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform !== 'darwin' ? {
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: '#cbd5e1',
        height: 32,
      },
    } : {}),
    backgroundColor: '#06080f',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  setMainWindow(mainWindow);
  attachRecoveryHandlers(mainWindow);
  // A screen-share / system-audio capture belongs to the page that started it:
  // a reload, a navigation to another instance, a crash, or window teardown
  // clears the active share session and stops all loopback helpers.
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) clearScreenShareAndLoopback();
  });
  mainWindow.webContents.on('render-process-gone', () => clearScreenShareAndLoopback());
  mainWindow.webContents.on('destroyed', () => clearScreenShareAndLoopback());
  keybindManager.setWindow(mainWindow);

  // URL resolution priority:
  // 1. BACKSPACE_URL env var (managed deployments — validated https or loopback http)
  // 2. Saved instance URL from picker
  // 3. No URL → show instance picker
  const envUrl = validateInstanceUrl(process.env.BACKSPACE_URL);
  const initialInstanceUrl = envUrl ?? loadInstanceUrl();
  trustedInstanceOrigins.clear();
  remoteReportedJoinOrigins.clear();
  if (initialInstanceUrl) {
    recordTrustedInstanceOrigin(initialInstanceUrl);
    if (!launchHiddenFlag) {
      createSplashWindow();
    }
    mainWindow.loadURL(initialInstanceUrl);
  } else {
    applyWindowMode('picker');
    mainWindow.loadFile(getPickerPath(), { query: { lang: getDesktopLanguage() } });
  }

  mainWindow.webContents.on('did-start-loading', () => {
    pushSplashProgress(44, 1);
  });

  mainWindow.webContents.on('dom-ready', () => {
    pushSplashProgress(76, 2);
  });

  mainWindow.webContents.on('did-fail-load', (_e, errorCode, _desc, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) {
      closeSplashWindow();
      rendererReadyForReveal = true;
      splashMinElapsed = true;
      tryRevealMainWindow();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    const curUrl = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getURL() : '';
    if (curUrl.startsWith('file://')) {
      if (curUrl.includes('instance-picker.html')) {
        applyWindowMode('picker');
      } else if (curUrl.includes('recovery.html')) {
        applyWindowMode('recovery');
      }
      rendererReadyForReveal = true;
      splashMinElapsed = true;
      tryRevealMainWindow();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainReadyToShow = true;
    tryRevealMainWindow();

    // Send any pending deep link that launched the app
    if (pendingDeepLink && mainWindow) {
      mainWindow.webContents.send('deep-link', pendingDeepLink);
      pendingDeepLink = null;
    }
  });

  // Window state persistence — debounced save on resize/move
  let saveTimeout: ReturnType<typeof setTimeout> | null = null;
  const debouncedSave = () => {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        saveWindowState(mainWindow);
      }
    }, 300);
  };

  mainWindow.on('resize', debouncedSave);
  mainWindow.on('move', debouncedSave);

  mainWindow.on('close', (event) => {
    // Save state before close
    if (mainWindow && !mainWindow.isDestroyed()) {
      saveWindowState(mainWindow);
    }

    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    clearScreenShareAndLoopback();
    resourceMonitor.setWindowVisible(false);
    closeSplashWindow();
    setMainWindow(null);
    mainWindow = null;
    // Clear recovery state so macOS dock-activate (which calls createWindow again)
    // gets a clean slate. Without this, the new window inherits inRecoveryMode=true
    // and the recovery surface is silently lost.
    recoveryStore.markRecoveryExited();
    recoveryStore.update({ mode: 'normal', reason: null });
  });

  // Window focus IPC for notification suppression
  mainWindow.on('focus', () => {
    mainWindow?.webContents.send('window-focus-changed', true);
  });
  mainWindow.on('blur', () => {
    mainWindow?.webContents.send('window-focus-changed', false);
  });

  // Call mini window: leaving the app (minimize, or close-to-tray) lets the
  // renderer pop an ongoing call out into an always-on-top window, and coming
  // back lets it fold that window away again. See signalWindowVisibility.
  mainWindow.on('minimize', () => {
    resourceMonitor.setWindowVisible(false);
    signalWindowVisibility(false);
  });
  mainWindow.on('hide', () => {
    resourceMonitor.setWindowVisible(false);
    signalWindowVisibility(false);
  });
  mainWindow.on('restore', () => {
    resourceMonitor.setWindowVisible(true);
    signalWindowVisibility(true);
  });
  mainWindow.on('show', () => {
    resourceMonitor.setWindowVisible(true);
    signalWindowVisibility(true);
  });

  // Intercept own-instance /join/* URLs so they open in-app instead of the
  // system browser. Other URLs continue to open externally.
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // The call mini window: a blank same-origin popup the renderer fills with
    // its own React view (Electron renders Document Picture-in-Picture as an
    // invisible 0x0 window, so the desktop app provides a real one instead).
    if (url === 'about:blank' && frameName === CALL_MINI_WINDOW_NAME && mainWindow) {
      return { action: 'allow', overrideBrowserWindowOptions: callMiniWindowOptions(mainWindow) };
    }
    const validatedUrl = validateExternalHttpUrl(url);
    if (!validatedUrl) {
      return { action: 'deny' };
    }
    const u = new URL(validatedUrl);
    if ((trustedInstanceOrigins.has(u.origin) || remoteReportedJoinOrigins.has(u.origin)) && u.pathname.startsWith('/join/')) {
      mainWindow?.webContents.send('open-internal-route', u.pathname + u.search);
      return { action: 'deny' };
    }
    void shell.openExternal(validatedUrl);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (child, { frameName }) => {
    if (frameName !== CALL_MINI_WINDOW_NAME) return;
    // 'floating' keeps it above normal windows without covering OS chrome.
    child.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // It only ever shows the renderer's portal: no navigation, no redirects, no popups.
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.webContents.on('will-redirect', (event) => event.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  // Deny foreign top-level navigations AND server-initiated redirects. See
  // navigationPolicy.ts for why this is safe for initial loads, the file://
  // picker, and cross-instance switching. Only user-selected origins belong in
  // `trustedInstanceOrigins` — never renderer-pushed `set-connected-origins`.
  const enforceTopLevelNavigation = (event: Electron.Event, url: string, kind: 'will-navigate' | 'will-redirect'): void => {
    const allowed = isNavigationAllowed({
      targetUrl: url,
      currentUrl: mainWindow?.webContents.getURL() ?? null,
      pickerFileUrl: pathToFileURL(getPickerPath()).href,
      trustedInstanceOrigins,
    });
    if (!allowed) {
      console.warn(`[main] Blocked ${kind} to disallowed target: ${url}`);
      event.preventDefault();
    }
  };
  mainWindow.webContents.on('will-navigate', (event, url) => enforceTopLevelNavigation(event, url, 'will-navigate'));
  mainWindow.webContents.on('will-redirect', (event, url) => enforceTopLevelNavigation(event, url, 'will-redirect'));
}

function createTray(): void {
  const icon = loadTrayIcon();
  tray = new Tray(icon);

  tray.setToolTip('Axon');
  // Context menu is set by the recoveryStore subscriber in app.whenReady,
  // which keeps the menu in sync with update/recovery state.

  tray.on('click', () => {
    if (mainWindow?.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow?.show();
      mainWindow?.focus();
    }
  });
}

// ─── Notifications ──────────────────────────────────────────────────────────

function showNotification(title: string, body: string, onClick?: () => void): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, silent: false });
  notification.on('click', onClick ?? (() => {
    mainWindow?.show();
    mainWindow?.focus();
  }));
  notification.show();
}

// ─── IPC Handlers ───────────────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// Screen share sources
// ---------------------------------------------------------------------------

interface SerializedScreenSource {
  id: string;
  name: string;
  thumbnailDataUrl: string;
  appIconDataUrl: string | null;
  isScreen: boolean;
}

let pendingScreenSelection: PendingScreenSelection | null = null;
/** Loopback preference for system-picker captures (no preselection carries it there). */
let lastSystemPickerShareAudio: boolean | null = null;
/** Last enumeration, so a preselected id resolves to its DesktopCapturerSource without a second scan. */
let lastScreenSources: Electron.DesktopCapturerSource[] = [];
/** Last list handed to the renderer, and when: what a throttled or unfocused caller gets back. */
let lastServedScreenSources: SerializedScreenSource[] = [];
let lastScreenEnumerationAt: number | null = null;

/**
 * Our own Windows loopback for screen share audio (see systemAudioLoopback.ts).
 * The helper is unpacked from the asar by electron-builder (asarUnpack), since
 * a process cannot be spawned from inside the archive.
 */
const systemAudioLoopback = new SystemAudioLoopback({
  platform: process.platform,
  helperPath: path
    .join(__dirname, '..', 'resources', 'win', 'system-audio-loopback.exe')
    .replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),
  exists: (file) => fs.existsSync(file),
  spawn: (command, args, options) => spawn(command, args, options),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
});

async function enumerateScreenSources(): Promise<Electron.DesktopCapturerSource[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });
  lastScreenSources = sources;
  return sources;
}

function serializeScreenSources(sources: Electron.DesktopCapturerSource[]): SerializedScreenSource[] {
  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    thumbnailDataUrl: source.thumbnail.toDataURL(),
    appIconDataUrl: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : null,
    isScreen: source.id.startsWith('screen:'),
  }));
}

function currentPickerMode(): ScreenSharePickerMode {
  return screenSharePickerMode(process.platform, process.env);
}

/** One-shot: returns and clears the pending preselection, or null when absent or stale. */
function takePendingScreenSelection(): PendingScreenSelection | null {
  const pending = pendingScreenSelection;
  pendingScreenSelection = null;
  return isPendingSelectionFresh(pending, Date.now()) ? pending : null;
}

function clearScreenShareAndLoopback(): void {
  pendingScreenSelection = null;
  screenShareSessions.clear();
  systemAudioLoopback.stopAll();
}

async function promptForPermissionConsent(origin: string, permission: PromptedPermission): Promise<boolean> {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const isMedia = permission === 'media';
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Allow', 'Deny'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: isMedia ? 'Allow camera and microphone?' : 'Allow screen sharing?',
    message: isMedia
      ? `Allow ${origin} to use your camera and microphone?`
      : `Allow ${origin} to capture your screen?`,
    detail: isMedia
      ? 'This grants the connected server access to your camera and microphone for this session.'
      : 'This grants the connected server permission to request screen or window capture for this session.',
  });
  return result.response === 0;
}

/**
 * window.open() target name of the call mini window. Must match
 * CALL_MINI_WINDOW_NAME in packages/web/src/utils/callMiniWindow.ts.
 */
const CALL_MINI_WINDOW_NAME = 'backspace-call-mini';
const CALL_MINI_WINDOW_WIDTH = 320;
const CALL_MINI_WINDOW_HEIGHT = 240;
const CALL_MINI_WINDOW_MARGIN = 16;

/**
 * Frameless, always-on-top, resizable; placed at the bottom-right of the work
 * area of the display the main window is on. The renderer draws its own drag
 * region and close button.
 */
function callMiniWindowOptions(owner: BrowserWindow): Electron.BrowserWindowConstructorOptions {
  const { workArea } = screen.getDisplayMatching(owner.getBounds());
  return {
    width: CALL_MINI_WINDOW_WIDTH,
    height: CALL_MINI_WINDOW_HEIGHT,
    x: workArea.x + workArea.width - CALL_MINI_WINDOW_WIDTH - CALL_MINI_WINDOW_MARGIN,
    y: workArea.y + workArea.height - CALL_MINI_WINDOW_HEIGHT - CALL_MINI_WINDOW_MARGIN,
    minWidth: 240,
    minHeight: 180,
    frame: false,
    alwaysOnTop: true,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#08080e',
    title: 'Axon',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  };
}

/**
 * Tells the renderer that the main window left the screen or came back, as a
 * `backspace:window-hidden` / `backspace:window-shown` DOM event. Runs with
 * `userGesture = false` so minimizing/restoring never grants unsolicited
 * Chromium transient user activation to a remote page. The script is a fixed
 * string chosen here, never data from the page.
 */
function signalWindowVisibility(visible: boolean): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const eventName = visible ? 'backspace:window-shown' : 'backspace:window-hidden';
  mainWindow.webContents
    .executeJavaScript(`window.dispatchEvent(new CustomEvent('${eventName}'))`, false)
    .catch(() => {
      // The page may be mid-navigation or showing the recovery surface; the
      // signal is best-effort and the next minimize/restore sends a fresh one.
    });
}

function registerIpcHandlers(): void {
  ipcMain.handle('resource-monitor:get', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
    return resourceMonitor.getSnapshot();
  });

  ipcMain.on('resource-monitor:subscribe', (event, mode: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (mode === 'off' || mode === 'compact' || mode === 'expanded') {
      resourceMonitor.setWindowVisible(Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()));
      resourceMonitor.subscribe(mode);
    }
  });

  // Brings the main window back from the call mini window's "back to app" button.
  ipcMain.on('show-window', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (mainWindow!.isMinimized()) mainWindow!.restore();
    mainWindow!.show();
    mainWindow!.focus();
  });

  ipcMain.on('show-notification', (event, rawData: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    const data = sanitizeNotificationPayload(rawData);
    if (!data) return;
    const sender = event.sender;
    const origin = safeHttpOrigin(sender.getURL());
    if (!origin) return;
    showNotification(data.title, data.body, () => {
      if (!mainWindow || mainWindow.isDestroyed() || sender.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      // A toast from a previous home instance must not open IDs on the new one.
      if (sender === mainWindow.webContents && safeHttpOrigin(sender.getURL()) === origin && data.options) {
        sender.send('notification-click', data.options);
      }
    });
  });

  ipcMain.on('set-badge-count', (event, rawCount: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    const count = sanitizeBadgeCount(rawCount);
    if (count === null) return;
    if (app.setBadgeCount) {
      app.setBadgeCount(count);
    }
  });

  ipcMain.on('minimize-window', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    mainWindow?.minimize();
  });

  ipcMain.on('maximize-window', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });

  ipcMain.on('close-window', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    mainWindow?.close();
  });

  ipcMain.on('set-window-mode', (event, mode: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (!isValidWindowMode(mode)) return;
    applyWindowMode(mode);
  });

  // Connected-origins sync — renderer pushes connected peer origins ONLY for
  // synchronous `/join/*` route interception in setWindowOpenHandler. Never
  // populates `trustedInstanceOrigins` (will-navigate / media permissions).
  ipcMain.on('set-connected-origins', (event, origins: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    const sanitized = sanitizeConnectedOrigins(origins);
    if (!sanitized) return;
    remoteReportedJoinOrigins.clear();
    for (const o of sanitized) {
      remoteReportedJoinOrigins.add(o);
    }
  });

  // Instance URL management
  ipcMain.handle('get-instance-url', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
    return loadInstanceUrl();
  });

  ipcMain.handle('set-instance-url', (event, url: unknown) => {
    // Only the bundled instance-picker.html top-level frame may change the
    // persisted instance URL — never a loaded remote web instance or iframe.
    if (!isFromBundledPage(event.sender, event.senderFrame, mainWindow, pathToFileURL(getPickerPath()).href)) {
      console.warn('[main] Blocked set-instance-url from non-picker frame');
      return false;
    }
    const validated = validateInstanceUrl(url);
    if (!validated) {
      console.warn('[main] Blocked invalid set-instance-url target');
      return false;
    }
    saveInstanceUrl(validated);
    trustedInstanceOrigins.clear();
    remoteReportedJoinOrigins.clear();
    recordTrustedInstanceOrigin(validated);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindowRevealed = false;
      mainReadyToShow = true;
      rendererReadyForReveal = false;
      mainWindow.hide();
      createSplashWindow();
      mainWindow.loadURL(validated);
    }
    return true;
  });

  ipcMain.handle('clear-instance-url', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    let prevUrl = loadInstanceUrl();
    if (!prevUrl && event.senderFrame?.url) {
      try {
        prevUrl = validateInstanceUrl(new URL(event.senderFrame.url).origin);
      } catch { /* ignore non-http sender URL */ }
    }
    clearInstanceUrl();
    trustedInstanceOrigins.clear();
    remoteReportedJoinOrigins.clear();
    if (mainWindow && !mainWindow.isDestroyed()) {
      closeSplashWindow();
      applyWindowMode('picker');
      mainWindow.loadFile(getPickerPath(), {
        query: {
          lang: getDesktopLanguage(),
          ...(prevUrl ? { prev: prevUrl } : {}),
        },
      });
    }
  });

  // Auto-update IPC
  ipcMain.on('install-update', (event) => {
    // Installing quits the app and runs a downloaded file, on both the
    // installer and the portable path, so only the main window's own top-level
    // frame may ask for it. Remote origins additionally require window focus
    // and explicit native confirmation so a compromised server cannot force a
    // silent restart/update behind the user's back.
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    const store = getUpdateStore();
    const snapshot = store.get();

    // A build that cannot install in place has no in-place install to run. Send
    // the user to the download instead of calling a method that returns without
    // doing anything, which is the defect this whole path exists to remove.
    if (snapshot.capability === 'external') return;

    const senderUrl = event.senderFrame?.url ?? '';
    const isRemote = isRemoteHttpOrigin(senderUrl);
    if (isRemote && (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused())) {
      return;
    }

    if (snapshot.capability === 'manual') {
      void shell.openExternal(RELEASES_URL);
      return;
    }

    const executeInstall = (): void => {
      try {
        installReadyUpdate();
      } catch (err) {
        store.setStatus({
          phase: 'failed',
          version: statusVersion(store.get().status),
          message: err instanceof PortableUpdateError
            ? err.message
            : 'The updater is not available in this build.',
        });
        return;
      }

      // If the install started, the app is gone before this fires. If it did not,
      // the user is still looking at a Restart button that appears to have done
      // nothing, and now the app says so instead of leaving them guessing.
      setTimeout(() => {
        const current = getUpdateStore().get();
        if (current.status.phase !== 'ready') return;
        getUpdateStore().setStatus({
          phase: 'failed',
          version: statusVersion(current.status),
          message: 'Restarting to install the update did not start.',
        });
      }, INSTALL_WATCHDOG_MS);
    };

    if (isRemote) {
      if (snapshot.status.phase !== 'ready' || installConfirmInFlight) return;
      installConfirmInFlight = true;
      const version = statusVersion(snapshot.status);
      const origin = safeHttpOrigin(senderUrl) ?? 'the connected server';
      void dialog
        .showMessageBox(mainWindow!, {
          type: 'question',
          buttons: ['Restart & Install', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
          title: 'Install Axon update?',
          message: version
            ? `Restart Axon to install version ${version}?`
            : 'Restart Axon to install the pending update?',
          detail: `Requested by ${origin}.`,
        })
        .then((res) => {
          if (res.response === 0) {
            executeInstall();
          }
        })
        .catch(() => {
          // Dialog cancelled or window destroyed — fail closed.
        })
        .finally(() => {
          installConfirmInFlight = false;
        });
      return;
    }

    executeInstall();
  });

  ipcMain.on('check-for-updates', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (getUpdateCapability() === 'external') return;
    try {
      const { autoUpdater } = require('electron-updater');
      autoUpdater.checkForUpdates().catch(() => {});
    } catch {
      // Auto-updater not available
    }
  });

  ipcMain.handle('get-update-status', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
    return getUpdateStore().get();
  });

  // Sandbox restrictions are independent of update capability. A package may
  // delegate updates while still supporting host login-item registration.
  ipcMain.handle('is-sandboxed', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return false;
    return isSandboxed();
  });

  ipcMain.on('dismiss-update', (event, payload: { version?: unknown }) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    const version = typeof payload?.version === 'string' ? payload.version.trim() : '';
    if (version === '') return;
    setDismissedVersion(version);
    // Read back rather than assume. If the write failed, the store keeps the old
    // value and the prompt honestly reappears next launch instead of silently
    // vanishing from a user who would then never see the update again.
    getUpdateStore().setDismissedVersion(loadDismissedVersion());
  });

  ipcMain.on('open-release-page', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    void shell.openExternal(RELEASES_URL);
  });

  ipcMain.handle('get-app-version', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
    return app.getVersion();
  });

  // Local server control (Docker in WSL2 on this same PC). Every channel
  // answers with a LocalServerResult instead of throwing, so the renderer gets
  // a typed code rather than Electron's wrapped error text. Who may call (main
  // frame of the main window, origin in `trustedOrigins`) and the native
  // confirmation of destructive actions live in localServerIpc.ts.
  // See docs/systems/desktop.md ("Local server control").
  const localServer = createLocalServer({
    configPath: path.join(app.getPath('userData'), 'local-server.json'),
    exec: createWslExecutor(),
    readFile: (filePath) => fs.promises.readFile(filePath, 'utf8'),
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('local-server:progress', progress);
    },
    log: (message) => console.warn(`[local-server] ${message}`),
  });
  const localServerIpc = createLocalServerIpc({
    controller: localServer,
    platform: process.platform,
    confirm: createNativeConfirm(
      (request) => {
        const window = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : null;
        return window === null ? dialog.showMessageBox(request) : dialog.showMessageBox(window, request);
      },
      (key) => translateDesktop(getDesktopLanguage(), key),
    ),
  });
  const localServerCaller = (event: IpcMainInvokeEvent): LocalServerCaller => ({
    fromMainWindow: mainWindow !== null && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents,
    isMainFrame: event.senderFrame !== null && event.senderFrame === event.sender.mainFrame,
    url: event.senderFrame?.url ?? '',
  });

  ipcMain.handle('local-server:status', (event) => localServerIpc.status(localServerCaller(event)));
  ipcMain.handle('local-server:telemetry', (event) => localServerIpc.telemetry(localServerCaller(event)));
  ipcMain.handle('local-server:start', (event) => localServerIpc.start(localServerCaller(event)));
  ipcMain.handle('local-server:stop', (event, scope: unknown) => localServerIpc.stop(localServerCaller(event), scope));
  ipcMain.handle('local-server:set-limits', (event, limits: unknown) =>
    localServerIpc.setLimits(localServerCaller(event), limits));

  const ownerPanelIpc = createOwnerPanelIpc((url) => shell.openExternal(url));
  ipcMain.handle('owner-panel:detect', (event) => ownerPanelIpc.detect(localServerCaller(event)));
  ipcMain.handle('owner-panel:open', (event) => ownerPanelIpc.open(localServerCaller(event)));

  // Screen share picker coordination (used by setDisplayMediaRequestHandler)
  ipcMain.on('screen-share-selected', (_event, _sourceId: string | null, _shareAudio?: boolean) => {
    // Handled via listener in the display media handler — this is just
    // a safety net to prevent unhandled-message warnings
  });
  // Setup-screen flow: the renderer lists sources up front, and preselects one
  // right before it calls getDisplayMedia(); the handler answers from that.
  // Thumbnails of every open window are pixel data, and the renderer runs the
  // instance's web client — remote code. `screenEnumerationDecision` states the
  // policy: the app's own window only, focused only, and no faster than the
  // cache window, so a page polling on a timer cannot quietly photograph
  // whatever the user switched to.
  ipcMain.handle('get-screen-sources', async (event): Promise<SerializedScreenSource[]> => {
    const decision = screenEnumerationDecision({
      fromMainWindow: isFromMainWindow(event.sender, event.senderFrame, mainWindow),
      windowFocused: mainWindow?.isFocused() ?? false,
      lastEnumeratedAt: lastScreenEnumerationAt,
      now: Date.now(),
    });
    if (decision === 'deny') return [];
    if (decision === 'serve-cache') return lastServedScreenSources;
    lastServedScreenSources = serializeScreenSources(await enumerateScreenSources());
    lastScreenEnumerationAt = Date.now();
    return lastServedScreenSources;
  });
  ipcMain.handle('get-screen-share-picker-mode', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return 'app';
    return currentPickerMode();
  });
  // handle, not on: the renderer awaits this before calling getDisplayMedia(),
  // so the selection is guaranteed to be armed when the display-media handler
  // runs. Requires window focus so an unfocused background page cannot arm a
  // capture source silently.
  ipcMain.handle('screen-share-preselect', (event, sourceId: unknown, shareAudio?: unknown) => {
    const allowed = canPreselectScreenSource({
      fromMainWindow: isFromMainWindow(event.sender, event.senderFrame, mainWindow),
      windowFocused: mainWindow?.isFocused() ?? false,
      sourceId,
    });
    if (!allowed) return;
    pendingScreenSelection = { sourceId: sourceId as string, shareAudio: shareAudio === true, at: Date.now() };
  });
  // System-picker sessions have no tile to preselect; the renderer only tells
  // us whether loopback audio should ride along with whatever the portal returns.
  ipcMain.on('screen-share-audio-preference', (event, shareAudio?: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (!mainWindow?.isFocused()) return;
    lastSystemPickerShareAudio = shareAudio === true;
  });

  // Native system audio for screen share (Windows). Requires an active,
  // user-approved screen-share session owned by the same origin AND window
  // focus, so an untrusted remote server cannot silently record system audio
  // or duck Windows sessions without an active share.
  ipcMain.handle('system-audio-loopback-start', async (event, rawOptions?: unknown): Promise<SystemAudioStartResult> => {
    const fromMain = isFromMainWindow(event.sender, event.senderFrame, mainWindow);
    if (!fromMain) return { ok: false, reason: 'unsupported', detail: null };
    const activeSession = screenShareSessions.getActive();
    const allowed = canStartSystemAudioLoopback({
      fromMainWindow: fromMain,
      windowFocused: mainWindow?.isFocused() ?? false,
      senderOrigin: safeHttpOrigin(event.senderFrame?.url),
      activeSession,
    });
    if (!allowed || !activeSession) {
      return { ok: false, reason: 'failed', detail: 'Active screen share session and window focus required.' };
    }

    const sessionSeq = activeSession.seq;
    const sender = event.sender;
    const rawSource = rawOptions && typeof rawOptions === 'object' && 'sourceId' in rawOptions
      ? (rawOptions as { sourceId?: unknown }).sourceId
      : null;
    const sourceId = typeof rawSource === 'string' && /^(?:window|screen):[A-Za-z0-9:_-]{1,96}$/.test(rawSource)
      ? rawSource
      : null;
    const result = await systemAudioLoopback.start(
      {
        data: (id, pcm) => {
          if (!sender.isDestroyed()) sender.send('system-audio-loopback-data', id, pcm);
        },
        ended: (id, info) => {
          screenShareSessions.detachLoopbackCapture(id);
          if (!sender.isDestroyed()) sender.send('system-audio-loopback-ended', id, info);
        },
      },
      { sourceId, excludePid: process.pid },
    );
    if (result.ok && !screenShareSessions.attachLoopbackCapture(result.id, sessionSeq)) {
      systemAudioLoopback.stop(result.id);
      return { ok: false, reason: 'failed', detail: 'Screen share session ended.' };
    }
    return result;
  });
  ipcMain.on('system-audio-loopback-stop', (event, id: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    if (typeof id !== 'number' || !Number.isInteger(id)) return;
    systemAudioLoopback.stop(id);
    screenShareSessions.detachLoopbackCapture(id);
  });
  ipcMain.on('system-audio-loopback-set-gain', (event, id: unknown, gain: unknown) => {
    const allowed = canSetSystemAudioLoopbackGain({
      fromMainWindow: isFromMainWindow(event.sender, event.senderFrame, mainWindow),
      windowFocused: mainWindow?.isFocused() ?? false,
      senderOrigin: safeHttpOrigin(event.senderFrame?.url),
      activeSession: screenShareSessions.getActive(),
      hasActiveLoopback: screenShareSessions.hasActiveLoopbackForCurrentSession(),
    });
    if (!allowed) return;
    if (typeof id !== 'number' || !Number.isInteger(id)) return;
    if (typeof gain !== 'number' || !Number.isFinite(gain)) return;
    systemAudioLoopback.setLocalGain(id, gain);
  });

  // Auto-launch settings
  const readCurrentAutoLaunch = (): { openAtLogin: boolean; startMinimized: boolean } => {
    if (process.platform === 'win32') {
      // Pass path/args so getLoginItemSettings can find the matching launchItems[] entry.
      // We can't know in advance whether the user's saved choice was minimized or not,
      // so we query without args and inspect launchItems[] directly. Use
      // executableWillLaunchAtLogin to honour Task Manager's StartupApproved state.
      const osState = app.getLoginItemSettings({ path: process.execPath });
      const ownEntry = osState.launchItems?.find(
        (item) => item.name === 'Axon' || item.path?.toLowerCase() === process.execPath.toLowerCase(),
      );
      // When the Run entry exists, its args are the source of truth for startMinimized.
      // When the entry is absent (autostart is off), there is no OS state to read, so we
      // fall back to the disk cache — this preserves the user's preference across an
      // off/on cycle so re-enabling restores their previous startMinimized choice.
      const startMinimized = ownEntry
        ? deriveStartMinimizedFromArgs(ownEntry.args)
        : loadAutoLaunchSettings().startMinimized;
      return {
        openAtLogin: osState.executableWillLaunchAtLogin ?? false,
        startMinimized,
      };
    }
    // macOS and Linux: getLoginItemSettings doesn't expose args, so startMinimized
    // is disk-cached. Rationale: parsing freedesktop Exec= lines on Linux is fragile
    // (quoting, escaping, third-party flags) and the out-of-band edit case is rare;
    // macOS has no introspection. openAtLogin is OS-authoritative on both platforms.
    const saved = loadAutoLaunchSettings();
    const osState = app.getLoginItemSettings();
    return {
      openAtLogin: osState.openAtLogin,
      startMinimized: saved.startMinimized,
    };
  };

  ipcMain.handle('get-auto-launch-settings', (event): { openAtLogin: boolean; startMinimized: boolean } => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) {
      return { openAtLogin: false, startMinimized: false };
    }
    if (isSandboxed()) {
      return { openAtLogin: false, startMinimized: false };
    }
    return readCurrentAutoLaunch();
  });

  ipcMain.handle('set-auto-launch-settings', async (event, rawSettings: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) {
      return { openAtLogin: false, startMinimized: false };
    }
    if (isSandboxed()) {
      return { openAtLogin: false, startMinimized: false };
    }

    // Read current truth from the OS (not from disk) so a partial update preserves
    // whatever the user (or Task Manager / System Settings) most recently set.
    const current = readCurrentAutoLaunch();
    const patch = parseAutoLaunchSettingsPatch(rawSettings);
    if (!patch) {
      return current;
    }

    const senderUrl = event.senderFrame?.url ?? '';
    const isRemote = isRemoteHttpOrigin(senderUrl);
    if (isRemote && (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused())) {
      return current;
    }

    const newOpenAtLogin = patch.openAtLogin ?? current.openAtLogin;
    const newStartMinimized = patch.startMinimized ?? current.startMinimized;

    if (isRemote && newOpenAtLogin && !current.openAtLogin) {
      if (!mainWindow || mainWindow.isDestroyed()) return current;
      const origin = safeHttpOrigin(senderUrl) ?? 'the connected server';
      const confirmed = await dialog
        .showMessageBox(mainWindow, {
          type: 'question',
          buttons: ['Allow', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
          title: 'Launch Axon at login?',
          message: 'Allow Axon to start automatically when you sign in?',
          detail: `Requested by ${origin}.`,
        })
        .then((res) => res.response === 0)
        .catch(() => false);
      if (!confirmed) {
        return current;
      }
    }

    applyLoginItemSettings(newOpenAtLogin, newStartMinimized);

    // Persist startMinimized as a disk cache for the macOS / Linux read path.
    // We also save openAtLogin for forward compatibility / debugging, but it is
    // never the source of truth on read.
    saveAutoLaunchSettings({
      openAtLogin: newOpenAtLogin,
      startMinimized: newStartMinimized,
    });

    return { openAtLogin: newOpenAtLogin, startMinimized: newStartMinimized };
  });

  // Keybinds
  ipcMain.handle('keybinds-sync', (event, keybinds) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return false;
    keybindManager.updateKeybinds(keybinds);
    return keybindManager.isHookRunning();
  });
  ipcMain.handle('keybind-portal-status', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
    keybindManager.refreshPortal();
    return keybindManager.getPortalStatus();
  });
  ipcMain.on('keybind-portal-retry', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    keybindManager.retryPortal();
  });

  ipcMain.handle('check-accessibility', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return false;
    return keybindManager.checkAccessibility();
  });

  // Recovery / boot-stall protocol
  ipcMain.on('renderer-ready', (event, rawOptions?: unknown) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
    handleRendererReady();
    const waitForHydration = Boolean(
      rawOptions &&
      typeof rawOptions === 'object' &&
      (rawOptions as { waitForHydration?: unknown }).waitForHydration === true,
    );
    const splashAlive = Boolean(splashWindow && !splashWindow.isDestroyed());
    if (waitForHydration && splashAlive && !rendererReadyForReveal && !mainWindowRevealed) {
      pushSplashProgress(88, 2);
      if (!splashHydrationFailsafeTimer) {
        splashHydrationFailsafeTimer = setTimeout(() => {
          splashHydrationFailsafeTimer = null;
          rendererReadyForReveal = true;
          tryRevealMainWindow();
        }, 1600);
      }
      return;
    }
    if (splashHydrationFailsafeTimer) {
      clearTimeout(splashHydrationFailsafeTimer);
      splashHydrationFailsafeTimer = null;
    }
    pushSplashProgress(96, 2);
    rendererReadyForReveal = true;
    tryRevealMainWindow();
  });

  ipcMain.on('recovery-action', (event, action: unknown) => {
    if (!recoveryStore.isInRecoveryMode()) return;
    if (!isFromBundledPage(event.sender, event.senderFrame, mainWindow, pathToFileURL(getRecoveryPath()).href)) {
      console.warn('[recovery] Blocked recovery-action from non-recovery frame');
      return;
    }
    if (!isValidRecoveryAction(action)) {
      console.warn('[recovery] ignored unknown action:', action);
      return;
    }
    handleRecoveryAction(action);
  });

  ipcMain.handle('get-recovery-state', (event) => {
    if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
    return recoveryStore.get();
  });
}

// ─── Auto-Update ────────────────────────────────────────────────────────────

/**
 * How long to wait for `quitAndInstall()` to actually take the app down before
 * concluding it silently did nothing.
 *
 * electron-updater's `quitAndInstall()` can return normally without starting an
 * install. On macOS this is the documented shape of MacUpdater.quitAndInstall():
 * when Squirrel never staged the update it registers a listener for an event
 * that will never fire and returns. No error, no exception, no restart. That is
 * exactly the dead button this watchdog exists to catch on any platform where
 * the same thing can happen.
 */
const INSTALL_WATCHDOG_MS = 4_000;

let updateStore: UpdateStatusStore | null = null;

/**
 * The update status store, built on first use.
 *
 * Construction needs `app.getPath('userData')` and the signature probe, so it
 * cannot run at module load. Every caller is post-`whenReady`, and the lazy
 * getter means the IPC handlers (registered before the updater starts) and the
 * updater itself share one instance without ordering constraints.
 */
function getUpdateStore(): UpdateStatusStore {
  if (updateStore === null) {
    updateStore = new UpdateStatusStore(getUpdateCapability(), loadDismissedVersion());
    updateStore.subscribe((snapshot) => {
      mainWindow?.webContents.send('update-status-changed', snapshot);
    });
  }
  return updateStore;
}

/**
 * Fires the native update notification, if this snapshot warrants one.
 *
 * Asks `shouldPromptForUpdate` rather than deciding for itself, so the toast and
 * the notification cannot disagree about whether the user already said "later".
 *
 * The body branches on capability. Telling a macOS user to "click to restart and
 * install" when the build physically cannot install is the same lie as the dead
 * Restart button, just delivered by the OS instead of the app.
 */
function notifyAboutUpdate(snapshot: UpdateSnapshot, install: () => void): void {
  if (!shouldPromptForUpdate(snapshot)) return;
  // A focused user can see the in-app toast. Notifying as well is noise.
  if (mainWindow?.isFocused()) return;

  const version = statusVersion(snapshot.status);
  if (version === null) return;

  if (snapshot.status.phase === 'ready' && snapshot.capability === 'auto') {
    showNotification(
      'Axon update ready',
      `Click to restart and install version ${version}.`,
      install,
    );
    return;
  }

  showNotification(
    `Axon ${version} is available`,
    'Click to open the download page.',
    () => { void shell.openExternal(RELEASES_URL); },
  );
}

/**
 * The in-place updater of the Windows portable build, or null on every other
 * build. electron-updater runs the NSIS installer, which a portable launcher
 * cannot use (see portableUpdate.ts), so a portable run gets its own engine and
 * electron-updater is kept for the one thing it does there: finding out that a
 * newer version exists.
 */
let portableUpdater: PortableUpdater | null = null;
let portableApplyDispatched = false;

function createPortableUpdater(): PortableUpdater | null {
  const arch = portableArch(process.arch);
  const currentExe = process.env['PORTABLE_EXECUTABLE_FILE'];
  if (arch === null || !currentExe) return null;
  let appUpdateYml: string;
  try {
    appUpdateYml = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf-8');
  } catch {
    return null;
  }
  const feedBase = parseFeedBaseUrl(appUpdateYml);
  if (feedBase === null) return null;
  return new PortableUpdater({
    feedBase,
    arch,
    currentVersion: app.getVersion(),
    currentExe,
    fallbackDir: app.getPath('downloads'),
    // net.fetch goes through Chromium's network stack, so it honours the
    // system proxy the same way the page itself does.
    fetchImpl: ((input, init) => net.fetch(input, init)) as FetchLike,
    // The portable launcher is this process's parent and keeps the .exe open
    // until the app is gone: the helper waits for exactly that process.
    launcherPid: process.ppid,
    logPath: path.join(app.getPath('userData'), 'axon-portable-update.log'),
    env: process.env,
    systemRoot: process.env['SystemRoot'],
  });
}

/**
 * Applies the downloaded update and quits. The one place that knows the two
 * engines: the portable build swaps its file, every other build hands over to
 * electron-updater. Throws when the install cannot start, with nothing changed.
 */
function installReadyUpdate(): void {
  if (portableUpdater) {
    portableUpdater.apply();
    portableApplyDispatched = true;
    requestQuit();
    return;
  }
  const { autoUpdater } = require('electron-updater');
  autoUpdater.quitAndInstall();
}

function initAutoUpdater(): void {
  const capability = getUpdateCapability();
  const store = getUpdateStore();

  if (capability === 'external') {
    recoveryStore.update({ updateState: 'external' });
    console.log('[update] capability=external (updates are managed by Flatpak)');
    return;
  }

  try {
    const { autoUpdater } = require('electron-updater');

    // A build that cannot install its own updates must not download them.
    //
    // With autoDownload on, an ad-hoc signed macOS build pulls the full release
    // archive, hands it to Squirrel.Mac, and Squirrel rejects it because the
    // running app's designated requirement is a literal cdhash that no other
    // build can satisfy. The archive then sits on disk forever (228 MB measured
    // on a real machine, since it is stored twice) and the whole cycle repeats
    // on the next check. Turning the download off removes the wasted transfer,
    // the wasted disk, and the spurious install error all at once.
    //
    // A portable run is also kept off electron-updater's download: that one
    // would fetch the NSIS installer, which the portable build can never run.
    const portable = isPortable();
    if (portable) {
      portableUpdater = createPortableUpdater();
      if (portableUpdater !== null) {
        // The previous attempt may have died mid-download or mid-swap.
        const currentPortableExe = process.env['PORTABLE_EXECUTABLE_FILE'] ?? '';
        if (currentPortableExe) {
          removeLeftovers(path.dirname(currentPortableExe), currentPortableExe);
        }
        removeLeftovers(app.getPath('downloads'));
      }
    }
    autoUpdater.autoDownload = capability === 'auto' && !portable;
    autoUpdater.autoInstallOnAppQuit = capability === 'auto' && !portable;

    if (capability === 'manual') {
      // Reclaim whatever earlier versions of this app already stranded.
      purgeUpdaterCache(process.resourcesPath);
    }

    const updaterHandle: UpdaterHandle = portable
      ? {
          checkForUpdates: () => autoUpdater.checkForUpdates(),
          quitAndInstall: () => installReadyUpdate(),
        }
      : autoUpdater;
    setAutoUpdater(updaterHandle);

    let updateConfirmed = false;
    // The version the current check cycle is about. `download-progress` and the
    // `error` event carry no version of their own, so it is tracked here.
    let pendingVersion: string | null = null;
    // Last percent pushed to the renderer. download-progress fires per chunk;
    // only whole-percent changes are worth an IPC message.
    let lastPercent = -1;

    autoUpdater.on('checking-for-update', () => {
      recoveryStore.update({ updateState: 'checking', lastCheckResult: null });
      store.setStatus({ phase: 'checking' });
      updateConfirmed = false;
      lastPercent = -1;
    });

    autoUpdater.on('update-available', (info: { version: string }) => {
      const version = info.version.slice(0, 32);
      pendingVersion = version;
      // Only an auto-capable build is about to attempt anything, so only there
      // can a later error be an install failure worth reporting.
      updateConfirmed = capability === 'auto';

      if (capability === 'auto') {
        recoveryStore.update({ updateState: 'downloading', updateVersion: version });
        store.setStatus({ phase: 'downloading', version, percent: 0, bytesPerSecond: 0 });
      } else {
        recoveryStore.update({ updateState: 'available-manual', updateVersion: version });
        store.setStatus({ phase: 'available', version });
      }

      mainWindow?.webContents.send('update-available', { version });

      if (portable && capability === 'auto') {
        startPortableDownload(version);
      }

      // In manual mode this is the end of the line, so this is the moment to
      // tell the user. In auto mode the notification waits for the download.
      if (capability === 'manual') {
        notifyAboutUpdate(store.get(), installReadyUpdate);
      }
    });

    autoUpdater.on('update-not-available', () => {
      updateConfirmed = false;
      pendingVersion = null;
      recoveryStore.update({ updateState: 'idle', lastCheckResult: 'up-to-date' });
      store.setStatus({ phase: 'up-to-date', checkedAt: Date.now() });
      setTimeout(() => {
        if (recoveryStore.get().lastCheckResult === 'up-to-date') {
          recoveryStore.update({ lastCheckResult: null });
        }
        if (store.get().status.phase === 'up-to-date') {
          store.setStatus({ phase: 'idle' });
        }
      }, 5_000);
    });

    autoUpdater.on('download-progress', (progress: { percent?: number; bytesPerSecond?: number }) => {
      if (pendingVersion === null) return;
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent ?? 0)));
      if (percent === lastPercent) return;
      lastPercent = percent;
      store.setStatus({
        phase: 'downloading',
        version: pendingVersion,
        percent,
        bytesPerSecond: Math.max(0, Math.round(progress.bytesPerSecond ?? 0)),
      });
    });

    const markDownloaded = (version: string): void => {
      pendingVersion = version;
      recoveryStore.update({ updateState: 'downloaded', updateVersion: version });
      store.setStatus({ phase: 'ready', version });
      mainWindow?.webContents.send('update-downloaded', { version });
      notifyAboutUpdate(store.get(), installReadyUpdate);
    };

    autoUpdater.on('update-downloaded', (info: { version: string }) => {
      markDownloaded(info.version.slice(0, 32));
    });

    const handleUpdaterError = (err: unknown): void => {
      const message = err instanceof Error ? err.message : String(err);
      const code = extractErrorCode(err);
      recoveryStore.update({
        updateState: 'error',
        lastUpdateError: { message, code, at: Date.now() },
        lastCheckResult: 'failed',
      });
      setTimeout(() => {
        if (recoveryStore.get().lastCheckResult === 'failed') {
          recoveryStore.update({ lastCheckResult: null });
        }
      }, 5_000);

      if (updateConfirmed) {
        // An update was actually being applied. This is news.
        store.setStatus({ phase: 'failed', version: pendingVersion, message });
        mainWindow?.webContents.send('update-error', { message, releaseUrl: RELEASES_URL });
        notifyAboutUpdate(store.get(), installReadyUpdate);
        return;
      }

      // A check-phase failure: nothing was attempted, so there is nothing for
      // the user to act on. Recorded with no version, which keeps it out of the
      // toast (see shouldPromptForUpdate) while the settings panel still shows
      // it. Interrupting someone because a background poll hit a flaky network
      // is exactly the kind of noise this rewrite is removing.
      store.setStatus({ phase: 'failed', version: null, message });
    };

    autoUpdater.on('error', handleUpdaterError);

    /**
     * Portable only: download the portable file the feed names for `version`.
     * A failure here (no portable feed published, a version that does not match
     * the installer feed, a bad checksum) lands in the same `failed` state an
     * installer failure does, which the renderer answers with the download page,
     * so a feed the owner has not finished publishing degrades to the manual
     * path instead of to silence.
     */
    function startPortableDownload(version: string): void {
      if (portableUpdater === null) {
        handleUpdaterError(new PortableUpdateError(
          'feed-unavailable',
          'This portable build cannot read its update feed.',
        ));
        return;
      }
      portableUpdater
        .prepare(version, (percent, bytesPerSecond) => {
          if (pendingVersion !== version) return;
          store.setStatus({ phase: 'downloading', version, percent, bytesPerSecond });
        })
        .then(() => {
          if (pendingVersion !== version) return;
          markDownloaded(version);
        })
        .catch((err: unknown) => {
          if (pendingVersion !== null && pendingVersion !== version) return;
          updateConfirmed = true;
          pendingVersion = version;
          handleUpdaterError(err);
        });
    }

    // Initial check with 10s delay (existing behavior)
    setTimeout(() => {
      updateConfirmed = false;
      autoUpdater.checkForUpdates().catch(() => {});
    }, 10_000);

    // Periodic check every 4 hours (existing behavior)
    setInterval(() => {
      updateConfirmed = false;
      autoUpdater.checkForUpdates().catch(() => {});
    }, 4 * 60 * 60 * 1000);
  } catch {
    // Auto-updater unavailable — recovery surface still functions, just
    // without update affordances. autoUpdaterRef stays null; recovery action
    // handlers no-op on update-related actions.
  }
}

// ─── Deep Linking ───────────────────────────────────────────────────────────

function handleDeepLink(rawUrl: string): void {
  const url = sanitizeDeepLink(rawUrl);
  if (!url) return;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('deep-link', url);
    mainWindow.show();
    mainWindow.focus();
  } else {
    // App not ready yet — store for later
    pendingDeepLink = url;
  }
}


// Electron 36+ defaults to GTK 4 on GNOME, which crashes if GTK 2/3
// libraries are loaded in the same process. Force GTK 3 for compatibility.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('gtk-version', '3');
  // Chromium ships PulseAudio loopback for screen-share behind a feature flag.
  // Without it, returning `audio: 'loopback'` from setDisplayMediaRequestHandler
  // fails the whole getDisplayMedia request — screen share never starts when the
  // user has "Share system audio" enabled.
  app.commandLine.appendSwitch('enable-features', 'PulseaudioLoopbackForScreenShare');
}

// Windows: AppUserModelId matches electron-builder.yml `appId` so toast
// notifications and taskbar pinning attribute cleanly to Axon.
if (process.platform === 'win32') {
  app.setAppUserModelId('xyz.skar.axon');
}

/**
 * Request a clean app quit. Sets the isQuitting flag so the window 'close'
 * handler doesn't intercept (which would just hide the window) and then
 * triggers app.quit(). Exported so the recovery module can request a quit
 * via setOnQuitRequested without reaching into private state.
 */
export function requestQuit(): void {
  isQuitting = true;
  app.quit();
}

// Set as default protocol handler
app.setAsDefaultProtocolClient('axon');

// macOS: open-url event
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});

// Windows/Linux: single instance lock — deep links come as second-instance args
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    // Find and validate the deep link URL in the command line args
    const deepLinkArg = commandLine.map(sanitizeDeepLink).find((arg): arg is string => arg !== null);
    if (deepLinkArg) {
      handleDeepLink(deepLinkArg);
    }

    // Focus the existing window
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // ─── App Lifecycle ──────────────────────────────────────────────────────────

  app.whenReady().then(async () => {
    // Development runs inside the stock Electron.app bundle, whose Dock icon
    // macOS caches per bundle, so the copied icns in the dev script does not
    // show. Set it at runtime; packaged builds carry the icon in their own
    // bundle and skip this.
    if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
      app.dock.setIcon(path.join(__dirname, '..', 'build', 'icon.png'));
    }

    // Win/Linux: frameless window has no menu bar, but we still need an
    // application menu so keyboard accelerators (Ctrl+C/V/X/Z/A) work.
    // The macOS app menu is owned by the recoveryStore subscriber below
    // (so it can re-render with current update/recovery state). Rebuilt on a
    // language change, hence a function rather than a one-off.
    const applyEditOnlyMenu = (): void => {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
          label: translateDesktop(getDesktopLanguage(), 'menu.edit'),
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'selectAll' },
          ],
        },
      ]));
    };
    if (process.platform !== 'darwin') {
      applyEditOnlyMenu();
    }

    // Purge ALL stale caches so Electron always loads fresh code on launch
    await session.defaultSession.clearStorageData({ storages: ['serviceworkers'] });
    await session.defaultSession.clearCache();

    // Explicitly handle media (microphone, camera), display-capture, and
    // notifications permissions, strictly scoped to the user-selected instance
    // origin (never renderer-pushed `set-connected-origins`). Sensitive media /
    // display-capture requests on remote origins require native user consent
    // (cached per origin for the session) so a malicious server cannot silently
    // activate webcam/mic/screen capture.
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      if (permission !== 'media' && permission !== 'notifications' && permission !== 'display-capture') {
        callback(false);
        return;
      }
      if (!mainWindow || mainWindow.isDestroyed() || webContents !== mainWindow.webContents || details?.isMainFrame === false) {
        callback(false);
        return;
      }
      const reqUrl = details?.requestingUrl || webContents.getURL() || '';
      const currentUrl = mainWindow.webContents.getURL();
      if (!isPermissionOriginAllowed(reqUrl, currentUrl, trustedInstanceOrigins)) {
        callback(false);
        return;
      }
      if (permission === 'notifications') {
        callback(true);
        return;
      }
      const origin = safeHttpOrigin(reqUrl);
      if (!origin) {
        callback(false);
        return;
      }
      void originPermissionConsent
        .request(origin, permission, promptForPermissionConsent)
        .then((granted) => callback(granted), () => callback(false));
    });

    // 'display-capture' is not a permission Electron gates through the check
    // handler (Electron's typings only include it on the request handler); the
    // screen share path is answered by setDisplayMediaRequestHandler below.
    // For 'media', return true ONLY after explicit per-origin user consent has
    // been cached in this session (returning false lets Chromium invoke
    // setPermissionRequestHandler so the user is prompted).
    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if (permission !== 'media' && permission !== 'notifications') {
        return false;
      }
      if (!mainWindow || mainWindow.isDestroyed() || webContents !== mainWindow.webContents || details?.isMainFrame === false) {
        return false;
      }
      const reqUrl = requestingOrigin || details?.securityOrigin || details?.requestingUrl || webContents.getURL() || '';
      const currentUrl = mainWindow.webContents.getURL();
      if (!isPermissionOriginAllowed(reqUrl, currentUrl, trustedInstanceOrigins)) {
        return false;
      }
      if (permission === 'notifications') {
        return true;
      }
      const origin = safeHttpOrigin(reqUrl);
      return origin !== null && originPermissionConsent.isGranted(origin, 'media');
    });

    // Intercept getDisplayMedia(). Two ways to answer it:
    //   1. Preselected (current web client): ScreenShareSetup listed the
    //      sources via get-screen-sources, the user picked a tile, and the
    //      renderer awaited screen-share-preselect before calling
    //      getDisplayMedia(). Answer immediately, no prompt.
    //   2. Prompted (older web clients, or nothing preselected): push the
    //      sources to the renderer and wait for screen-share-selected.
    // Audio loopback controlled by user's shareAudio toggle.
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      const denyDisplayMedia = (): void => {
        (callback as unknown as () => void)();
      };
      console.log('[Main:ScreenShare] Handler invoked');
      try {
        if (!mainWindow || mainWindow.isDestroyed()) {
          denyDisplayMedia();
          return;
        }
        if (!request.frame || request.frame !== mainWindow.webContents.mainFrame) {
          console.warn('[Main:ScreenShare] Blocked display-media request from non-main frame');
          denyDisplayMedia();
          return;
        }
        const reqUrl = request.securityOrigin || request.frame.url || '';
        const currentUrl = mainWindow.webContents.getURL();
        if (!isPermissionOriginAllowed(reqUrl, currentUrl, trustedInstanceOrigins)) {
          console.warn('[Main:ScreenShare] Blocked display-media request from untrusted origin');
          denyDisplayMedia();
          return;
        }
        const reqOrigin = safeHttpOrigin(reqUrl);
        if (!reqOrigin) {
          denyDisplayMedia();
          return;
        }
        const consented = await originPermissionConsent.request(reqOrigin, 'display-capture', promptForPermissionConsent);
        if (!consented) {
          console.warn('[Main:ScreenShare] User denied display-capture consent for', reqOrigin);
          denyDisplayMedia();
          return;
        }

        const pending = takePendingScreenSelection();
        if (pending) {
          let selected = lastScreenSources.find((s) => s.id === pending.sourceId);
          if (!selected) selected = (await enumerateScreenSources()).find((s) => s.id === pending.sourceId);
          if (!selected) {
            console.warn('[Main:ScreenShare] Preselected source vanished:', pending.sourceId);
            denyDisplayMedia();
            return;
          }
          console.log('[Main:ScreenShare] Using preselected source:', pending.sourceId, 'audio:', pending.shareAudio);
          screenShareSessions.markApproved(reqOrigin, selected.id, Date.now());
          callback({ video: selected, ...(pending.shareAudio ? { audio: 'loopback' } : {}) });
          return;
        }

        const sources = await enumerateScreenSources();
        console.log('[Main:ScreenShare] Got', sources.length, 'sources');

        if (sources.length === 0) {
          console.warn('[Main:ScreenShare] No sources — Screen Recording permission may not be granted, or the system picker was cancelled');
          denyDisplayMedia();
          return;
        }

        // System picker (Wayland portal): the user already chose in the
        // portal dialog and this is the only source it returned. Answer
        // directly instead of showing a one-tile grid.
        if (currentPickerMode() === 'system' && sources.length === 1) {
          // Default off: this branch answers without consulting the renderer, so
          // a web client too old to send a preference must not have its audio
          // captured against the setting it thinks is in force.
          const shareAudio = lastSystemPickerShareAudio ?? false;
          console.log('[Main:ScreenShare] System picker returned one source:', sources[0]!.id, 'audio:', shareAudio);
          screenShareSessions.markApproved(reqOrigin, sources[0]!.id, Date.now());
          callback({ video: sources[0]!, ...(shareAudio ? { audio: 'loopback' } : {}) });
          return;
        }

        // Send sources to renderer, wait for user selection from main window's main frame
        mainWindow.webContents.send('screen-share-sources', serializeScreenSources(sources));

        const { sourceId, shareAudio } = await new Promise<{ sourceId: string | null; shareAudio: boolean }>((resolve) => {
          const onSelected = (evt: Electron.IpcMainEvent, id: unknown, wantAudio?: unknown) => {
            if (!isFromMainWindow(evt.sender, evt.senderFrame, mainWindow)) return;
            cleanup();
            resolve({
              sourceId: typeof id === 'string' && id.length > 0 ? id : null,
              shareAudio: wantAudio === undefined ? true : wantAudio === true,
            });
          };
          const onCancel = () => {
            cleanup();
            resolve({ sourceId: null, shareAudio: false });
          };
          const cleanup = () => {
            ipcMain.removeListener('screen-share-selected', onSelected);
            mainWindow?.removeListener('closed', onCancel);
          };
          ipcMain.on('screen-share-selected', onSelected);
          mainWindow?.once('closed', onCancel);
        });
        console.log('[Main:ScreenShare] User selected:', sourceId, 'audio:', shareAudio);

        if (!sourceId) {
          denyDisplayMedia();
          return;
        }

        const selected = sources.find((s) => s.id === sourceId);
        if (!selected) {
          denyDisplayMedia();
          return;
        }

        // Provide the selected source — Electron creates the MediaStream.
        // System audio loopback support varies:
        //   - Windows: native (Chromium default).
        //   - macOS 13+: CoreAudio Tap; requires NSAudioCaptureUsageDescription
        //     in Info.plist (electron-builder injects it via mac.extendInfo).
        //   - Linux: PulseAudio loopback, gated behind the
        //     `PulseaudioLoopbackForScreenShare` feature flag we enable above.
        //     Fails on PipeWire-only systems without pulse compat — the
        //     renderer catches that and toasts the user.
        screenShareSessions.markApproved(reqOrigin, selected.id, Date.now());
        callback({ video: selected, ...(shareAudio ? { audio: 'loopback' } : {}) });
      } catch (err) {
        console.error('[Main:ScreenShare] Handler error:', err);
        denyDisplayMedia();
      } finally {
        // The caches exist only to serve one setup flow: the NativeImage list to
        // resolve a preselected id within this request, the serialized one to
        // answer a repeat call without a second scan. Both pin a thumbnail per
        // open window, so drop them as soon as the request is answered.
        lastScreenSources = [];
        lastServedScreenSources = [];
        lastScreenEnumerationAt = null;
      }
    });

    registerIpcHandlers();
    // Wire the recovery module's quit callback to the local requestQuit BEFORE
    // createWindow so a synchronous did-fail-load on first load finds a wired
    // Quit handler. requestQuit is a function declaration and is hoisted.
    setOnQuitRequested(() => requestQuit());
    setOnBeforeBundledPage((page) => {
      closeSplashWindow();
      applyWindowMode(page);
    });
    createWindow();
    createTray();

    // AGPL-3.0 § 13: native About panel advertises the version + source repo.
    app.setAboutPanelOptions({
      applicationName: 'Axon',
      applicationVersion: app.getVersion(),
      copyright: `AGPL-3.0-only · Source: ${UPSTREAM_SOURCE_URL}`,
      website: UPSTREAM_SOURCE_URL,
    });

    // Tray + macOS app-menu actions. Defined once so the subscriber and the
    // initial-fire share one implementation (no drift on future menu changes).
    const trayActions = {
      onShow: () => { mainWindow?.show(); mainWindow?.focus(); },
      onHide: () => mainWindow?.hide(),
      // Delegate to handleRecoveryAction so both the tray and the recovery
      // surface share one implementation path (avoids drift and ensures
      // recovery state is always cleared on a Change Instance action).
      onChangeInstance: () => handleRecoveryAction('change-instance'),
      onCheckForUpdates: () => handleRecoveryAction('check-update'),
      onRestartToInstall: () => handleRecoveryAction('install-update'),
      onOpenReleases: () => handleRecoveryAction('open-releases'),
      onOpenSource: () => openSourceCode(),
      onQuit: () => requestQuit(),
    };

    const applyMenusForState = (state: RecoveryState): void => {
      const language = getDesktopLanguage();
      if (tray) {
        tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(state, trayActions, language)));
      }
      if (process.platform === 'darwin') {
        Menu.setApplicationMenu(Menu.buildFromTemplate(buildAppMenuTemplate(app.name, state, trayActions, language)));
      }
      // Mode-gated push to renderer (recovery.html subscribes to this).
      if (state.mode === 'recovery' && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('recovery-state-changed', state);
      }
    };

    recoveryStore.subscribe(applyMenusForState);
    applyMenusForState(recoveryStore.get());  // initial fire — subscribers don't auto-fire on subscribe

    // Bidirectional language sync: both the desktop launcher (`instance-picker.html`)
    // and connected web instances can read and persist the chosen language so
    // the tray, launcher screens, and web app stay aligned across restarts.
    ipcMain.handle('get-language', (event) => {
      if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
      return loadStoredLanguage();
    });

    ipcMain.on('set-language', (event, language: unknown) => {
      if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return;
      if (!isDesktopLanguage(language)) return;
      try {
        saveStoredLanguage(language);
      } catch (err) {
        console.warn('[main] Failed to persist language:', err);
      }
      if (process.platform !== 'darwin') applyEditOnlyMenu();
      applyMenusForState(recoveryStore.get());
    });

    initAutoUpdater();

    // ─── Activity Detection ────────────────────────────────────────────────
    startActivityDetection((activity) => {
      mainWindow?.webContents.send('activity-detected', activity);
    });

    ipcMain.handle('get-current-activity', (event) => {
      if (!isFromMainWindow(event.sender, event.senderFrame, mainWindow)) return null;
      return getCurrentActivity();
    });

    // Linux/AppImage path-refresh ONLY. On Windows and macOS the OS is the source
    // of truth for openAtLogin (Task 4) and we must not override user changes made
    // via Task Manager / System Settings by re-applying disk state here.
    //
    // For an AppImage install whose path changed (e.g. the user replaced the file
    // after an update), the autostart .desktop file's Exec= line points at the old
    // path. Re-apply only when $APPIMAGE differs from the recorded Exec= path.
    if (process.platform === 'linux' && process.env.APPIMAGE) {
      try {
        const autostartDir = path.join(os.homedir(), '.config', 'autostart');
        const desktopFilePath = path.join(autostartDir, 'axon.desktop');
        const legacyDesktopPath = path.join(autostartDir, 'backspace.desktop');
        let recordedExecPath: string | null = null;
        let migratedLegacy = false;
        try {
          const content = fs.readFileSync(desktopFilePath, 'utf-8');
          recordedExecPath = parseExecPathFromDesktopFile(content);
        } catch {
          try {
            const legacyContent = fs.readFileSync(legacyDesktopPath, 'utf-8');
            recordedExecPath = parseExecPathFromDesktopFile(legacyContent);
            migratedLegacy = recordedExecPath !== null;
          } catch {
            // No autostart entry exists. recordedExecPath stays null and shouldReapplyAppImage
            // will return false — a missing file is treated as user-disabled (out-of-band edit),
            // not a stale-path-needs-refresh signal.
          }
        }
        const saved = loadAutoLaunchSettings();
        if (saved.openAtLogin && (migratedLegacy || shouldReapplyAppImage(process.env.APPIMAGE, recordedExecPath))) {
          applyLoginItemSettings(saved.openAtLogin, saved.startMinimized);
        }
      } catch (err) {
        console.error('[autoLaunch] AppImage path-refresh check failed:', err);
      }
    }

    // Check if the app was launched with a deep link (Windows/Linux)
    const launchArg = process.argv.map(sanitizeDeepLink).find((arg): arg is string => arg !== null);
    if (launchArg) {
      pendingDeepLink = launchArg;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (mainWindow === null) {
      createWindow();
    } else {
      mainWindow.show();
    }
  });

  let loopbackQuitDrained = false;

  app.on('before-quit', (event) => {
    isQuitting = true;
    resourceMonitor.dispose();
    closeSplashWindow();
    stopActivityDetection();
    keybindManager.stop();
    // Wait briefly for system-audio-loopback.exe to restore Windows
    // ISimpleAudioVolume and exit cleanly before will-quit hard-kills it.
    if (!loopbackQuitDrained && systemAudioLoopback.activeCount > 0) {
      event.preventDefault();
      loopbackQuitDrained = true;
      void systemAudioLoopback.stopAllAndWait(600).finally(() => {
        app.quit();
      });
      return;
    }
    systemAudioLoopback.stopAll();
    // Mirror NSIS `autoInstallOnAppQuit` for portable builds: if a verified
    // update is already staged on disk and wasn't already dispatched by
    // "Restart now", swap it cleanly as the app exits.
    if (portableUpdater !== null && portableUpdater.preparedVersion() !== null && !portableApplyDispatched) {
      try {
        portableUpdater.apply();
        portableApplyDispatched = true;
      } catch (err) {
        console.warn('[update] Portable apply-on-quit skipped:', err);
      }
    }
  });

  app.on('will-quit', () => {
    systemAudioLoopback.killAll();
  });
}
