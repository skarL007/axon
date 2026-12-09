import { describe, it, expect } from 'vitest';
import { recommendCapacity, BASE_OVERHEAD_MB, type CapacityInput, type CapacityRecommendation } from './serverCapacity';

const BASE: CapacityInput = {
  memoryGb: 4,
  cpuCores: 4,
  uplinkMbps: 50,
  screenShareKbps: 8000,
  maxUploadMb: 100,
  diskFreeGb: 200,
};

function numbers(r: CapacityRecommendation): number[] {
  return [r.users, r.concurrentVoice, r.screenShares, r.viewersPerShare, r.concurrentUploads];
}

/** The outputs that never decrease when a resource grows (screen shares trade off against voice). */
function monotonicOutputs(r: CapacityRecommendation): number[] {
  return [r.users, r.concurrentVoice, r.concurrentUploads];
}

describe('recommendCapacity: shape', () => {
  it('returns non-negative integers and a known limiting factor', () => {
    const r = recommendCapacity(BASE);
    for (const n of numbers(r)) {
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
    }
    expect(['cpu', 'memory', 'uplink', 'disk']).toContain(r.limitingFactor);
    expect(r.notes).toContain('estimate');
  });

  it('gives a usable answer for a typical home server', () => {
    const r = recommendCapacity(BASE);
    expect(r.users).toBeGreaterThan(0);
    expect(r.concurrentVoice).toBeLessThanOrEqual(r.users);
    expect(r.concurrentUploads).toBeLessThanOrEqual(r.users);
  });
});

describe('recommendCapacity: edges', () => {
  it('returns zeros for an empty instance', () => {
    const r = recommendCapacity({ memoryGb: 0, cpuCores: 0, uplinkMbps: 0, screenShareKbps: 0, maxUploadMb: 0, diskFreeGb: 0 });
    expect(numbers(r)).toEqual([0, 0, 0, 0, 0]);
  });

  it('treats negative and non-finite numbers as zero', () => {
    const r = recommendCapacity({
      memoryGb: -4,
      cpuCores: Number.NaN,
      uplinkMbps: Number.NEGATIVE_INFINITY,
      screenShareKbps: -1,
      maxUploadMb: Number.NaN,
      diskFreeGb: -10,
    });
    expect(numbers(r)).toEqual([0, 0, 0, 0, 0]);
  });

  it('has no users when the RAM does not cover the baseline', () => {
    const r = recommendCapacity({ ...BASE, memoryGb: BASE_OVERHEAD_MB / 1024 - 0.1 });
    expect(r.users).toBe(0);
    expect(r.limitingFactor).toBe('memory');
    expect(r.notes).toContain('memory_below_baseline');
  });

  it('handles the minimum limits (1 GB, 1 core)', () => {
    const r = recommendCapacity({ ...BASE, memoryGb: 1, cpuCores: 1 });
    expect(r.users).toBeGreaterThan(0);
    expect(r.limitingFactor).toBe('memory');
  });

  it('ignores the uplink and says so when it is null', () => {
    const r = recommendCapacity({ ...BASE, uplinkMbps: null });
    expect(r.notes).toContain('uplink_unknown');
    expect(r.limitingFactor).not.toBe('uplink');
    expect(r.users).toBeGreaterThanOrEqual(recommendCapacity({ ...BASE, uplinkMbps: 1 }).users);
  });

  it('ignores the disk and says so when it is null', () => {
    const r = recommendCapacity({ ...BASE, diskFreeGb: null });
    expect(r.notes).toContain('disk_unknown');
    expect(r.limitingFactor).not.toBe('disk');
  });

  it('names the uplink when it is the scarce resource', () => {
    const r = recommendCapacity({ ...BASE, memoryGb: 64, cpuCores: 32, uplinkMbps: 5 });
    expect(r.limitingFactor).toBe('uplink');
  });

  it('names the disk when it is the scarce resource', () => {
    const r = recommendCapacity({ ...BASE, memoryGb: 64, cpuCores: 32, uplinkMbps: 1000, diskFreeGb: 3 });
    expect(r.limitingFactor).toBe('disk');
  });

  it('names the cpu when cores are the scarce resource', () => {
    const r = recommendCapacity({ ...BASE, memoryGb: 64, cpuCores: 1, uplinkMbps: 1000, diskFreeGb: 5000 });
    expect(r.limitingFactor).toBe('cpu');
  });

  it('reports no room for screen shares when the uplink cannot carry one', () => {
    const r = recommendCapacity({ ...BASE, memoryGb: 64, cpuCores: 32, uplinkMbps: 1, diskFreeGb: null });
    expect(r.screenShares).toBe(0);
  });

  it('copes with a zero screen-share bitrate', () => {
    const r = recommendCapacity({ ...BASE, screenShareKbps: 0 });
    expect(Number.isInteger(r.viewersPerShare)).toBe(true);
    expect(r.viewersPerShare).toBeLessThanOrEqual(Math.max(0, r.concurrentVoice - 1));
  });
});

