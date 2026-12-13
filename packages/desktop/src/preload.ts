import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('backspace', {
  // Platform info
  platform: process.platform,
  // Window controls
  minimize: () => {
    ipcRenderer.send('minimize-window');
  },
  maximize: () => {
    ipcRenderer.send('maximize-window');
  },
  close: () => {
    ipcRenderer.send('close-window');
  },
  setWindowMode: (mode: 'auth' | 'app') => {
    ipcRenderer.send('set-window-mode', mode);
  },
  // This build lets window.open('about:blank', 'backspace-call-mini') through
  // as an always-on-top call mini window (see main.ts callMiniWindowOptions).
  supportsCallMiniWindow: true,
  // Restore, show and focus the main window (call mini window "back to app").
  showWindow: () => {
    ipcRenderer.send('show-window');
  },

  // Notifications & badge
  showNotification: (title: string, body: string, options?: { channelId?: string; spaceId?: string; userId?: string }) => {
    ipcRenderer.send('show-notification', { title, body, options });
  },
  onNotificationClick: (callback: (options: { channelId?: string; spaceId?: string; userId?: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, options: { channelId?: string; spaceId?: string; userId?: string }) => callback(options);
    ipcRenderer.on('notification-click', handler);
    return () => { ipcRenderer.removeListener('notification-click', handler); };
  },
  setBadgeCount: (count: number) => {
    ipcRenderer.send('set-badge-count', count);
  },

  // Auto-update, legacy per-event channels.
  //
  // Superseded by getUpdateStatus/onUpdateStatusChanged below and unused by the
  // current web client, but deliberately kept. The desktop app and the instance
  // it connects to version independently: a newer app can be pointed at an older
  // instance that still serves a client calling these. Removing them would make
  // that client throw inside a useEffect and take the whole renderer down.
  onUpdateAvailable: (callback: (info: { version: string }) => void) => {
    ipcRenderer.on('update-available', (_event, info) => callback(info));
  },
  onUpdateDownloaded: (callback: (info: { version: string }) => void) => {
    ipcRenderer.on('update-downloaded', (_event, info) => callback(info));
  },
  onUpdateError: (callback: (error: { message: string; releaseUrl: string }) => void) => {
    ipcRenderer.on('update-error', (_event, error) => callback(error));
  },
  installUpdate: () => {
    ipcRenderer.send('install-update');
  },
  checkForUpdates: () => {
    ipcRenderer.send('check-for-updates');
  },
  getVersion: () => ipcRenderer.invoke('get-app-version'),

  // Auto-update, current surface. One snapshot carrying the capability of this
  // build, the version the user has already waved away, and the current status.
  getUpdateStatus: (): Promise<unknown> => ipcRenderer.invoke('get-update-status'),
  isSandboxed: (): Promise<boolean> => ipcRenderer.invoke('is-sandboxed'),

  onUpdateStatusChanged: (callback: (snapshot: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => callback(snapshot);
    ipcRenderer.on('update-status-changed', handler);
    return () => { ipcRenderer.removeListener('update-status-changed', handler); };
  },

  dismissUpdate: (version: string): void => {
    ipcRenderer.send('dismiss-update', { version });
  },

  openReleasePage: (): void => {
    ipcRenderer.send('open-release-page');
  },

  // Window focus
  onWindowFocusChange: (callback: (focused: boolean) => void) => {
    ipcRenderer.on('window-focus-changed', (_event, focused) => callback(focused));
  },

  // Deep linking
  onDeepLink: (callback: (url: string) => void) => {
    ipcRenderer.on('deep-link', (_event, url) => callback(url));
  },

  // Instance-origin-aware URL routing
  setConnectedOrigins: (origins: string[]) => {
    ipcRenderer.send('set-connected-origins', origins);
  },
  onOpenInternalRoute: (callback: (path: string) => void) => {
    const handler = (_evt: Electron.IpcRendererEvent, path: string) => callback(path);
    ipcRenderer.on('open-internal-route', handler);
    return () => { ipcRenderer.removeListener('open-internal-route', handler); };
  },

  // Screen share picker coordination
  onScreenShareSources: (callback: (sources: unknown[]) => void) => {
    ipcRenderer.on('screen-share-sources', (_event, sources) => callback(sources));
  },
  selectScreenSource: (sourceId: string | null, shareAudio?: boolean) => {
    ipcRenderer.send('screen-share-selected', sourceId, shareAudio ?? true);
  },
  getScreenSources: () => ipcRenderer.invoke('get-screen-sources'),
  // invoke, not send: the renderer must know the preselection has landed in the
  // main process before it calls getDisplayMedia(), or the two race.
  preselectScreenSource: (sourceId: string, shareAudio?: boolean) =>
    ipcRenderer.invoke('screen-share-preselect', sourceId, shareAudio ?? true),
  getScreenSharePickerMode: () => ipcRenderer.invoke('get-screen-share-picker-mode'),
  setScreenShareAudioPreference: (shareAudio: boolean) => {
    ipcRenderer.send('screen-share-audio-preference', shareAudio);
  },

  // Native system audio (Windows): our own WASAPI loopback, for outputs that
  // Chromium's loopback refuses (a surround default output). The main process
  // streams interleaved stereo float32 at 48 kHz; the web client turns it into
  // a MediaStreamTrack. Start answers once the device is open.
  supportsNativeSystemAudio: process.platform === 'win32',
  startNativeSystemAudio: (options?: { sourceId?: string | null }): Promise<unknown> =>
    ipcRenderer.invoke('system-audio-loopback-start', options),
  stopNativeSystemAudio: (id: number): void => {
    ipcRenderer.send('system-audio-loopback-stop', id);
  },
  setNativeSystemAudioLocalGain: (id: number, gain: number): void => {
    ipcRenderer.send('system-audio-loopback-set-gain', id, gain);
  },
  onNativeSystemAudioData: (callback: (id: number, pcm: Uint8Array) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: number, pcm: Uint8Array) => callback(id, pcm);
    ipcRenderer.on('system-audio-loopback-data', handler);
    return () => { ipcRenderer.removeListener('system-audio-loopback-data', handler); };
  },
  onNativeSystemAudioEnded: (callback: (id: number, info: { code: number | null; detail: string | null }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: number, info: { code: number | null; detail: string | null }) => callback(id, info);
    ipcRenderer.on('system-audio-loopback-ended', handler);
    return () => { ipcRenderer.removeListener('system-audio-loopback-ended', handler); };
  },

  // Instance URL management
  getInstanceUrl: () => ipcRenderer.invoke('get-instance-url'),
  setInstanceUrl: (url: string) => ipcRenderer.invoke('set-instance-url', url),
  clearInstanceUrl: () => ipcRenderer.invoke('clear-instance-url'),

  // Language: bidirectional sync between renderer and desktop launcher.
  getLanguage: (): Promise<string | null> => ipcRenderer.invoke('get-language'),
  setLanguage: (language: string) => ipcRenderer.send('set-language', language),

  // Auto-launch settings
  getAutoLaunchSettings: () => ipcRenderer.invoke('get-auto-launch-settings'),
  setAutoLaunchSettings: (settings: { openAtLogin?: boolean; startMinimized?: boolean }) =>
    ipcRenderer.invoke('set-auto-launch-settings', settings),

  // Activity detection (game/app process scanning)
  onActivityDetected: (callback: (activity: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, activity: unknown) => callback(activity);
    ipcRenderer.on('activity-detected', handler);
    return () => { ipcRenderer.removeListener('activity-detected', handler); };
  },
  getCurrentActivity: () => ipcRenderer.invoke('get-current-activity'),

  // Keybind support
  getKeybindPortalStatus: () => ipcRenderer.invoke('keybind-portal-status'),
  retryKeybindPortal: () => ipcRenderer.send('keybind-portal-retry'),
  onKeybindPortalStatus: (callback: (status: import('./portalShortcut').PortalKeybindStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: import('./portalShortcut').PortalKeybindStatus) => callback(status);
    ipcRenderer.on('keybind-portal-status', handler);
    return () => { ipcRenderer.removeListener('keybind-portal-status', handler); };
  },
  syncKeybinds: (keybinds: Array<{ actionId: string; keys: number[]; mouseButton?: number }>) => {
    return ipcRenderer.invoke('keybinds-sync', keybinds);
  },
  onKeybindAction: (callback: (action: { actionId: string; pressed: boolean }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: { actionId: string; pressed: boolean }) => callback(action);
    ipcRenderer.on('keybind-action', handler);
    return () => { ipcRenderer.removeListener('keybind-action', handler); };
  },
  onAccessibilityStatus: (callback: (status: { trusted: boolean }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: { trusted: boolean }) => callback(status);
    ipcRenderer.on('accessibility-status', handler);
    return () => { ipcRenderer.removeListener('accessibility-status', handler); };
  },
  onKeybindHookError: (callback: (error: { message: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, error: { message: string }) => callback(error);
    ipcRenderer.on('keybind-hook-error', handler);
    return () => { ipcRenderer.removeListener('keybind-hook-error', handler); };
  },
  checkAccessibility: () => ipcRenderer.invoke('check-accessibility'),

  // Recovery mode bridge (Task 11)
  rendererReady: (options?: { waitForHydration?: boolean }): void => {
    ipcRenderer.send('renderer-ready', options?.waitForHydration === true ? { waitForHydration: true } : undefined);
  },

  getRecoveryState: (): Promise<unknown> => {
    return ipcRenderer.invoke('get-recovery-state');
  },

  onRecoveryStateChanged: (cb: (state: unknown) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('recovery-state-changed', handler);
    return () => { ipcRenderer.removeListener('recovery-state-changed', handler); };
  },

  recoveryAction: (action: string): void => {
    ipcRenderer.send('recovery-action', action);
  },

  // Local server control (Docker in WSL2 on this PC). Every call resolves with
  // a { ok, value | error } result; see localServer.ts.
  localServer: {
    getStatus: (): Promise<unknown> => ipcRenderer.invoke('local-server:status'),
    getTelemetry: (): Promise<unknown> => ipcRenderer.invoke('local-server:telemetry'),
    start: (): Promise<unknown> => ipcRenderer.invoke('local-server:start'),
    stop: (scope: 'stack' | 'wsl'): Promise<unknown> => ipcRenderer.invoke('local-server:stop', scope),
    setLimits: (limits: { memoryGb: number; cpuCores: number }): Promise<unknown> =>
      ipcRenderer.invoke('local-server:set-limits', limits),
    onProgress: (callback: (progress: unknown) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: unknown) => callback(progress);
      ipcRenderer.on('local-server:progress', handler);
      return () => { ipcRenderer.removeListener('local-server:progress', handler); };
    },
  },

  // Standalone Axon Servidor ("Painel do Dono") bridge; never exposes PAINEI/tokens.
  ownerPanel: {
    detect: (): Promise<unknown> => ipcRenderer.invoke('owner-panel:detect'),
    open: (): Promise<unknown> => ipcRenderer.invoke('owner-panel:open'),
  },

  // Host + Axon system resource telemetry (CPU, RAM, GPU)
  resourceMonitor: {
    getSnapshot: (): Promise<unknown> => ipcRenderer.invoke('resource-monitor:get'),
    subscribe: (mode: 'off' | 'compact' | 'expanded'): void => {
      ipcRenderer.send('resource-monitor:subscribe', mode);
    },
    onUpdate: (callback: (snapshot: unknown) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => callback(snapshot);
      ipcRenderer.on('resource-monitor:update', handler);
      return () => { ipcRenderer.removeListener('resource-monitor:update', handler); };
    },
  },
});
