import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

/**
 * How the call stage arranges its tiles when nothing is focused by hand.
 *
 * - `grid`: every tile the same size, packed to fill the area (the default).
 * - `speaker`: one large stage (a screen share first, else whoever spoke last)
 *   with the rest in a strip under it.
 * - `sidebar`: the same stage with the rest in a column beside it.
 */
export type VoiceLayoutMode = 'grid' | 'speaker' | 'sidebar';

/**
 * `auto` fills the tile when the camera's shape matches it closely and shows
 * the whole picture when it does not (the default); `fill` always crops to
 * the tile; `fit` always shows the whole picture.
 */
export type VoiceVideoFit = 'auto' | 'fill' | 'fit';

/** How far a camera's shape may differ from its tile's before `auto` stops cropping (12 %). */
export const AUTO_FIT_TOLERANCE = 1.12;
const DEFAULT_ASPECT = 16 / 9;
const MIN_ASPECT = 9 / 16;
const MAX_ASPECT = 21 / 9;

/** Whether a camera (`videoAspect`, width / height) fills its tile (`boxAspect`) or fits inside it. */
export function resolveVideoFit(fit: VoiceVideoFit, videoAspect: number | null, boxAspect: number | null): 'cover' | 'contain' {
  if (fit === 'fill') return 'cover';
  if (fit === 'fit') return 'contain';
  if (!videoAspect || !boxAspect) return 'cover';
  const ratio = videoAspect > boxAspect ? videoAspect / boxAspect : boxAspect / videoAspect;
  return ratio <= AUTO_FIT_TOLERANCE ? 'cover' : 'contain';
}

/**
 * The tile shape for the grid: the median shape of the cameras on show, so
 * 4:3 webcams get 4:3 tiles and nothing is cut; 16:9 when no camera is known.
 */
export function gridTileAspect(aspects: readonly number[]): number {
  const known = aspects.filter((a) => Number.isFinite(a) && a > 0).sort((a, b) => a - b);
  if (known.length === 0) return DEFAULT_ASPECT;
  const mid = Math.floor(known.length / 2);
  const median = known.length % 2 === 1 ? known[mid]! : (known[mid - 1]! + known[mid]!) / 2;
  return Math.max(MIN_ASPECT, Math.min(MAX_ASPECT, median));
}

/**
 * Window width under which focus mode engages by itself during a call: a
 * window snapped to half of a 1920 px screen (or narrower) leaves too little
 * room for the video once both sidebars take their ~550 px.
 */
export const VOICE_FOCUS_AUTO_MAX_WIDTH = 1280;

interface VoiceViewState {
  layout: VoiceLayoutMode;
  videoFit: VoiceVideoFit;
  /** Hide the tiles of participants who have neither a camera nor a share on. */
  hideNoVideo: boolean;
  /** Focus mode engages by itself when the window is narrow. */
  focusAuto: boolean;
  /** Each camera's shape (width / height) as it arrives, by participant identity. Not persisted. */
  videoAspects: ReadonlyMap<string, number>;
  /**
   * The user's explicit choice for focus mode, overriding the automatic rule.
   * Not persisted, and cleared whenever the window crosses the narrow
   * threshold, so the automatic rule is never stuck behind an old click.
   */
  focusManual: boolean | null;
  setLayout: (layout: VoiceLayoutMode) => void;
  setVideoFit: (fit: VoiceVideoFit) => void;
  setHideNoVideo: (hide: boolean) => void;
  setFocusAuto: (auto: boolean) => void;
  setFocusManual: (focus: boolean | null) => void;
  setVideoAspect: (identity: string, aspect: number | null) => void;
}

export const useVoiceViewStore = create<VoiceViewState>()(
  persist(
    (set) => ({
      layout: 'grid',
      videoFit: 'auto',
      hideNoVideo: false,
      focusAuto: true,
      focusManual: null,
      videoAspects: new Map(),
      setLayout: (layout) => set({ layout }),
      setVideoFit: (videoFit) => set({ videoFit }),
      setHideNoVideo: (hideNoVideo) => set({ hideNoVideo }),
      setFocusAuto: (focusAuto) => set({ focusAuto, focusManual: null }),
      setFocusManual: (focusManual) => set({ focusManual }),
      setVideoAspect: (identity, aspect) => set((state) => {
        const current = state.videoAspects.get(identity) ?? null;
        // Small jitters (a camera renegotiating) are not worth a relayout.
        if (aspect === current || (aspect !== null && current !== null && Math.abs(aspect - current) < 0.01)) return state;
        const videoAspects = new Map(state.videoAspects);
        if (aspect === null) videoAspects.delete(identity);
        else videoAspects.set(identity, aspect);
        return { videoAspects };
      }),
    }),
    {
      name: 'axon-voice-view',
      version: 2,
      storage: createJSONStorage(() => localStorage),
      // v2: the smart framing became the default. `fill` was the old default
      // nobody had to pick, so it moves to `auto`; an explicit `fit` stays.
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Partial<VoiceViewState>;
        if (version < 2 && state.videoFit === 'fill') state.videoFit = 'auto';
        return state as VoiceViewState;
      },
      partialize: (state) => ({
        layout: state.layout,
        videoFit: state.videoFit,
        hideNoVideo: state.hideNoVideo,
        focusAuto: state.focusAuto,
      }),
    },
  ),
);

/** Whether focus mode is on, given the stored choices and the window width. */
export function resolveVoiceFocus(
  focusManual: boolean | null,
  focusAuto: boolean,
  windowWidth: number,
): boolean {
  if (focusManual !== null) return focusManual;
  return focusAuto && windowWidth < VOICE_FOCUS_AUTO_MAX_WIDTH;
}