describe('recommendCapacity: monotonic in every resource', () => {
  const steps = [0, 0.5, 1, 2, 4, 8, 16, 32, 64, 128];
  const uplinks: Array<number | null> = [null, 0, 1, 5, 20, 100, 1000];

  function assertNeverDecreases(vary: (v: number) => CapacityInput, values: number[]): void {
    let previous: number[] | null = null;
    for (const v of values) {
      const current = monotonicOutputs(recommendCapacity(vary(v)));
      if (previous !== null) {
        for (let i = 0; i < current.length; i += 1) {
          expect(current[i]!).toBeGreaterThanOrEqual(previous[i]!);
        }
      }
      previous = current;
    }
  }

  it('memory', () => {
    for (const cpuCores of [1, 4, 16]) {
      for (const uplinkMbps of uplinks) {
        assertNeverDecreases((memoryGb) => ({ ...BASE, memoryGb, cpuCores, uplinkMbps }), steps);
      }
    }
  });

  it('cpu', () => {
    for (const memoryGb of [1, 4, 32]) {
      for (const uplinkMbps of uplinks) {
        assertNeverDecreases((cpuCores) => ({ ...BASE, cpuCores, memoryGb, uplinkMbps }), steps);
      }
    }
  });

  it('uplink', () => {
    for (const memoryGb of [1, 4, 32]) {
      for (const cpuCores of [1, 4, 16]) {
        assertNeverDecreases((uplinkMbps) => ({ ...BASE, uplinkMbps, memoryGb, cpuCores }), [0, 1, 2, 5, 10, 50, 100, 1000, 10000]);
      }
    }
  });

  it('disk', () => {
    for (const memoryGb of [4, 64]) {
      assertNeverDecreases((diskFreeGb) => ({ ...BASE, diskFreeGb, memoryGb, cpuCores: 32, uplinkMbps: null }), [0, 1, 2, 3, 10, 50, 500, 5000]);
    }
  });

  it('going from unknown (null) to a value never beats the unknown for the same scarce resource', () => {
    const known = recommendCapacity({ ...BASE, uplinkMbps: 1000000 });
    const unknown = recommendCapacity({ ...BASE, uplinkMbps: null });
    expect(unknown.users).toBe(known.users);
  });
});

