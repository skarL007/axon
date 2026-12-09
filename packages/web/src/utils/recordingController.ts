import { Track } from 'livekit-client';
import i18n from '../i18n';
import { formatters } from '../i18n/formatters';
import { getActiveRoom } from '../hooks/useLiveKit';
import { isElectron } from '../platform/platform';
import { useRecordingStore, isRecordingActive } from '../stores/recordingStore';
import { useUIStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';
import { isCaptureCancellation } from './screenShare';
import {
  HARD_LIMIT_BYTES,
  OPFS_KEEP_MS,
  RecorderError,
  ScreenRecorder,
  SOFT_LIMIT_BYTES,
  cleanStaleRecordings,
  downloadRecording,
  getRecordingSupport,
  removeRecordingFile,
  type RecordingResult,
  type RecordingSource,
} from './screenRecorder';

/**
 * Orchestrates one screen recording: starts and stops the engine, mirrors its
 * progress into recordingStore, enforces the size limits and hands the file to
 * the browser. Client only — no request leaves the device.
 */

let recorder: ScreenRecorder | null = null;
let softLimitWarned = false;
let hardLimitHit = false;
let stopping: Promise<void> | null = null;
/** One timer per saved take: each removes its own file, so a new take never strands an older one. */
const keepTimers = new Set<number>();
let lastTake: { result: RecordingResult } | null = null;

const toast = (message: string, type: 'info' | 'warning' | 'success', duration?: number) =>
  useUIStore.getState().addToast(message, type, duration);

/** The live screen-share tracks, when this client is sharing right now. */
function liveShareTracks(): { video: MediaStreamTrack | null; audio: MediaStreamTrack | null } | null {
  const room = getActiveRoom();
  if (!room) return null;
  const video = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack ?? null;
  if (!video || video.readyState !== 'live') return null;
  const audio = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track?.mediaStreamTrack ?? null;
  return { video, audio };
}

export interface RecordingAvailability {
  /** The browser can encode video at all. */
  supported: boolean;
  /** The user can pick a screen, window or tab. The desktop app cannot: its picker belongs to the share flow. */
  canPick: boolean;
  /** The user is sharing right now, so that stream can be recorded. */
  canUseShare: boolean;
}

export function getRecordingAvailability(): RecordingAvailability {
  const support = getRecordingSupport();
  const canPick = support.recorder && support.picker && !isElectron();
  const canUseShare = support.recorder && liveShareTracks() !== null;
  return { supported: support.recorder && (support.picker || canUseShare), canPick, canUseShare };
}

function resolveSource(preferred: RecordingSource, availability: RecordingAvailability): RecordingSource | null {
  if (preferred === 'share' && availability.canUseShare) return 'share';
  if (preferred === 'screen' && availability.canPick) return 'screen';
  if (availability.canPick) return 'screen';
  if (availability.canUseShare) return 'share';
  return null;
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
  // Legacy browsers still read returnValue to show the prompt.
  event.returnValue = '';
}

function endGuard(): void {
  window.removeEventListener('beforeunload', onBeforeUnload);
}

/**
 * Clears takes a closed or crashed tab left on disk. Called once when the app
 * loads; a take another tab is still writing is skipped (see screenRecorder).
 */
export function cleanUpLeftoverRecordings(): void {
  void cleanStaleRecordings();
}

/** Starts a take with the saved choices. Must run inside a click (the picker needs the gesture). */
export async function startRecording(): Promise<void> {
  if (isRecordingActive()) return;
  const store = useRecordingStore.getState();
  const availability = getRecordingAvailability();
  const source = resolveSource(store.source, availability);
  if (!source) {
    toast(availability.supported ? i18n.t('voice:recording.toasts.needShare') : i18n.t('voice:recording.toasts.unsupported'), 'warning');
    return;
  }

  store.setPhase('starting');
  softLimitWarned = false;
  hardLimitHit = false;
  void cleanStaleRecordings();

  const next = new ScreenRecorder({
    onProgress: (bytes) => {
      useRecordingStore.getState().setBytes(bytes);
      if (bytes >= HARD_LIMIT_BYTES) {
        // The chunks still in flight after the stop land here too.
        if (hardLimitHit) return;
        hardLimitHit = true;
        toast(i18n.t('voice:recording.toasts.hardLimit', { size: formatters.formatBytes(HARD_LIMIT_BYTES) }), 'warning', 8000);
        void stopRecording();
      } else if (bytes >= SOFT_LIMIT_BYTES && !softLimitWarned) {
        softLimitWarned = true;
        toast(i18n.t('voice:recording.toasts.softLimit', { size: formatters.formatBytes(SOFT_LIMIT_BYTES) }), 'warning', 8000);
      }
    },
    onEnded: () => {
      void stopRecording();
    },
  });
  recorder = next;

  try {
    const info = await next.start({
      source,
      quality: store.quality,
      systemAudio: store.systemAudio,
      microphone: store.microphone,
      micDeviceId: useVoiceStore.getState().inputDeviceId,
      shareTracks: source === 'share' ? (liveShareTracks() ?? undefined) : undefined,
    });
    useRecordingStore.getState().markStarted(Date.now());
    window.addEventListener('beforeunload', onBeforeUnload);
    if (info.missingSystemAudio) toast(i18n.t('voice:recording.toasts.noSystemAudio'), 'warning', 9000);
    if (info.missingMicrophone) toast(i18n.t('voice:recording.toasts.noMicrophone'), 'warning', 9000);
  } catch (err) {
    recorder = null;
    useRecordingStore.getState().reset();
    reportStartFailure(err);
  }
}

function reportStartFailure(err: unknown): void {
  const cause = err instanceof RecorderError ? err.cause ?? err : err;
  if (isCaptureCancellation(cause)) return;
  const code = err instanceof RecorderError ? err.code : 'capture';
  console.warn('[Recording] start failed:', err);
  switch (code) {
    case 'unsupported':
      toast(i18n.t('voice:recording.toasts.unsupported'), 'warning');
      break;
    case 'no-format':
      toast(i18n.t('voice:recording.toasts.noFormat'), 'warning');
      break;
    case 'no-video':
      toast(i18n.t('voice:recording.toasts.needShare'), 'warning');
      break;
    default:
      toast(i18n.t('voice:recording.toasts.startFailed'), 'warning');
  }
}

/** Stops the take and downloads it. Safe to call more than once. */
export function stopRecording(): Promise<void> {
  if (stopping) return stopping;
  const active = recorder;
  if (!active) return Promise.resolve();
  stopping = (async () => {
    useRecordingStore.getState().setPhase('saving');
    endGuard();
    try {
      const result = await active.stop();
      if (result.bytes === 0) {
        toast(i18n.t('voice:recording.toasts.empty'), 'warning');
        if (result.opfsName) await removeRecordingFile(result.opfsName);
        return;
      }
      lastTake = { result };
      downloadRecording(result.blob, result.fileName);
      useUIStore.getState().addToast(
        i18n.t('voice:recording.toasts.saved', { size: formatters.formatBytes(result.bytes) }),
        'success',
        10000,
        { label: i18n.t('voice:recording.toasts.saveAgain'), onClick: saveLastRecordingAgain },
      );
      scheduleKeepCleanup(result);
    } catch (err) {
      console.warn('[Recording] stop failed:', err);
      toast(i18n.t('voice:recording.toasts.saveFailed'), 'warning');
    } finally {
      recorder = null;
      stopping = null;
      useRecordingStore.getState().reset();
    }
  })();
  return stopping;
}

function scheduleKeepCleanup(result: RecordingResult): void {
  const timer = window.setTimeout(() => {
    keepTimers.delete(timer);
    if (lastTake?.result === result) lastTake = null;
    if (result.opfsName) void removeRecordingFile(result.opfsName);
  }, OPFS_KEEP_MS);
  keepTimers.add(timer);
}

function saveLastRecordingAgain(): void {
  if (!lastTake) {
    toast(i18n.t('voice:recording.toasts.gone'), 'info');
    return;
  }
  downloadRecording(lastTake.result.blob, lastTake.result.fileName);
}
