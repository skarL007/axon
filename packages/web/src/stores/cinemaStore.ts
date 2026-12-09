import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  CINEMA_REACTION_LIFETIME_MS,
  CINEMA_REACTION_MAX_ON_SCREEN,
  type CinemaReactionEmoji,
} from '../utils/cinemaReactions';

/**
 * Cinema mode's client state.
 *
 * Persisted (Appearance rules in design-system.md: a presentation preference
 * of this browser or app, stored locally): whether "Sala escura" (dark room)
 * is on, the watch party player's own volume, and whether and where the
 * audience strip (participants' cameras beside the stage) is shown. The watch party itself is
 * not here; it is server state, held in `watchPartyStore`.
 *
 * Not persisted: which kind of stage the voice view is showing right now
 * (written by `VoiceGrid`), and the reactions floating over it.
 */

/** What occupies the voice view's stage: a watch party player or a focused screen share. */
export type CinemaStageKind = 'watchParty' | 'stream';

/** Where the audience strip sits relative to the stage. */
export type CinemaAudiencePosition = 'bottom' | 'right';

export interface FloatingReaction {
  id: string;
  emoji: CinemaReactionEmoji;
  /** Horizontal start, 0–100 % of the stage width. */
  leftPct: number;
  /** Small per-reaction sway so a burst does not stack in a column. */
  driftPx: number;
}

interface CinemaState {
  darkRoom: boolean;
  playerVolume: number;
  playerMuted: boolean;
  audienceVisible: boolean;
  audiencePosition: CinemaAudiencePosition;
  stage: CinemaStageKind | null;
  reactions: FloatingReaction[];
  setDarkRoom: (on: boolean) => void;
  toggleDarkRoom: () => void;
  setPlayerVolume: (volume: number) => void;
  setPlayerMuted: (muted: boolean) => void;
  toggleAudience: () => void;
  setAudiencePosition: (position: CinemaAudiencePosition) => void;
  setStage: (stage: CinemaStageKind | null) => void;
  addReaction: (emoji: CinemaReactionEmoji) => void;
  removeReaction: (id: string) => void;
  clearReactions: () => void;
}

export const CINEMA_STORAGE_KEY = 'backspace-cinema';

function clampVolume(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 100;
}

let reactionSeq = 0;
const reactionTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const useCinemaStore = create<CinemaState>()(persist(
  (set, get) => ({
    darkRoom: false,
    playerVolume: 100,
    playerMuted: false,
    audienceVisible: true,
    audiencePosition: 'bottom',
    stage: null,
    reactions: [],
    setDarkRoom: (on) => set({ darkRoom: on }),
    toggleDarkRoom: () => set({ darkRoom: !get().darkRoom }),
    setPlayerVolume: (volume) => set({ playerVolume: clampVolume(volume) }),
    setPlayerMuted: (muted) => set({ playerMuted: muted }),
    toggleAudience: () => set({ audienceVisible: !get().audienceVisible }),
    setAudiencePosition: (position) => set({ audiencePosition: position }),
    setStage: (stage) => {
      if (get().stage === stage) return;
      set({ stage });
      // Reactions belong to the stage they were sent over.
      if (stage === null) get().clearReactions();
    },
    addReaction: (emoji) => {
      const id = `r${++reactionSeq}`;
      const reaction: FloatingReaction = {
        id,
        emoji,
        leftPct: 8 + Math.random() * 84,
        driftPx: Math.round((Math.random() - 0.5) * 48),
      };
      const kept = get().reactions;
      const overflow = kept.length + 1 - CINEMA_REACTION_MAX_ON_SCREEN;
      if (overflow > 0) {
        for (const old of kept.slice(0, overflow)) {
          const timer = reactionTimers.get(old.id);
          if (timer) clearTimeout(timer);
          reactionTimers.delete(old.id);
        }
      }
      set({ reactions: [...(overflow > 0 ? kept.slice(overflow) : kept), reaction] });
      reactionTimers.set(id, setTimeout(() => get().removeReaction(id), CINEMA_REACTION_LIFETIME_MS));
    },
    removeReaction: (id) => {
      const timer = reactionTimers.get(id);
      if (timer) clearTimeout(timer);
      reactionTimers.delete(id);
      set({ reactions: get().reactions.filter((r) => r.id !== id) });
    },
    clearReactions: () => {
      for (const timer of reactionTimers.values()) clearTimeout(timer);
      reactionTimers.clear();
      set({ reactions: [] });
    },
  }),
  {
    name: CINEMA_STORAGE_KEY,
    partialize: (state) => ({
      darkRoom: state.darkRoom,
      playerVolume: state.playerVolume,
      playerMuted: state.playerMuted,
      audienceVisible: state.audienceVisible,
      audiencePosition: state.audiencePosition,
    }),
    merge: (stored, current) => {
      const s = (stored ?? {}) as Partial<Pick<CinemaState, 'darkRoom' | 'playerVolume' | 'playerMuted' | 'audienceVisible' | 'audiencePosition'>>;
      return {
        ...current,
        darkRoom: s.darkRoom === true,
        playerVolume: clampVolume(s.playerVolume),
        playerMuted: s.playerMuted === true,
        // On unless the viewer turned it off; an unknown position falls back to the bottom.
        audienceVisible: s.audienceVisible !== false,
        audiencePosition: s.audiencePosition === 'right' ? 'right' : 'bottom',
      };
    },
  },
));

/** Dark room is in effect: the preference is on and there is a stage to dim the room around. */
export function useDarkRoomActive(): boolean {
  return useCinemaStore((s) => s.darkRoom && s.stage !== null);
}
