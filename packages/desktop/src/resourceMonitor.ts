import { execFile, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { resolveWindowsSystemBinary } from './ipcSender';

/**
 * Resolves `typeperf.exe` under `%SystemRoot%\System32\` only when
 * `SystemRoot` is an absolute drive-qualified Windows path (`/^[A-Za-z]:[\\/]/`).
 * Returns `null` when missing or relative so we fail closed against CWD/UNC
 * binary planting.
 */
export function resolveTypeperfPath(
  systemRoot: string | undefined = process.env.SystemRoot ?? process.env.WINDIR,
): string | null {
  return resolveWindowsSystemBinary('typeperf.exe', systemRoot);
}

export type ResourceGpuSource = 'windows-pdh' | 'electron-gpu-proc' | 'unavailable';
export type ResourceMonitorMode = 'off' | 'compact' | 'expanded';

export interface ResourceProcessBreakdown {
  key: 'ui' | 'gpu' | 'main' | 'utility' | 'other';
  count: number;
  cpuPercent: number;
  ramBytes: number;
}

export interface ResourceTelemetrySnapshot {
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
    source: ResourceGpuSource;
    adapterName: string | null;
    systemPercent: number | null;
    axonPercent: number | null;
    vramUsedBytes: number | null;
    vramTotalBytes: number | null;
    axonVramBytes: number | null;
  };
  processes: ResourceProcessBreakdown[];
}

export interface WindowsGpuSample {
  systemPercent: number;
  axonPercent: number;
  vramUsedBytes: number | null;
  axonVramBytes: number | null;
}

export interface ElectronProcessMetricLike {
  pid: number;
  type: string;
  cpu?: { percentCPUUsage?: number };
  memory?: { workingSetSize?: number };
}

export interface ResourceMonitorDeps {
  platform?: NodeJS.Platform;
  getAppMetrics: () => ElectronProcessMetricLike[];
  getGPUInfo?: (infoType: 'basic' | 'complete') => Promise<unknown>;
  getCpus?: () => os.CpuInfo[];
  getTotalMem?: () => number;
  getFreeMem?: () => number;
  sampleWindowsGpu?: (axonPids: ReadonlySet<number>) => Promise<WindowsGpuSample | null>;
  now?: () => number;
  onUpdate?: (snapshot: ResourceTelemetrySnapshot) => void;
}

const COMPACT_POLL_MS = 2000;
const EXPANDED_POLL_MS = 1500;
const COMPACT_GPU_MIN_INTERVAL_MS = 6000;
const EXPANDED_GPU_MIN_INTERVAL_MS = 3000;
const TYPEPERF_TIMEOUT_MS = 4500;

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function splitCsvRow(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (ch === '"') {
      if (inQuotes && line.charAt(i + 1) === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

function extractPidAndLuid(instanceSpec: string): { pid: number | null; luid: string } {
  const pidMatch = /pid_(\d+)/i.exec(instanceSpec);
  const luidMatch = /(luid_0x[0-9a-f]+_0x[0-9a-f]+_phys_\d+|luid_0x[0-9a-f]+_0x[0-9a-f]+)/i.exec(instanceSpec);
  return {
    pid: pidMatch?.[1] ? Number(pidMatch[1]) : null,
    luid: luidMatch?.[1] ? luidMatch[1].toLowerCase() : 'default',
  };
}

/**
 * Parse `typeperf.exe` 1-shot CSV output for Windows WDDM GPU engine 3D utilization
 * and dedicated process/adapter VRAM usage, separating Axon PIDs from machine totals.
 */
export function parseWindowsTypeperfCsv(csv: string, axonPids: ReadonlySet<number>): WindowsGpuSample | null {
  const dataLines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('"'));

  const headerLine = dataLines[0];
  const valueLine = dataLines[dataLines.length - 1];
  if (dataLines.length < 2 || !headerLine || !valueLine) return null;

  const headers = splitCsvRow(headerLine);
  const values = splitCsvRow(valueLine);
  if (headers.length < 2 || values.length !== headers.length) return null;

  const sysByLuid = new Map<string, number>();
  const axonByLuid = new Map<string, number>();
  let totalAdapterVram = 0;
  let hasAdapterVram = false;
  let axonProcVram = 0;
  let hasEngineSample = false;

  for (let i = 1; i < headers.length; i += 1) {
    const header = headers[i];
    const rawVal = values[i];
    if (!header || rawVal === undefined) continue;
    const num = Number(rawVal);
    if (!Number.isFinite(num) || num < 0) continue;

    const engMatch = /\\GPU Engine\(([^)]+)\)\\Utilization Percentage/i.exec(header);
    if (engMatch?.[1]) {
      hasEngineSample = true;
      const { pid, luid } = extractPidAndLuid(engMatch[1]);
      sysByLuid.set(luid, (sysByLuid.get(luid) ?? 0) + num);
      if (pid !== null && axonPids.has(pid)) {
        axonByLuid.set(luid, (axonByLuid.get(luid) ?? 0) + num);
      }
      continue;
    }

    const procMemMatch = /\\GPU Process Memory\(([^)]+)\)\\Dedicated Usage/i.exec(header);
    if (procMemMatch?.[1]) {
      const { pid } = extractPidAndLuid(procMemMatch[1]);
      if (pid !== null && axonPids.has(pid)) {
        axonProcVram += num;
      }
      continue;
    }

    if (/\\GPU Adapter Memory\(([^)]+)\)\\Dedicated Usage/i.test(header)) {
      hasAdapterVram = true;
      totalAdapterVram += num;
    }
  }

  if (!hasEngineSample && !hasAdapterVram) return null;

  let primaryLuid = 'default';
  let bestSys = -1;
  for (const [luid, total] of sysByLuid) {
    const axonVal = axonByLuid.get(luid) ?? 0;
    if (axonVal > 0 && bestSys <= 0) {
      primaryLuid = luid;
      bestSys = total;
    } else if (axonVal > 0 && (axonByLuid.get(primaryLuid) ?? 0) === 0) {
      primaryLuid = luid;
      bestSys = total;
    } else if ((axonByLuid.get(primaryLuid) ?? 0) > 0 === (axonVal > 0) && total > bestSys) {
      primaryLuid = luid;
      bestSys = total;
    }
  }

  const systemPercent = round1(clamp(bestSys < 0 ? 0 : bestSys, 0, 100));
  const rawAxon = axonByLuid.get(primaryLuid) ?? 0;
  const axonPercent = round1(clamp(rawAxon, 0, systemPercent));
  const vramUsedBytes = hasAdapterVram
    ? Math.max(Math.round(totalAdapterVram), Math.round(axonProcVram))
    : null;

  return {
    systemPercent,
    axonPercent,
    vramUsedBytes,
    axonVramBytes: axonProcVram > 0 || hasEngineSample ? Math.round(axonProcVram) : null,
  };
}

