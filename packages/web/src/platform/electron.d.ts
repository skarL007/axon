/** Type augmentation for the Electron IPC bridge exposed by preload.ts */

// Recovery mode types (Task 11)
type RecoveryReasonCode = 'load-failed' | 'render-gone' | 'unresponsive' | 'renderer-stalled';
// 'available-manual': an update exists but this build cannot install it in
// place, so the recovery surface offers a download rather than a Restart button
// that would do nothing. See packages/desktop/src/updateCapability.ts.
type UpdateState =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'available-manual'
  | 'external'
  | 'downloaded'
  | 'error';
interface RecoveryState {
  mode: 'normal' | 'recovery';
  reason: { code: RecoveryReasonCode; detail: string } | null;
  updateState: UpdateState;
  updateVersion: string | null;
  lastUpdateError: { message: string; code: string | null; at: number } | null;
  lastCheckResult: 'up-to-date' | 'failed' | null;
}
type RecoveryAction =
  | 'reload'
  | 'check-update'
  | 'install-update'
  | 'change-instance'
  | 'open-releases'
  | 'quit';

// Local server control (packages/desktop/src/localServer.ts). Optional on the
// API because an older desktop app does not expose it.
type LocalServerErrorCode = 'not_configured' | 'wsl_unavailable' | 'timeout' | 'invalid_limits' | 'command_failed' | 'cancelled';
type LocalServerResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: LocalServerErrorCode; message: string } };
type LocalServerContainerHealth = 'healthy' | 'unhealthy' | 'starting' | 'none' | 'unknown';
interface LocalServerContainer {
  name: string;
  running: boolean;
  health: LocalServerContainerHealth;
  memUsageMb: number | null;
  memLimitMb: number | null;
  cpus: number | null;
}
interface LocalServerStatus {
  configured: boolean;
  wslRunning: boolean;
  containers: LocalServerContainer[];
  host: { memTotalMb: number; memAvailableMb: number; cpuCores: number } | null;
  limits: { memoryGb: number; cpuCores: number } | null;
}
type LocalServerEventLevel = 'info' | 'warn' | 'error';
type LocalServerEventKind = 'restart' | 'ice_ok' | 'ice_fail' | 'hairpin' | 'http' | 'tunnel' | 'other';
interface LocalServerEvent {
  at: string;
  level: LocalServerEventLevel;
  kind: LocalServerEventKind;
  text: string;
}
interface LocalServerContainerTelemetry {
  name: string;
  running: boolean;
  health: LocalServerContainerHealth;
  cpuPercent: number | null;
  memUsageMb: number | null;
  memLimitMb: number | null;
  restartCount: number | null;
  startedAt: string | null;
}
interface LocalServerTelemetrySample {
  at: number;
  containers: { name: string; cpuPercent: number; memUsageMb: number }[];
}
interface LocalServerTelemetry {
  configured: boolean;
  wslRunning: boolean;
  containers: LocalServerContainerTelemetry[];
  events: LocalServerEvent[];
  backup: { count: number; newestAgeHours: number | null } | null;
  history: LocalServerTelemetrySample[];
}
interface LocalServerStartProgress {
  phase: 'compose-up' | 'waiting-health';
  health: LocalServerContainerHealth;
  elapsedMs: number;
}
interface LocalServerBridge {
  getStatus: () => Promise<LocalServerResult<LocalServerStatus>>;
  getTelemetry: () => Promise<LocalServerResult<LocalServerTelemetry>>;
  start: () => Promise<LocalServerResult<LocalServerStatus>>;
  stop: (scope: 'stack' | 'wsl') => Promise<LocalServerResult<LocalServerStatus>>;
  setLimits: (limits: { memoryGb: number; cpuCores: number }) => Promise<LocalServerResult<LocalServerStatus>>;
  onProgress: (callback: (progress: LocalServerStartProgress) => void) => () => void;
}

interface ElectronScreenSource {
  id: string;                      // "screen:0:0" or "window:12345:0"
  name: string;                    // "Entire Screen" or "Firefox"
  thumbnailDataUrl: string;        // PNG data URL at 320×180
  appIconDataUrl: string | null;   // App icon (windows only)
  isScreen: boolean;               // true = display, false = window
}

/**
 * Where the desktop updater currently is.
 *
 * Declared without `export` on purpose: this file is a global ambient
 * declaration that augments `interface Window`. A single `export` would turn it
 * into a module and drop that augmentation across the whole package.
 *
 * Mirrors `UpdateStatus` in `packages/desktop/src/updateStatus.ts`. The two are
 * separate declarations on purpose: this is a wire contract across a process
 * boundary between two packages that ship and version independently, and the
 * web client must not take a build dependency on the Electron package. The
 * runtime guard in `updateStore.ts` is what keeps them honest.
 */
