/**
 * Zero-React-rerender pub/sub bus connecting `Mascot`, `CyberpunkBackdrop`,
 * `AuthShell`, `LoginPage`, and `FriendsPage` so Axo and his 08/12 environment
 * react organically to one another in real time.
 */

export type AxonAccentKey = 'sky' | 'violet' | 'mint' | 'rose';

export type AxonPulseKind =
  | 'click'
  | 'combo'
  | 'pet'
  | 'heartbeat'
  | 'wake'
  | 'keystroke'
  | 'brand';

export type AxonUiIntentMood = 'curious' | 'excited' | 'alert' | 'clear';

export type AxonEnvEvent =
  | {
      type: 'mascot-pulse';
      /** Viewport X coordinate (client pixels). */
      x: number;
      /** Viewport Y coordinate (client pixels). */
      y: number;
      accent: AxonAccentKey;
      /** Normalized energy in 0..1. */
      intensity: number;
      kind: AxonPulseKind;
    }
  | {
      type: 'mascot-anchor';
      id: string;
      /** Viewport center X coordinate (client pixels). */
      x: number;
      /** Viewport center Y coordinate (client pixels). */
      y: number;
      /** Approximate visual radius in client pixels. */
      radius: number;
      accent: AxonAccentKey;
      /** Current idle/hover excitement in 0..1. */
      energy: number;
      active: boolean;
    }
  | {
      type: 'env-firefly';
      /** Viewport X coordinate (client pixels) of an ambient luminous mote. */
      x: number;
      /** Viewport Y coordinate (client pixels) of an ambient luminous mote. */
      y: number;
      active: boolean;
    }
  | {
      type: 'ui-intent';
      /** Viewport X coordinate of the interacted UI control (client pixels). */
      targetX?: number;
      /** Viewport Y coordinate of the interacted UI control (client pixels). */
      targetY?: number;
      accent?: AxonAccentKey;
      mood?: AxonUiIntentMood;
      /** When true, prompts Axo to react with a happy wave/spark. */
      impulse?: boolean;
    };

export type AxonEnvListener = (event: AxonEnvEvent) => void;

const listeners = new Set<AxonEnvListener>();

export function emitAxonEnvEvent(event: AxonEnvEvent): void {
  if (listeners.size === 0) return;
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch {
      // Isolate subscriber errors from interactive loops.
    }
  }
}

export function subscribeAxonEnvEvents(listener: AxonEnvListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Normalized linear-ish RGB [0..1] for WebGL bioTint. */
export function accentToRgbTuple(accent: AxonAccentKey): [number, number, number] {
  switch (accent) {
    case 'mint':
      return [0.36, 0.94, 0.72];
    case 'violet':
      return [0.74, 0.56, 0.99];
    case 'rose':
      return [0.98, 0.45, 0.72];
    case 'sky':
    default:
      return [0.28, 0.80, 0.99];
  }
}

/** Comma-separated sRGB channel triple for 2D canvas rgba() strings. */
export function accentToCanvasRgb(accent: AxonAccentKey): string {
  switch (accent) {
    case 'mint':
      return '94,234,180';
    case 'violet':
      return '167,139,250';
    case 'rose':
      return '244,114,182';
    case 'sky':
    default:
      return '120,224,250';
  }
}
