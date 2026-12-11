import { create } from 'zustand';

const ENABLED_STORAGE_KEY = 'axon-resource-monitor-enabled-v1';
const HISTORY_LIMIT = 24;

export type ResourceMetricKey = 'cpu' | 'ram' | 'gpu';

export interface ResourceHistorySeries {
  cpuTotal: number[];
  cpuAxon: number[];
  ramTotal: number[];
  ramAxon: number[];
  gpuTotal: number[];
  gpuAxon: number[];
}

export interface BrowserHistorySeries {
  cpuThread: number[];
  ramPercent: number[];
  fps: number[];
}

export interface BrowserTelemetrySample {
  fps: number | null;
  frameTimeMs?: number | null;
  threadLoadPercent?: number | null;
  cores?: number | null;
  deviceMemoryGb?: number | null;
  heapUsedBytes: number | null;
  heapLimitBytes: number | null;
  gpuRenderer?: string | null;
  hardwareAccelerated?: boolean | null;
}

interface ResourceMonitorState {
  enabled: boolean;
  popoverOpen: boolean;
  activeMetric: ResourceMetricKey;
  snapshot: ResourceTelemetrySnapshot | null;
  history: ResourceHistorySeries;
  browserFps: number | null;
  browserFrameTimeMs: number | null;
  browserThreadLoadPercent: number | null;
  browserCores: number | null;
  browserDeviceMemoryGb: number | null;
  browserHeapUsedBytes: number | null;
  browserHeapLimitBytes: number | null;
  browserGpuRenderer: string | null;
  browserHardwareAccelerated: boolean | null;
  browserHistory: BrowserHistorySeries;
  setEnabled: (enabled: boolean) => void;
  setPopoverOpen: (open: boolean) => void;
  togglePopover: () => void;
  setActiveMetric: (metric: ResourceMetricKey) => void;
  pushSnapshot: (snap: ResourceTelemetrySnapshot) => void;
  setBrowserSample: (sample: BrowserTelemetrySample) => void;
  resetTelemetry: () => void;
}

const EMPTY_HISTORY: ResourceHistorySeries = {
  cpuTotal: [],
  cpuAxon: [],
  ramTotal: [],
  ramAxon: [],
  gpuTotal: [],
  gpuAxon: [],
};

const EMPTY_BROWSER_HISTORY: BrowserHistorySeries = {
  cpuThread: [],
  ramPercent: [],
  fps: [],
};

function appendBounded(series: readonly number[], next: number): number[] {
  const clean = Number.isFinite(next) ? Math.max(0, next) : 0;
  if (series.length < HISTORY_LIMIT) {
    return [...series, clean];
  }
  return [...series.slice(series.length - HISTORY_LIMIT + 1), clean];
}

export function readInitialMonitorEnabled(): boolean {
  // Enabled by default on both Desktop (full OS + Axon metrics) and Browser
  // (sandboxed tab CPU thread load, JS heap, GPU/FPS telemetry); can still be toggled off.
  const defaultVal = true;
  if (typeof localStorage === 'undefined') return defaultVal;
  try {
    const raw = localStorage.getItem(ENABLED_STORAGE_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Storage unavailable
  }
  return defaultVal;
}

function persistMonitorEnabled(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Non-critical persistence error
  }
}

export const useResourceMonitorStore = create<ResourceMonitorState>((set) => ({
  enabled: readInitialMonitorEnabled(),
  popoverOpen: false,
  activeMetric: 'cpu',
  snapshot: null,
  history: EMPTY_HISTORY,
  browserFps: null,
  browserFrameTimeMs: null,
  browserThreadLoadPercent: null,
  browserCores: null,
  browserDeviceMemoryGb: null,
  browserHeapUsedBytes: null,
  browserHeapLimitBytes: null,
  browserGpuRenderer: null,
  browserHardwareAccelerated: null,
  browserHistory: EMPTY_BROWSER_HISTORY,

  setEnabled: (enabled) => {
    persistMonitorEnabled(enabled);
    set((state) => ({
      enabled,
      popoverOpen: enabled ? state.popoverOpen : false,
    }));
  },

  setPopoverOpen: (popoverOpen) => set({ popoverOpen }),
  togglePopover: () => set((state) => ({ popoverOpen: !state.popoverOpen })),
  setActiveMetric: (activeMetric) => set({ activeMetric }),

  pushSnapshot: (snap) =>
    set((state) => ({
      snapshot: snap,
      history: {
        cpuTotal: appendBounded(state.history.cpuTotal, snap.cpu.systemPercent),
        cpuAxon: appendBounded(state.history.cpuAxon, snap.cpu.axonPercent),
        ramTotal: appendBounded(state.history.ramTotal, snap.ram.systemPercent),
        ramAxon: appendBounded(state.history.ramAxon, snap.ram.axonPercent),
        gpuTotal:
          snap.gpu.systemPercent !== null
            ? appendBounded(state.history.gpuTotal, snap.gpu.systemPercent)
            : state.history.gpuTotal,
        gpuAxon:
          snap.gpu.axonPercent !== null
            ? appendBounded(state.history.gpuAxon, snap.gpu.axonPercent)
            : state.history.gpuAxon,
      },
    })),

  setBrowserSample: (sample) =>
    set((state) => {
      const nextThread =
        sample.threadLoadPercent !== undefined ? sample.threadLoadPercent : state.browserThreadLoadPercent;
      const nextFps = sample.fps !== undefined ? sample.fps : state.browserFps;
      const ramPct =
        sample.heapUsedBytes !== null && sample.heapLimitBytes !== null && sample.heapLimitBytes > 0
          ? Math.min(100, Math.round((sample.heapUsedBytes / sample.heapLimitBytes) * 1000) / 10)
          : null;
      return {
        browserFps: nextFps,
        browserFrameTimeMs:
          sample.frameTimeMs !== undefined ? sample.frameTimeMs : state.browserFrameTimeMs,
        browserThreadLoadPercent: nextThread,
        browserCores: sample.cores !== undefined ? sample.cores : state.browserCores,
        browserDeviceMemoryGb:
          sample.deviceMemoryGb !== undefined ? sample.deviceMemoryGb : state.browserDeviceMemoryGb,
        browserHeapUsedBytes: sample.heapUsedBytes,
        browserHeapLimitBytes: sample.heapLimitBytes,
        browserGpuRenderer:
          sample.gpuRenderer !== undefined ? sample.gpuRenderer : state.browserGpuRenderer,
        browserHardwareAccelerated:
          sample.hardwareAccelerated !== undefined
            ? sample.hardwareAccelerated
            : state.browserHardwareAccelerated,
        browserHistory: {
          cpuThread:
            nextThread !== null
              ? appendBounded(state.browserHistory.cpuThread, nextThread)
              : state.browserHistory.cpuThread,
          ramPercent:
            ramPct !== null
              ? appendBounded(state.browserHistory.ramPercent, ramPct)
              : state.browserHistory.ramPercent,
          fps:
            nextFps !== null
              ? appendBounded(state.browserHistory.fps, nextFps)
              : state.browserHistory.fps,
        },
      };
    }),

  resetTelemetry: () =>
    set({
      popoverOpen: false,
      snapshot: null,
      history: EMPTY_HISTORY,
      browserFps: null,
      browserFrameTimeMs: null,
      browserThreadLoadPercent: null,
      browserCores: null,
      browserDeviceMemoryGb: null,
      browserHeapUsedBytes: null,
      browserHeapLimitBytes: null,
      browserGpuRenderer: null,
      browserHardwareAccelerated: null,
      browserHistory: EMPTY_BROWSER_HISTORY,
    }),
}));
