import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type os from 'node:os';
import { createResourceMonitor, parseWindowsTypeperfCsv, resolveTypeperfPath } from './resourceMonitor';

const SAMPLE_CSV = [
  '"(PDH-CSV 4.0)","\\\\PC\\GPU Engine(pid_1001_luid_0x00000000_0x0000EECC_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_2002_luid_0x00000000_0x0000EECC_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_1001_luid_0x00000000_0x0000EECC_phys_0_eng_1_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Process Memory(pid_1001_luid_0x00000000_0x0000EECC_phys_0)\\Dedicated Usage","\\\\PC\\GPU Process Memory(pid_2002_luid_0x00000000_0x0000EECC_phys_0)\\Dedicated Usage","\\\\PC\\GPU Adapter Memory(luid_0x00000000_0x0000EECC_phys_0)\\Dedicated Usage"',
  '"12/11/2026 08:20:00.000","8.4","14.2","3.6","268435456","536870912","2147483648"',
].join('\r\n');

function fakeCpus(idle: number, user: number): os.CpuInfo[] {
  return [
    { model: 'CPU', speed: 3600, times: { user, nice: 0, sys: 0, irq: 0, idle } },
    { model: 'CPU', speed: 3600, times: { user, nice: 0, sys: 0, irq: 0, idle } },
  ];
}

describe('resolveTypeperfPath', () => {
  it('accepts drive-qualified Windows SystemRoot and fails closed on relative, UNC, or missing values', () => {
    expect(resolveTypeperfPath('C:\\Windows')).toBe('C:\\Windows\\System32\\typeperf.exe');
    expect(resolveTypeperfPath('D:/Windows')).toBe('D:\\Windows\\System32\\typeperf.exe');
    expect(resolveTypeperfPath('')).toBeNull();
    expect(resolveTypeperfPath('Windows')).toBeNull();
    expect(resolveTypeperfPath('\\Windows')).toBeNull();
    expect(resolveTypeperfPath('.\\Windows')).toBeNull();
    expect(resolveTypeperfPath('\\\\attacker\\share')).toBeNull();
  });
});

describe('parseWindowsTypeperfCsv', () => {
  it('separates Axon PIDs from total GPU engine load and adapter dedicated VRAM', () => {
    const parsed = parseWindowsTypeperfCsv(SAMPLE_CSV, new Set([1001]));
    expect(parsed).toEqual({
      systemPercent: 26.2,
      axonPercent: 12,
      vramUsedBytes: 2147483648,
      axonVramBytes: 268435456,
    });
  });

  it('returns null when CSV has insufficient or non-matching output', () => {
    expect(parseWindowsTypeperfCsv('', new Set([1]))).toBeNull();
    expect(parseWindowsTypeperfCsv('"header-only"', new Set([1]))).toBeNull();
    expect(parseWindowsTypeperfCsv('"a","b"\n"x","0"', new Set([1]))).toBeNull();
  });
});

describe('createResourceMonitor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('computes system CPU delta, Axon normalized CPU, RAM share, process breakdown, and throttled Windows GPU', async () => {
    let tick = 0;
    let nowMs = 10_000;
    const sampleGpu = vi.fn().mockResolvedValue({
      systemPercent: 31.5,
      axonPercent: 9.4,
      vramUsedBytes: 2_000_000_000,
      axonVramBytes: 250_000_000,
    });
    const updates: number[] = [];

    const monitor = createResourceMonitor({
      platform: 'win32',
      now: () => nowMs,
      getTotalMem: () => 16 * 1024 * 1024 * 1024,
      getFreeMem: () => 8 * 1024 * 1024 * 1024,
      getCpus: () => {
        tick += 1;
        return tick === 1 ? fakeCpus(900, 100) : fakeCpus(950, 150);
      },
      getAppMetrics: () => [
        { pid: 101, type: 'Browser', cpu: { percentCPUUsage: 4 }, memory: { workingSetSize: 120 * 1024 } },
        { pid: 102, type: 'Tab', cpu: { percentCPUUsage: 20 }, memory: { workingSetSize: 280 * 1024 } },
        { pid: 103, type: 'GPU', cpu: { percentCPUUsage: 6 }, memory: { workingSetSize: 90 * 1024 } },
      ],
      getGPUInfo: async () => ({
        gpuDevice: [{ active: true, description: 'NVIDIA GeForce RTX 5060 Ti' }],
      }),
      sampleWindowsGpu: sampleGpu,
      onUpdate: (snap) => updates.push(snap.cpu.systemPercent),
    });

    const first = await monitor.getSnapshot();
    expect(first.cpu.cores).toBe(2);
    expect(first.cpu.axonPercent).toBe(15);
    expect(first.ram.systemPercent).toBe(50);
    expect(first.ram.axonBytes).toBe(490 * 1024 * 1024);
    expect(first.gpu.available).toBe(true);
    expect(first.gpu.adapterName).toBe('NVIDIA GeForce RTX 5060 Ti');
    expect(first.gpu.axonPercent).toBe(9.4);
    expect(first.processes[0]?.key).toBe('ui');

    // Second sample reads CPU delta = 50% (100 delta ticks, 50 idle) and respects 6s GPU throttle
    nowMs += 2000;
    const second = await monitor.getSnapshot();
    expect(second.cpu.systemPercent).toBe(50);
    expect(sampleGpu).toHaveBeenCalledTimes(1);

    // Pauses polling while window is hidden and resumes on visible
    monitor.subscribe('compact');
    expect(updates.length).toBeGreaterThanOrEqual(1);
    const beforeHide = updates.length;
    monitor.setWindowVisible(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(updates.length).toBe(beforeHide);

    monitor.dispose();
  });

  it('falls back gracefully on non-Windows platforms using electron GPU process telemetry', async () => {
    const monitor = createResourceMonitor({
      platform: 'linux',
      getTotalMem: () => 8 * 1024 * 1024 * 1024,
      getFreeMem: () => 4 * 1024 * 1024 * 1024,
      getCpus: () => fakeCpus(800, 200),
      getAppMetrics: () => [
        { pid: 201, type: 'Browser', cpu: { percentCPUUsage: 2 }, memory: { workingSetSize: 100 * 1024 } },
        { pid: 202, type: 'GPU', cpu: { percentCPUUsage: 4.5 }, memory: { workingSetSize: 64 * 1024 } },
      ],
    });

    const snap = await monitor.getSnapshot();
    expect(snap.gpu.available).toBe(false);
    expect(snap.gpu.source).toBe('electron-gpu-proc');
    expect(snap.gpu.axonVramBytes).toBe(64 * 1024 * 1024);
    monitor.dispose();
  });
});
