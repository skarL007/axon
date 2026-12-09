import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { useSharedSecondBeat } from '../../hooks/useSharedSecondBeat';
import { useFormatters } from '../../i18n/formatters';
import { useRecordingStore } from '../../stores/recordingStore';
import { cleanUpLeftoverRecordings, stopRecording } from '../../utils/recordingController';

/**
 * The "you are recording" pill. Mounted once at the app root so it stays up on
 * every page, not only inside the call, and sits where nobody can miss it.
 * Mounting also clears takes a closed tab left in the browser's storage.
 */
export function RecordingIndicator() {
  useEffect(() => {
    cleanUpLeftoverRecordings();
  }, []);

  const { t } = useTranslation(['voice']);
  const { formatBytes, formatDuration } = useFormatters();
  const phase = useRecordingStore((s) => s.phase);
  const startedAt = useRecordingStore((s) => s.startedAt);
  const bytes = useRecordingStore((s) => s.bytes);
  const now = useSharedSecondBeat();
  const portalContainer = usePortalContainer();

  if (phase !== 'recording' && phase !== 'saving') return null;

  const elapsed = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const saving = phase === 'saving';

  return createPortal(
    <div
      role="status"
      aria-live="off"
      data-testid="recording-indicator"
      className="glass-pill rec-live fixed left-1/2 -translate-x-1/2 flex items-center gap-2.5 rounded-full pl-3 pr-1.5 py-1.5 pointer-events-auto"
      style={{ top: 'calc(var(--titlebar-inset, 0px) + 12px)', zIndex: 250 }}
    >
      <span aria-hidden="true" className="rec-dot w-2.5 h-2.5 rounded-full bg-accent-rose animate-pulse motion-reduce:animate-none" />
      <span className="text-[12px] font-bold tracking-wider text-accent-rose">{t('voice:recording.indicator.rec')}</span>
      <span className="rec-live-time text-[13px] font-medium tabular-nums text-txt-primary" data-testid="recording-indicator-time">
        {formatDuration(elapsed)}
      </span>
      <span className="text-[12px] tabular-nums text-txt-tertiary">{formatBytes(bytes)}</span>
      <button
        type="button"
        onClick={() => void stopRecording()}
        disabled={saving}
        title={t('voice:recording.indicator.stop')}
        aria-label={t('voice:recording.indicator.stop')}
        className="w-7 h-7 rounded-full flex items-center justify-center bg-accent-rose hover:bg-accent-rose/80 transition-colors disabled:opacity-50"
      >
        <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-white" />
      </button>
    </div>,
    portalContainer,
  );
}
