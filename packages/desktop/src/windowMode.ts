export type DesktopWindowMode = 'auth' | 'app';

export interface WindowSizeSpec {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
}

export const AUTH_WINDOW_SIZE: WindowSizeSpec = {
  width: 920,
  height: 640,
  minWidth: 820,
  minHeight: 580,
};

export const PICKER_WINDOW_SIZE: WindowSizeSpec = {
  width: 520,
  height: 590,
  minWidth: 460,
  minHeight: 520,
};

export const RECOVERY_WINDOW_SIZE: WindowSizeSpec = {
  width: 540,
  height: 620,
  minWidth: 460,
  minHeight: 520,
};

export const APP_WINDOW_MIN_SIZE = {
  minWidth: 940,
  minHeight: 500,
} as const;

export const SPLASH_WINDOW_SIZE = {
  width: 356,
  height: 428,
} as const;

export function isValidWindowMode(value: unknown): value is DesktopWindowMode {
  return value === 'auth' || value === 'app';
}

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes centered window bounds within a display workArea while clamping to
 * the workArea with a small margin on compact laptop screens so nothing clips off-screen.
 */
export function computeCenteredBounds(
  workArea: RectBounds,
  targetWidth: number,
  targetHeight: number,
  margin = 24,
): RectBounds {
  const safeMarginX = workArea.width > targetWidth + margin * 2 ? margin : Math.max(0, Math.floor((workArea.width - 320) * 0.05));
  const safeMarginY = workArea.height > targetHeight + margin * 2 ? margin : Math.max(0, Math.floor((workArea.height - 240) * 0.05));
  const maxWidth = Math.max(320, workArea.width - safeMarginX * 2);
  const maxHeight = Math.max(240, workArea.height - safeMarginY * 2);
  const width = Math.min(targetWidth, maxWidth);
  const height = Math.min(targetHeight, maxHeight);
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(workArea.y + (workArea.height - height) / 2);
  return { x, y, width, height };
}
