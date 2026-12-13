import { describe, expect, it } from 'vitest';
import {
  DUCK_FLOOR,
  DUCK_LINEAR_FLOOR,
  duckMultiplier,
  duckPlayerMultiplier,
  duckedPlayerVolume,
  perceptualPercentToLinear,
  streamVolumeToGain,
} from './streamDucking';

describe('streamDucking perceptual curves', () => {
  it('applies a strictly monotonic dB curve for linear audio without a 92-100% dead zone', () => {
    expect(duckMultiplier(false, true, 60)).toBe(1);
    expect(duckMultiplier(true, false, 60)).toBe(1);
    expect(duckMultiplier(true, true, 0)).toBe(1);

    const g25 = duckMultiplier(true, true, 25);
    const g50 = duckMultiplier(true, true, 50);
    const g60 = duckMultiplier(true, true, 60);
    const g92 = duckMultiplier(true, true, 92);
    const g100 = duckMultiplier(true, true, 100);

    expect(g25).toBeLessThan(0.5);
    expect(g50).toBeLessThan(g25);
    expect(g60).toBeCloseTo(0.1445, 2); // ~-16.8 dB linear gain
    expect(g92).toBeLessThan(g60);
    expect(g100).toBeLessThan(g92); // no dead zone between 92% and 100%
    expect(g100).toBeCloseTo(DUCK_LINEAR_FLOOR, 3);
  });

  it('applies a strictly monotonic curve for perceptual players (YouTube) without a 92-100% dead zone', () => {
    expect(duckPlayerMultiplier(false, true, 60)).toBe(1);
    expect(duckPlayerMultiplier(true, true, 0)).toBe(1);
    const p60 = duckPlayerMultiplier(true, true, 60);
    const p92 = duckPlayerMultiplier(true, true, 92);
    const p100 = duckPlayerMultiplier(true, true, 100);

    expect(p60).toBeCloseTo(0.448, 3);
    expect(p92).toBeGreaterThan(p100);
    expect(p100).toBeCloseTo(DUCK_FLOOR, 3);
    expect(duckedPlayerVolume(50, p60)).toBe(22);
    expect(duckedPlayerVolume(0, p60)).toBe(0);
  });

  it('maps stream volume slider perceptually below 100% and boosts linearly above 100%', () => {
    expect(streamVolumeToGain(0)).toBe(0);
    expect(streamVolumeToGain(50)).toBeCloseTo(0.287, 2);
    expect(streamVolumeToGain(100)).toBe(1);
    expect(streamVolumeToGain(150)).toBe(1.5);
    expect(streamVolumeToGain(200)).toBe(2);
    expect(perceptualPercentToLinear(50)).toBeCloseTo(0.287, 2);
    expect(perceptualPercentToLinear(100)).toBe(1);
  });
});
