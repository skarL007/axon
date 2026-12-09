import { useEffect, useState, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { useChatStore } from '../stores/chatStore';
import { useSpaceStore } from '../stores/spaceStore';
import { useUIStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';
import { resolveVoiceFocus, useVoiceViewStore, VOICE_FOCUS_AUTO_MAX_WIDTH } from '../stores/voiceViewStore';

/**
 * True while the main column shows the call stage the user is connected to:
 * the voice channel they are in, or the DM whose call they are in. Mirrors the
 * branch order of `MainContent`, which is what actually renders the stage.
 */
export function useCallStageVisible(): boolean {
  const location = useLocation();
  const currentChannelId = useChatStore((s) => s.currentChannelId);
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId);
  const showDms = useUIStore((s) => s.showDms);
  const channelType = useSpaceStore((s) => s.channels.find((c) => c.id === currentChannelId)?.type);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const activeDmCallChannelId = useVoiceStore((s) => s.activeDmCall?.dmChannelId ?? null);

  if (!currentChannelId || location.pathname === '/study') return false;
  const dmBranch = showDms || location.pathname === '/explore' || location.pathname === '/backspace' || !currentSpaceId;
  if (dmBranch) return activeDmCallChannelId === currentChannelId;
  return channelType === 'voice' && currentVoiceChannelId === currentChannelId;
}

const isNarrowWindow = () => window.innerWidth < VOICE_FOCUS_AUTO_MAX_WIDTH;

/**
 * One window listener for the whole app. Crossing the threshold clears the
 * manual choice here, once, rather than in each component using the hook: a
 * per-component effect would also clear it whenever one of them remounted.
 */
const narrowListeners = new Set<(narrow: boolean) => void>();
let lastNarrow: boolean | null = null;
function onWindowResize() {
  const narrow = isNarrowWindow();
  if (narrow === lastNarrow) return;
  lastNarrow = narrow;
  useVoiceViewStore.getState().setFocusManual(null);
  narrowListeners.forEach((listener) => listener(narrow));
}

function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(isNarrowWindow);
  useEffect(() => {
    if (narrowListeners.size === 0) {
      lastNarrow = isNarrowWindow();
      window.addEventListener('resize', onWindowResize);
    }
    narrowListeners.add(setNarrow);
    setNarrow(isNarrowWindow());
    return () => {
      narrowListeners.delete(setNarrow);
      if (narrowListeners.size === 0) window.removeEventListener('resize', onWindowResize);
    };
  }, []);
  return narrow;
}

/**
 * Focus mode: the space/channel column and the member list step aside so the
 * call stage gets the whole window. It engages by itself in a narrow window
 * (a snapped half screen) and can be forced either way by the user; crossing
 * the width threshold hands control back to the automatic rule.
 */
export function useVoiceFocusMode(): { active: boolean; focused: boolean; toggle: () => void } {
  const stageVisible = useCallStageVisible();
  const narrow = useNarrowWindow();
  const focusAuto = useVoiceViewStore((s) => s.focusAuto);
  const focusManual = useVoiceViewStore((s) => s.focusManual);
  const setFocusManual = useVoiceViewStore((s) => s.setFocusManual);

  const focused = resolveVoiceFocus(focusManual, focusAuto, narrow ? 0 : VOICE_FOCUS_AUTO_MAX_WIDTH);
  const toggle = useCallback(() => setFocusManual(!focused), [focused, setFocusManual]);

  return { active: stageVisible && focused, focused, toggle };
}
