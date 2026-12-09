import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface MotionState {
  reducedMotion: boolean;
  setReducedMotion: (reducedMotion: boolean) => void;
}

/** Device preference. The system's reduced-motion setting always applies too. */
export const useMotionStore = create<MotionState>()(persist(
  set => ({ reducedMotion: false, setReducedMotion: reducedMotion => set({ reducedMotion }) }),
  {
    name: 'axon-motion',
    partialize: state => ({ reducedMotion: state.reducedMotion }),
    merge: (stored, current) => ({
      ...current,
      reducedMotion: (stored as Partial<MotionState> | null)?.reducedMotion === true,
    }),
  },
));

export function initializeMotion(): () => void {
  const apply = () => {
    document.documentElement.dataset.motion = useMotionStore.getState().reducedMotion ? 'reduced' : 'system';
  };
  apply();
  return useMotionStore.subscribe(apply);
}