type DesktopUpdateStatus =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'available'; version: string }
  | { phase: 'downloading'; version: string; percent: number; bytesPerSecond: number }
  | { phase: 'ready'; version: string }
  | { phase: 'failed'; version: string | null; message: string }
  | { phase: 'up-to-date'; checkedAt: number };

/**
 * `auto` means this build can install its own updates. `manual` means it cannot
 * and the user has to download a new build, which is the case for ad-hoc signed
 * macOS builds. The renderer never reasons about code signing; it reads this.
 */
type DesktopUpdateCapability = 'auto' | 'manual' | 'external';

interface DesktopUpdateSnapshot {
  capability: DesktopUpdateCapability;
  dismissedVersion: string | null;
  status: DesktopUpdateStatus;
}

/** Mirrors `SystemAudioStartResult` in `packages/desktop/src/systemAudioLoopback.ts`. */
type NativeSystemAudioStartResult =
  | { ok: true; id: number; sampleRate: number; channels: number; mixChannels: number | null; isolationMode?: 'exclude-pid' | 'include-pid' | 'global' }
  | { ok: false; reason: 'unsupported' | 'missing' | 'busy' | 'failed'; detail: string | null };

interface BackspaceElectronAPI {
  // Platform info
  platform: NodeJS.Platform;
  // Window controls
  minimize: () => void;
  maximize: () => void;
  close: () => void;
  /** Resize/center main Electron window between compact auth window ('auth') and main workspace ('app'). */
  setWindowMode?: (mode: 'auth' | 'app') => void;
  /**
   * Restore, show and focus the main window. Optional because an older desktop
   * app does not expose it; callers fall back to `window.focus()`.
   */
  showWindow?: () => void;
  /**
   * True when main.ts lets `window.open('about:blank', 'backspace-call-mini')`
   * through as an always-on-top window. Absent on older desktop builds, where
   * the call mini window is unavailable (Electron's Document PiP never shows).
   */
  supportsCallMiniWindow?: boolean;

  // Notifications & badge
  showNotification: (title: string, body: string, options?: import('./notifications').NotificationOptions) => void;
  onNotificationClick?: (callback: (options: import('./notifications').NotificationOptions) => void) => () => void;
  setBadgeCount: (count: number) => void;

  // Auto-update, legacy per-event channels.
  //
  // Kept because the desktop app and the instance it connects to version
  // independently. Unused by this client; the snapshot API below replaces them.
  onUpdateAvailable: (callback: (info: { version: string }) => void) => void;
  onUpdateDownloaded: (callback: (info: { version: string }) => void) => void;
  onUpdateError: (callback: (error: { message: string; releaseUrl: string }) => void) => void;
  installUpdate: () => void;
  checkForUpdates: () => void;
  getVersion: () => Promise<string>;

  // Auto-update, current surface.
  //
  // Optional because an older desktop app does not expose them. A client served
  // by a newer instance can find itself running inside an older app, so every
  // call site must feature-detect. See updateStore.ts.
  getUpdateStatus?: () => Promise<unknown>;
  isSandboxed?: () => Promise<boolean>;
  onUpdateStatusChanged?: (callback: (snapshot: unknown) => void) => (() => void);
  dismissUpdate?: (version: string) => void;
  openReleasePage?: () => void;

  // Window focus (Task 2.2)
  onWindowFocusChange: (callback: (focused: boolean) => void) => void;

  // Deep linking (Task 2.3)
  onDeepLink: (callback: (url: string) => void) => void;

  // Instance-origin-aware URL routing
  setConnectedOrigins: (origins: string[]) => void;
  onOpenInternalRoute: (callback: (path: string) => void) => (() => void);

  // Screen share picker coordination
  onScreenShareSources: (callback: (sources: ElectronScreenSource[]) => void) => void;
  selectScreenSource: (sourceId: string | null, shareAudio?: boolean) => void;
  /**
   * Optional: desktop builds before the setup-screen flow lack these two. The
   * web client feature-detects them and falls back to the prompted flow
   * (getDisplayMedia → onScreenShareSources → selectScreenSource).
   */
  getScreenSources?: () => Promise<ElectronScreenSource[]>;
  preselectScreenSource?: (sourceId: string, shareAudio?: boolean) => Promise<void>;
  /**
   * 'system' when the OS picks the source (Wayland screencast portal): the
   * renderer shows a "choose" card that triggers the portal on click instead
   * of listing sources, which would prompt on every open. 'app' elsewhere.
   */
  getScreenSharePickerMode?: () => Promise<'app' | 'system'>;
  /** System-picker captures carry no preselection; this tells main whether to add loopback audio. */
  setScreenShareAudioPreference?: (shareAudio: boolean) => void;
  /**
   * Windows desktop 1.7.1+: system audio captured by the app's own WASAPI
   * loopback, which works on surround outputs Chromium's loopback refuses.
   * Absent on older builds and other platforms. See utils/nativeSystemAudio.ts.
   */
  supportsNativeSystemAudio?: boolean;
  startNativeSystemAudio?: (options?: { sourceId?: string | null }) => Promise<NativeSystemAudioStartResult>;
  stopNativeSystemAudio?: (id: number) => void;
  /** Adjusts the sharer's local Windows session volume multiplier (0..1) while keeping captured PCM compensated. */
  setNativeSystemAudioLocalGain?: (id: number, gain: number) => void;
  /** Interleaved stereo float32 PCM at the start result's sample rate, frame-aligned. */
  onNativeSystemAudioData?: (callback: (id: number, pcm: Uint8Array) => void) => () => void;
  /** The capture stopped without being asked to (the helper exited). */
  onNativeSystemAudioEnded?: (callback: (id: number, info: { code: number | null; detail: string | null }) => void) => () => void;

