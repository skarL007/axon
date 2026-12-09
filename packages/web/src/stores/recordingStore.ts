import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import {
  DEFAULT_RECORDING_QUALITY,
  RECORDING_QUALITIES,
  type RecordingQuality,
  type RecordingSource,
} from '../utils/screenRecorder';

export type RecordingPhase = 'idle' | 'starting' | 'recording' | 'saving';

export interface RecordingSettings {
  source: RecordingSource;
  quality: RecordingQuality;
  /** System or tab audio, whichever the capture can carry. */
  systemAudio: boolean;
  microphone: boolean;
}

interface RecordingState extends RecordingSettings {
  phase: RecordingPhase;
  /** Wall-clock start of the take, for the elapsed timer. */
  startedAt: number | null;
  /** Size of the take so far, from the recorder's chunks. */
  bytes: number;
  setSettings: (patch: Partial<RecordingSettings>) => void;
  setPhase: (phase: RecordingPhase) => void;
  markStarted: (startedAt: number) => void;
  setBytes: (bytes: number) => void;
  reset: () => void;
}

/**
 * UI state of the screen recorder. The recorder itself lives in
 * utils/recordingController.ts; this store only mirrors what the indicator and
 * the popover render. Only the user's choices are persisted.
 */
export const useRecordingStore = create<RecordingState>()(
  persist(
    (set) => ({
      source: 'screen',
      quality: DEFAULT_RECORDING_QUALITY,
      systemAudio: true,
      microphone: false,
      phase: 'idle',
      startedAt: null,
      bytes: 0,
      setSettings: (patch) => set(patch),
      setPhase: (phase) => set({ phase }),
      markStarted: (startedAt) => set({ phase: 'recording', startedAt, bytes: 0 }),
      setBytes: (bytes) => set({ bytes }),
      reset: () => set({ phase: 'idle', startedAt: null, bytes: 0 }),
    }),
    {
      name: 'axon-recording',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        source: state.source,
        quality: state.quality,
        systemAudio: state.systemAudio,
        microphone: state.microphone,
      }),
      // A stale or hand-edited value must not reach the recorder.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<RecordingSettings>;
        return {
          ...current,
          source: saved.source === 'share' ? 'share' : 'screen',
          quality: RECORDING_QUALITIES.includes(saved.quality as RecordingQuality)
            ? (saved.quality as RecordingQuality)
            : DEFAULT_RECORDING_QUALITY,
          systemAudio: typeof saved.systemAudio === 'boolean' ? saved.systemAudio : current.systemAudio,
          microphone: typeof saved.microphone === 'boolean' ? saved.microphone : current.microphone,
        };
      },
    },
  ),
);

export function isRecordingActive(): boolean {
  const { phase } = useRecordingStore.getState();
  return phase === 'starting' || phase === 'recording' || phase === 'saving';
}
