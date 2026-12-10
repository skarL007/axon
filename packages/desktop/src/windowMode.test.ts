import { describe, expect, it } from 'vitest';
import {
  APP_WINDOW_MIN_SIZE,
  AUTH_WINDOW_SIZE,
  PICKER_WINDOW_SIZE,
  RECOVERY_WINDOW_SIZE,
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

  it('defines refined auth, picker, spacious app, and compact splash dimensions', () => {
    expect(AUTH_WINDOW_SIZE).toEqual({
      width: 920,
      height: 640,
      minWidth: 820,
      minHeight: 580,
    });
    expect(PICKER_WINDOW_SIZE).toEqual({
      width: 520,
      height: 590,
      minWidth: 460,
      minHeight: 520,
    });
    expect(RECOVERY_WINDOW_SIZE).toEqual({
      width: 540,
      height: 620,
      minWidth: 460,
      minHeight: 520,
    });
    expect(APP_WINDOW_MIN_SIZE).toEqual({
      minWidth: 940,
      minHeight: 500,
    });
    expect(SPLASH_WINDOW_SIZE).toEqual({
      width: 356,
      height: 428,
    });
  });

  it('centers bounds cleanly inside a standard desktop workArea', () => {
    const centered = computeCenteredBounds(
      { x: 0, y: 0, width: 1920, height: 1040 },
      AUTH_WINDOW_SIZE.width,
      AUTH_WINDOW_SIZE.height,
    );
    expect(centered).toEqual({
      x: 500,
      y: 200,
      width: 920,
      height: 640,
    });
  });

  it('respects secondary monitor offset and clamps cleanly on small displays', () => {
    const offsetMonitor = computeCenteredBounds(
      { x: 1920, y: 40, width: 1280, height: 800 },
      AUTH_WINDOW_SIZE.width,
      AUTH_WINDOW_SIZE.height,
    );
    expect(offsetMonitor).toEqual({
      x: 2100,
      y: 120,
      width: 920,
      height: 640,
    });

    const smallScreen = computeCenteredBounds(
      { x: 0, y: 0, width: 800, height: 560 },
      AUTH_WINDOW_SIZE.width,
      AUTH_WINDOW_SIZE.height,
    );
    expect(smallScreen.width).toBeLessThanOrEqual(800);
    expect(smallScreen.height).toBeLessThanOrEqual(560);
    expect(smallScreen.x).toBeGreaterThanOrEqual(0);
    expect(smallScreen.y).toBeGreaterThanOrEqual(0);
  });
});