function classifyProcessType(type: string): ResourceProcessBreakdown['key'] {
  switch (type) {
    case 'Tab':
      return 'ui';
    case 'GPU':
      return 'gpu';
    case 'Browser':
      return 'main';
    case 'Utility':
      return 'utility';
    default:
      return 'other';
  }
}

function extractGpuAdapterName(info: unknown): string | null {
  if (!info || typeof info !== 'object') return null;
  const devices = (info as { gpuDevice?: Array<{ active?: boolean; description?: unknown; deviceString?: unknown }> }).gpuDevice;
  if (!Array.isArray(devices) || devices.length === 0) return null;
  const preferred = devices.find((d) => d && d.active) ?? devices[0];
  const candidate = typeof preferred?.description === 'string' && preferred.description.trim()
    ? preferred.description.trim()
    : typeof preferred?.deviceString === 'string' && preferred.deviceString.trim()
      ? preferred.deviceString.trim()
      : null;
  return candidate;
}

const PROCESS_BUCKET_ORDER: readonly ResourceProcessBreakdown['key'][] = [
  'ui',
  'gpu',
  'main',
  'utility',
  'other',
];

/**
 * Creates a lifecycle-aware host + Axon resource telemetry monitor.
 * Polling runs only while the renderer is subscribed and the window is visible,
 * throttling Windows WDDM GPU PDH checks behind a single-flight lock.
 */
