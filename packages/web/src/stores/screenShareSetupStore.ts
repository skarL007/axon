import { create } from 'zustand';

/**
 * Open/closed state of the screen-share setup screen (ScreenShareSetup).
 *
 * The setup screen is the single way a screen share starts: the control-bar
 * button, the keybind, the mobile call screen and "Change stream" all open it.
 * Module-level helpers exist so non-React callers (voiceActions, screenShare)
 * can open it without importing the hook.
 */
/**
 * Why the screen was opened, when it is not a plain "share my screen".
 * `tab-audio`: share a browser tab with its sound (a watch party link that a
 * protected streaming service does not allow). One-shot: cleared on close.
 */
export type ScreenShareIntent = 'tab-audio';

interface ScreenShareSetupState {
  isOpen: boolean;
  intent: ScreenShareIntent | null;
  open: (intent?: ScreenShareIntent) => void;
  close: () => void;
}

export const useScreenShareSetupStore = create<ScreenShareSetupState>((set) => ({
  isOpen: false,
  intent: null,
  open: (intent) => set({ isOpen: true, intent: intent ?? null }),
  close: () => set({ isOpen: false, intent: null }),
}));

export function openScreenShareSetup(intent?: ScreenShareIntent): void {
  useScreenShareSetupStore.getState().open(intent);
}

export function closeScreenShareSetup(): void {
  useScreenShareSetupStore.getState().close();
}
