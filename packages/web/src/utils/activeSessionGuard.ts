import { hasVoiceSession, useVoiceStore } from '../stores/voiceStore';
import { useWatchPartyStore } from '../stores/watchPartyStore';
import { isRecordingActive, useRecordingStore } from '../stores/recordingStore';
import { useTransferStore, type Transfer } from '../stores/transferStore';

/**
 * True when any upload or download in the transfer store is actively running
 * or queued. Reloading the page would drop in-memory File references and abort
 * in-flight transfers.
 */
export function hasActiveTransfer(transfers: ReadonlyMap<string, Pick<Transfer, 'state'>>): boolean {
  for (const transfer of transfers.values()) {
    if (transfer.state === 'active' || transfer.state === 'queued') {
      return true;
    }
  }
  return false;
}

/**
 * Imperative snapshot of whether this tab is performing an activity that a
 * page reload or desktop restart would disrupt:
 * - live/connecting/reconnecting voice channel or ringing/active DM call
 * - active or pending Watch Party session
 * - active or saving screen/call recording
 * - active or queued file upload/download
 */
export function hasProtectedActivity(): boolean {
  if (hasVoiceSession(useVoiceStore.getState())) return true;
  const wp = useWatchPartyStore.getState();
  if (wp.current !== null || wp.pendingStart !== null || wp.pendingQueueAdd !== null) return true;
  if (isRecordingActive()) return true;
  if (hasActiveTransfer(useTransferStore.getState().transfers)) return true;
  return false;
}

/**
 * Reactive hook mirroring `hasProtectedActivity()`. Uses primitive boolean
 * selectors so Zustand only re-renders when a busy boundary actually flips.
 */
export function useHasProtectedActivity(): boolean {
  const inVoice = useVoiceStore(hasVoiceSession);
  const inWatchParty = useWatchPartyStore(
    (s) => s.current !== null || s.pendingStart !== null || s.pendingQueueAdd !== null,
  );
  const inRecording = useRecordingStore(
    (s) => s.phase === 'starting' || s.phase === 'recording' || s.phase === 'saving',
  );
  const inTransfer = useTransferStore((s) => hasActiveTransfer(s.transfers));

  return inVoice || inWatchParty || inRecording || inTransfer;
}