describe('recommendCapacity: fixed scenarios (the arithmetic is the documentation)', () => {
  it('1 GB, 1 core, 5 Mbps: the slow line does not cap the accounts, only the media', () => {
    // memory: (1024 - 768) / (12 + 0.2 * 8 = 13.6) = 18.8 -> 18 accounts; cpu: 1 * 60 = 60; disk unknown.
    // voice: 18 * 0.2 = 3.6 wanted; egress min(200000, 5000 * 0.7 = 3500) / 150 = 23.3 -> 3 participants.
    // shares: 3500 - 3 * 150 = 3050 kbps left / 8000 = 0.38 streams (< 1) -> no share fits.
    const r = recommendCapacity({ memoryGb: 1, cpuCores: 1, uplinkMbps: 5, screenShareKbps: 8000, maxUploadMb: 100, diskFreeGb: null });
    expect([r.users, r.concurrentVoice, r.screenShares, r.viewersPerShare]).toEqual([18, 3, 0, 0]);
    expect(r.limitingFactor).toBe('memory');
    expect(r.notes).toContain('no_screen_share_room');
  });

  it('8 GB, 8 cores, 50 Mbps, 8000 kbps share: one share with the viewers the leftover pays for', () => {
    // memory: (8192 - 768) / 13.6 = 545; cpu: 8 * 60 = 480; disk (500 - 2) * 1024 / 200 = 2549 -> 480 accounts (cpu).
    // voice: 480 * 0.2 = 96 wanted; egress min(1.6M, 35000) / 150 = 233 -> 96.
    // shares: 35000 - 96 * 150 = 20600 left / 8000 = 2.575 streams; wanted max(1, floor(9.6)) = 9,
    // but a share needs 3 viewers: max(1, floor(2.575 / 3)) = 1 share -> floor(2.575 / 1) = 2 viewers.
    const r = recommendCapacity({ memoryGb: 8, cpuCores: 8, uplinkMbps: 50, screenShareKbps: 8000, maxUploadMb: 100, diskFreeGb: 500 });
    expect([r.users, r.concurrentVoice, r.screenShares, r.viewersPerShare]).toEqual([480, 96, 1, 2]);
    expect(r.limitingFactor).toBe('cpu');
  });

  it('32 GB, 16 cores, 1 Gbps: shares split the leftover evenly', () => {
    // memory: (32768 - 768) / 13.6 = 2352; cpu: 16 * 60 = 960; disk (1000 - 2) * 1024 / 200 = 5109 -> 960 (cpu).
    // voice: 192 wanted; egress min(3.2M, 700000) / 150 = 4666 -> 192.
    // shares: 700000 - 192 * 150 = 671200 / 8000 = 83.9 streams; wanted floor(19.2) = 19; allowed floor(83.9 / 3) = 27 -> 19.
    // viewers: min(191, floor(83.9 / 19) = 4) = 4.
    const r = recommendCapacity({ memoryGb: 32, cpuCores: 16, uplinkMbps: 1000, screenShareKbps: 8000, maxUploadMb: 100, diskFreeGb: 1000 });
    expect([r.users, r.concurrentVoice, r.screenShares, r.viewersPerShare]).toEqual([960, 192, 19, 4]);
  });

  it('a share bitrate of 0 is free: viewers are capped only by the people in voice', () => {
    // memory: (4096 - 768) / 13.6 = 244; cpu: 240 -> 240 accounts; voice 48; shares floor(4.8) = 4; viewers 48 - 1 = 47.
    const r = recommendCapacity({ ...BASE, screenShareKbps: 0 });
    expect([r.users, r.concurrentVoice, r.screenShares, r.viewersPerShare]).toEqual([240, 48, 4, 47]);
  });

  it('a thin line caps voice, names the uplink and leaves nothing for shares', () => {
    // 64 GB / 32 cores: 1920 accounts (cpu), 384 voice wanted; egress 5000 * 0.7 = 3500 kbps / 150 = 23.3 -> 23 voice.
    // The leftover 3500 - 23 * 150 = 50 kbps is below one 8000 kbps stream.
    const r = recommendCapacity({ ...BASE, memoryGb: 64, cpuCores: 32, uplinkMbps: 5, diskFreeGb: null });
    expect([r.users, r.concurrentVoice, r.screenShares]).toEqual([1920, 23, 0]);
    expect(r.limitingFactor).toBe('uplink');
  });
});