export function createResourceMonitor(deps: ResourceMonitorDeps) {
  const platform = deps.platform ?? process.platform;
  const getCpus = deps.getCpus ?? os.cpus;
  const getTotalMem = deps.getTotalMem ?? os.totalmem;
  const getFreeMem = deps.getFreeMem ?? os.freemem;
  const now = deps.now ?? Date.now;

  let prevCpuTotals: { idle: number; total: number } | null = null;
  let lastSystemCpuPercent = 0;
  let cachedAdapterName: string | null | undefined;
  let lastGpuSample: WindowsGpuSample | null = null;
  let lastGpuSampledAt = 0;
  let gpuInFlight: Promise<void> | null = null;
  let activeChild: ChildProcess | null = null;

  let mode: ResourceMonitorMode = 'off';
  let windowVisible = true;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const defaultSampleWindowsGpu = (axonPids: ReadonlySet<number>): Promise<WindowsGpuSample | null> => {
    const exePath = resolveTypeperfPath();
    if (!exePath) {
      return Promise.resolve(null);
    }
    const args = [
      '\\GPU Engine(*engtype_3D)\\Utilization Percentage',
      '\\GPU Process Memory(*)\\Dedicated Usage',
      '\\GPU Adapter Memory(*)\\Dedicated Usage',
      '-sc',
      '1',
    ];
    return new Promise((resolve) => {
      try {
        const child = execFile(
          exePath,
          args,
          { timeout: TYPEPERF_TIMEOUT_MS, windowsHide: true, maxBuffer: 512 * 1024 },
          (err, stdout) => {
            if (activeChild === child) activeChild = null;
            if (err && !stdout) {
              resolve(null);
              return;
            }
            resolve(parseWindowsTypeperfCsv(stdout, axonPids));
          },
        );
        activeChild = child;
      } catch {
        resolve(null);
      }
    });
  };

  const sampleWindowsGpu = deps.sampleWindowsGpu ?? defaultSampleWindowsGpu;

  function ensureAdapterName(): void {
    if (cachedAdapterName !== undefined || !deps.getGPUInfo) return;
    cachedAdapterName = null;
    void deps.getGPUInfo('basic')
      .then((info) => {
        cachedAdapterName = extractGpuAdapterName(info);
      })
      .catch(() => {
        cachedAdapterName = null;
      });
  }

  function readSystemCpuPercent(): { systemPercent: number; cores: number } {
    const cpus = getCpus();
    const cores = Math.max(1, cpus.length);
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      const t = cpu.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.irq + t.idle;
    }

    let systemPercent = 0;
    if (prevCpuTotals !== null && total > prevCpuTotals.total) {
      const totalDelta = total - prevCpuTotals.total;
      const idleDelta = Math.max(0, idle - prevCpuTotals.idle);
      systemPercent = clamp(100 * (1 - idleDelta / totalDelta), 0, 100);
      lastSystemCpuPercent = systemPercent;
    } else if (prevCpuTotals !== null && total === prevCpuTotals.total) {
      systemPercent = lastSystemCpuPercent;
    } else if (total > 0) {
      systemPercent = clamp(100 * (1 - idle / total), 0, 100);
      lastSystemCpuPercent = systemPercent;
    }
    prevCpuTotals = { idle, total };
    return { systemPercent: round1(systemPercent), cores };
  }

  function triggerGpuRefreshIfDue(axonPids: ReadonlySet<number>): void {
    if (platform !== 'win32' || disposed) return;
    const minInterval = mode === 'expanded' ? EXPANDED_GPU_MIN_INTERVAL_MS : COMPACT_GPU_MIN_INTERVAL_MS;
    const elapsed = now() - lastGpuSampledAt;
    if (gpuInFlight !== null || (lastGpuSampledAt > 0 && elapsed < minInterval)) return;

    gpuInFlight = sampleWindowsGpu(axonPids)
      .then((sample) => {
        if (disposed) return;
        lastGpuSampledAt = now();
        if (sample !== null) {
          lastGpuSample = sample;
        }
      })
      .catch(() => {
        lastGpuSampledAt = now();
      })
      .finally(() => {
        gpuInFlight = null;
      });
  }

  function buildGpuSnapshot(
    gpuProcBucket: { count: number; cpuRaw: number; ramBytes: number } | undefined,
  ): ResourceTelemetrySnapshot['gpu'] {
    if (lastGpuSample !== null) {
      return {
        available: true,
        source: 'windows-pdh',
        adapterName: cachedAdapterName ?? null,
        systemPercent: lastGpuSample.systemPercent,
        axonPercent: lastGpuSample.axonPercent,
        vramUsedBytes: lastGpuSample.vramUsedBytes,
        vramTotalBytes: null,
        axonVramBytes: lastGpuSample.axonVramBytes,
      };
    }
    if (gpuProcBucket) {
      return {
        available: false,
        source: 'electron-gpu-proc',
        adapterName: cachedAdapterName ?? null,
        systemPercent: null,
        axonPercent: round1(clamp(gpuProcBucket.cpuRaw, 0, 100)),
        vramUsedBytes: null,
        vramTotalBytes: null,
        axonVramBytes: gpuProcBucket.ramBytes,
      };
    }
    return {
      available: false,
      source: 'unavailable',
      adapterName: cachedAdapterName ?? null,
      systemPercent: null,
      axonPercent: null,
      vramUsedBytes: null,
      vramTotalBytes: null,
      axonVramBytes: null,
    };
  }

  function buildSnapshot(refreshGpu: boolean): {
    snapshot: ResourceTelemetrySnapshot;
    gpuProcBucket: { count: number; cpuRaw: number; ramBytes: number } | undefined;
  } {
    ensureAdapterName();
    const metrics = deps.getAppMetrics();
    const { systemPercent: sysCpuRaw, cores } = readSystemCpuPercent();

    const buckets = new Map<ResourceProcessBreakdown['key'], { count: number; cpuRaw: number; ramBytes: number }>();
    const axonPids = new Set<number>();
    let axonCpuRaw = 0;
    let axonRamBytes = 0;

    for (const m of metrics) {
      axonPids.add(m.pid);
      const cpuPct = clamp((m.cpu?.percentCPUUsage ?? 0) / cores, 0, 100);
      const memBytes = Math.max(0, Math.round((m.memory?.workingSetSize ?? 0) * 1024));
      axonCpuRaw += cpuPct;
      axonRamBytes += memBytes;

      const key = classifyProcessType(m.type);
      const prev = buckets.get(key) ?? { count: 0, cpuRaw: 0, ramBytes: 0 };
      prev.count += 1;
      prev.cpuRaw += cpuPct;
      prev.ramBytes += memBytes;
      buckets.set(key, prev);
    }

    const totalMemBytes = Math.max(1, getTotalMem());
    const freeMemBytes = clamp(getFreeMem(), 0, totalMemBytes);
    const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);
    const systemRamPercent = round1(clamp((usedMemBytes / totalMemBytes) * 100, 0, 100));
    const axonRamPercent = round1(clamp((axonRamBytes / totalMemBytes) * 100, 0, systemRamPercent));

    const systemCpuPercent = round1(Math.max(sysCpuRaw, Math.min(100, axonCpuRaw)));
    const axonCpuPercent = round1(clamp(axonCpuRaw, 0, systemCpuPercent));

    if (refreshGpu) {
      triggerGpuRefreshIfDue(axonPids);
    }

    const processes: ResourceProcessBreakdown[] = [];
    for (const key of PROCESS_BUCKET_ORDER) {
      const b = buckets.get(key);
      if (!b) continue;
      processes.push({
        key,
        count: b.count,
        cpuPercent: round1(b.cpuRaw),
        ramBytes: b.ramBytes,
      });
    }
    processes.sort((a, b) => b.ramBytes - a.ramBytes);

    const gpuProcBucket = buckets.get('gpu');
    return {
      snapshot: {
        ts: now(),
        platform,
        cpu: {
          systemPercent: systemCpuPercent,
          axonPercent: axonCpuPercent,
          cores,
        },
        ram: {
          totalBytes: totalMemBytes,
          usedBytes: usedMemBytes,
          systemPercent: systemRamPercent,
          axonBytes: axonRamBytes,
          axonPercent: axonRamPercent,
        },
        gpu: buildGpuSnapshot(gpuProcBucket),
        processes,
      },
      gpuProcBucket,
    };
  }

  function clearPollTimer(): void {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleNextTick(): void {
    clearPollTimer();
    if (disposed || mode === 'off' || !windowVisible) return;
    const delay = mode === 'expanded' ? EXPANDED_POLL_MS : COMPACT_POLL_MS;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (disposed || mode === 'off' || !windowVisible) return;
      deps.onUpdate?.(buildSnapshot(true).snapshot);
      scheduleNextTick();
    }, delay);
  }

  return {
    async getSnapshot(): Promise<ResourceTelemetrySnapshot> {
      const built = buildSnapshot(true);
      if (gpuInFlight !== null && lastGpuSample === null) {
        await gpuInFlight;
        return {
          ...built.snapshot,
          gpu: buildGpuSnapshot(built.gpuProcBucket),
        };
      }
      return built.snapshot;
    },
    subscribe(nextMode: ResourceMonitorMode): void {
      if (disposed) return;
      const wasActive = mode !== 'off' && windowVisible;
      mode = nextMode;
      if (mode === 'off') {
        clearPollTimer();
        return;
      }
      if (!wasActive && windowVisible) {
        deps.onUpdate?.(buildSnapshot(true).snapshot);
      }
      scheduleNextTick();
    },
    setWindowVisible(visible: boolean): void {
      if (disposed) return;
      windowVisible = visible;
      if (!visible) {
        clearPollTimer();
        return;
      }
      if (mode !== 'off') {
        deps.onUpdate?.(buildSnapshot(true).snapshot);
        scheduleNextTick();
      }
    },
    dispose(): void {
      disposed = true;
      mode = 'off';
      clearPollTimer();
      if (activeChild && !activeChild.killed) {
        try {
          activeChild.kill();
        } catch {
          // Non-critical cleanup on exit
        }
        activeChild = null;
      }
    },
  };
}