  // Instance URL management
  getInstanceUrl: () => Promise<string | null>;
  setInstanceUrl: (url: string) => Promise<void>;
  clearInstanceUrl: () => Promise<void>;

  // Language: bidirectional sync between renderer and desktop launcher.
  // Optional because an older desktop app does not expose them.
  getLanguage?: () => Promise<string | null>;
  setLanguage?: (language: string) => void;

  // Auto-launch settings
  getAutoLaunchSettings: () => Promise<{ openAtLogin: boolean; startMinimized: boolean }>;
  setAutoLaunchSettings: (settings: { openAtLogin?: boolean; startMinimized?: boolean }) =>
    Promise<{ openAtLogin: boolean; startMinimized: boolean }>;

  // Activity detection (game/app process scanning)
  onActivityDetected: (callback: (activity: unknown) => void) => (() => void);
  getCurrentActivity: () => Promise<unknown>;

  // Keybind support
  getKeybindPortalStatus?: () => Promise<KeybindPortalStatus | null>;
  onKeybindPortalStatus?: (callback: (status: KeybindPortalStatus) => void) => () => void;
  retryKeybindPortal?: () => void;
  // Older installed shells use send-based IPC and return void.
  syncKeybinds: (keybinds: Array<{ actionId: string; keys: number[]; mouseButton?: number }>) => Promise<boolean> | void;
  onKeybindAction: (callback: (action: { actionId: string; pressed: boolean }) => void) => (() => void);
  onAccessibilityStatus: (callback: (status: { trusted: boolean }) => void) => (() => void);
  onKeybindHookError: (callback: (error: { message: string }) => void) => (() => void);
  checkAccessibility: () => Promise<boolean>;

  // Recovery mode bridge (Task 11)
  rendererReady: (options?: { waitForHydration?: boolean }) => void;
  getRecoveryState: () => Promise<RecoveryState>;
  onRecoveryStateChanged: (cb: (state: RecoveryState) => void) => () => void;
  recoveryAction: (action: RecoveryAction) => void;

  // Local server control; see LocalServerBridge. Absent in older desktop apps.
  localServer?: LocalServerBridge;

  // Standalone Axon Servidor ("Painel do Dono") launcher bridge.
  ownerPanel?: OwnerPanelBridge;

  // Discreet CPU / RAM / GPU system + Axon process telemetry.
  resourceMonitor?: ResourceMonitorBridge;
}

interface OwnerPanelStatus {
  available: boolean;
  running: boolean;
  port: number;
  hasLauncher: boolean;
}

interface OwnerPanelOpenResult {
  ok: boolean;
  mode: 'launcher' | 'browser' | 'failed';
  url?: string;
}

interface OwnerPanelBridge {
  detect: () => Promise<OwnerPanelStatus>;
  open: () => Promise<OwnerPanelOpenResult>;
}

interface ResourceProcessBreakdown {
  key: 'ui' | 'gpu' | 'main' | 'utility' | 'other';
  count: number;
  cpuPercent: number;
  ramBytes: number;
}

interface ResourceTelemetrySnapshot {
  ts: number;
  platform: string;
  cpu: {
    systemPercent: number;
    axonPercent: number;
    cores: number;
  };
  ram: {
    totalBytes: number;
    usedBytes: number;
    systemPercent: number;
    axonBytes: number;
    axonPercent: number;
  };
  gpu: {
    available: boolean;
    source: 'windows-pdh' | 'electron-gpu-proc' | 'unavailable';
    adapterName: string | null;
    systemPercent: number | null;
    axonPercent: number | null;
    vramUsedBytes: number | null;
    vramTotalBytes: number | null;
    axonVramBytes: number | null;
  };
  processes: ResourceProcessBreakdown[];
}

interface ResourceMonitorBridge {
  getSnapshot: () => Promise<ResourceTelemetrySnapshot | null>;
  subscribe: (mode: 'off' | 'compact' | 'expanded') => void;
  onUpdate: (callback: (snapshot: ResourceTelemetrySnapshot) => void) => () => void;
}

interface Window {
  backspace?: BackspaceElectronAPI;
}

interface KeybindPortalStatus {
  state: 'idle' | 'pending' | 'ready' | 'unavailable';
  shortcuts: Record<string, string>;
}
