import { describe, expect, it } from 'vitest';
import {
  APP_WINDOW_MIN_SIZE,
  AUTH_WINDOW_SIZE,
  SPLASH_WINDOW_SIZE,
  computeCenteredBounds,
  isValidWindowMode,
} from './windowMode';

describe('windowMode', () => {
  it('validates supported window modes strictly', () => {
    expect(isValidWindowMode('auth')).toBe(true);
    expect(isValidWindowMode('app')).toBe(true);
    expect(isValidWindowMode('splash')).toBe(false);
    expect(isValidWindowMode('')).toBe(false);
    expect(isValidWindowMode(null)).toBe(false);
    expect(isValidWindowMode(42)).toBe(false);
  });

  it('defines compact auth, spacious app, and compact splash dimensions', () => {
    expect(AUTH_WINDOW_SIZE).toEqual({
      width: 860,
      height: 596,
      minWidth: 780,
      minHeight: 540,
    });
    expect(APP_WINDOW_MIN_SIZE).toEqual({
      minWidth: 940,
      minHeight: 500,
    });
    expect(SPLASH_WINDOW_SIZE).toEqual({
      width: 380,
      height: 450,
    });
  });

  it('centers bounds cleanly inside a standard desktop workArea', () => {
    const centered = computeCenteredBounds(
      { x: 0, y: 0, width: 1920, height: 1040 },
      860,
      596,
    );
    expect(centered).toEqual({
      x: 530,
      y: 222,
      width: 860,
      height: 596,
    });
  });

  it('respects secondary monitor offset and clamps cleanly on small displays', () => {
    const offsetMonitor = computeCenteredBounds(
      { x: 1920, y: 40, width: 1280, height: 800 },
      860,
      596,
    );
    expect(offsetMonitor).toEqual({
      x: 2130,
      y: 142,
      width: 860,
      height: 596,
    });

    const smallScreen = computeCenteredBounds(
      { x: 0, y: 0, width: 800, height: 560 },
      860,
      596,
    );
    expect(smallScreen.width).toBeLessThanOrEqual(800);
    expect(smallScreen.height).toBeLessThanOrEqual(560);
    expect(smallScreen.x).toBeGreaterThanOrEqual(0);
    expect(smallScreen.y).toBeGreaterThanOrEqual(0);
  });
});
