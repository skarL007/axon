import { create } from 'zustand';
import { isElectron } from '../platform/platform';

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

interface ResourceMonitorState {
  enabled: boolean;
  popoverOpen: boolean;
  activeMetric: ResourceMetricKey;
  snapshot: ResourceTelemetrySnapshot | null;
  history: ResourceHistorySeries;
  browserFps: number | null;
  browserHeapUsedBytes: number | null;
  browserHeapLimitBytes: number | null;
  setEnabled: (enabled: boolean) => void;
  setPopoverOpen: (open: boolean) => void;
  togglePopover: () => void;
  setActiveMetric: (metric: ResourceMetricKey) => void;
  pushSnapshot: (snap: ResourceTelemetrySnapshot) => void;
  setBrowserSample: (sample: {
    fps: number | null;
    heapUsedBytes: number | null;
    heapLimitBytes: number | null;
  }) => void;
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

function appendBounded(series: readonly number[], next: number): number[] {
  const clean = Number.isFinite(next) ? Math.max(0, next) : 0;
  if (series.length < HISTORY_LIMIT) {
    return [...series, clean];
  }
  return [...series.slice(series.length - HISTORY_LIMIT + 1), clean];
}

export function readInitialMonitorEnabled(): boolean {
  const defaultVal = isElectron();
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
  browserHeapUsedBytes: null,
  browserHeapLimitBytes: null,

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
    set({
      browserFps: sample.fps,
      browserHeapUsedBytes: sample.heapUsedBytes,
      browserHeapLimitBytes: sample.heapLimitBytes,
    }),

  resetTelemetry: () =>
    set({
      popoverOpen: false,
      snapshot: null,
      history: EMPTY_HISTORY,
      browserFps: null,
      browserHeapUsedBytes: null,
      browserHeapLimitBytes: null,
    }),
}));
