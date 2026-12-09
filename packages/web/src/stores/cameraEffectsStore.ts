import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const CAMERA_EFFECTS = ['none', 'blur', 'city', 'studio'] as const;
export type CameraEffect = (typeof CAMERA_EFFECTS)[number];

export const useCameraEffectsStore = create<{
  effect: CameraEffect;
  setEffect: (effect: CameraEffect) => void;
}>()(persist(
  set => ({ effect: 'none', setEffect: effect => set({ effect }) }),
  {
    name: 'axon-camera-effects',
    partialize: state => ({ effect: state.effect }),
    merge: (stored, current) => ({
      ...current,
      effect: CAMERA_EFFECTS.find(effect => effect === (stored as { effect?: unknown } | null)?.effect) ?? 'none',
    }),
  },
));
