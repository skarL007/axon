import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { useSharedSecondBeat } from '../../hooks/useSharedSecondBeat';
import { useFormatters } from '../../i18n/formatters';
import { useRecordingStore } from '../../stores/recordingStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { getRecordingAvailability, startRecording, stopRecording } from '../../utils/recordingController';
import {
  QUALITY_PRESETS,
  RECORDING_QUALITIES,
  estimateBytesPerMinute,
  type RecordingQuality,
  type RecordingSource,
} from '../../utils/screenRecorder';
import { Toggle } from '../ui/Toggle';

interface RecordingPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
}

const pillBase = 'rec-choice flex-1 px-2.5 py-1.5 rounded-full text-[13px] font-medium transition-colors cursor-pointer select-none text-center disabled:opacity-40 disabled:cursor-not-allowed';
const pillSelected = 'bg-accent-primary text-white';
const pillUnselected = 'bg-surface-elevated text-txt-secondary hover:bg-interactive-hover';

function RecordDot({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`rec-dot inline-block w-2.5 h-2.5 rounded-full bg-accent-rose flex-shrink-0 ${className}`} />;
}

/**
 * The recorder's single surface: pick what to record, the audio and the
 * quality, then start. While a take runs the same popover shows the timer and
 * the stop action. Choices persist (recordingStore).
 */
export function RecordingPopover({ open, onClose, anchorRef }: RecordingPopoverProps) {
  const { t } = useTranslation(['voice', 'common']);
  const { formatBytes, formatDuration } = useFormatters();
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();
  const { style } = useFloatingPosition(anchorRef, popoverRef, { placement: 'top', offset: 12, enabled: open });

  const phase = useRecordingStore((s) => s.phase);
  const source = useRecordingStore((s) => s.source);
  const quality = useRecordingStore((s) => s.quality);
  const systemAudio = useRecordingStore((s) => s.systemAudio);
  const microphone = useRecordingStore((s) => s.microphone);
  const startedAt = useRecordingStore((s) => s.startedAt);
  const bytes = useRecordingStore((s) => s.bytes);
  const setSettings = useRecordingStore((s) => s.setSettings);
  // Re-evaluates the availability when a share starts or stops.
  useVoiceStore((s) => s.isScreenSharing);
  const now = useSharedSecondBeat();

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current && !popoverRef.current.contains(target)) onClose();
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open, onClose, anchorRef]);

  if (!open) return null;

  const availability = getRecordingAvailability();
  const busy = phase !== 'idle';
  const recording = phase === 'recording';
  // The saved choice, bent to what this client can do right now.
  const effectiveSource: RecordingSource = source === 'share' && availability.canUseShare
    ? 'share'
    : availability.canPick
      ? 'screen'
      : availability.canUseShare
        ? 'share'
        : source;
  const canStart = availability.supported && (effectiveSource === 'screen' ? availability.canPick : availability.canUseShare);
  const withAudio = systemAudio || microphone;
  const preset = QUALITY_PRESETS[quality];
  const elapsedSeconds = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;

  const sourceLabels: Record<RecordingSource, string> = {
    screen: t('voice:recording.source.screen'),
    share: t('voice:recording.source.share'),
  };
  const qualityLabels: Record<RecordingQuality, string> = {
    low: t('voice:recording.quality.low'),
    medium: t('voice:recording.quality.medium'),
    high: t('voice:recording.quality.high'),
  };

  const handleStart = () => {
    setSettings({ source: effectiveSource });
    void startRecording();
    onClose();
  };

  return createPortal(
    <div
      ref={popoverRef}
      style={style}
      role="dialog"
      aria-label={t('voice:recording.title')}
      className="w-[280px] glass rounded-lg overflow-hidden"
    >
      <div className="px-3 py-2 border-b border-border-hard flex items-center gap-2">
        {recording && <RecordDot className="animate-pulse motion-reduce:animate-none" />}
        <div className="text-[14px] font-bold text-txt-primary">
          {recording ? t('voice:recording.live') : t('voice:recording.title')}
        </div>
      </div>

      {!availability.supported ? (
        <div className="px-3 py-4 text-[13px] text-txt-secondary">{t('voice:recording.unsupported')}</div>
      ) : busy ? (
        <div className="px-3 py-4 flex flex-col items-center gap-1">
          <div className="text-[28px] font-semibold tabular-nums text-txt-primary" data-testid="recording-elapsed">
            {formatDuration(elapsedSeconds)}
          </div>
          <div className="text-[12px] text-txt-tertiary">{t('voice:recording.indicator.size', { size: formatBytes(bytes) })}</div>
        </div>
      ) : (
        <div className="px-3 py-3 flex flex-col gap-3">
          <div>
            <div className="label-caps text-txt-tertiary mb-1.5">{t('voice:recording.source.label')}</div>
            <div className="flex gap-1.5" role="radiogroup" aria-label={t('voice:recording.source.label')}>
              {(['screen', 'share'] as const).map((value) => {
                const disabled = value === 'screen' ? !availability.canPick : !availability.canUseShare;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={effectiveSource === value}
                    disabled={disabled}
                    onClick={() => setSettings({ source: value })}
                    className={`${pillBase} ${effectiveSource === value ? pillSelected : pillUnselected}`}
                  >
                    {sourceLabels[value]}
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 text-[11px] text-txt-tertiary">
              {effectiveSource === 'share'
                ? availability.canUseShare ? t('voice:recording.source.shareHint') : t('voice:recording.source.needShare')
                : t('voice:recording.source.pickHint')}
            </div>
          </div>

          <div>
            <div className="label-caps text-txt-tertiary mb-1.5">{t('voice:recording.quality.label')}</div>
            <div className="flex gap-1.5" role="radiogroup" aria-label={t('voice:recording.quality.label')}>
              {RECORDING_QUALITIES.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={quality === value}
                  onClick={() => setSettings({ quality: value })}
                  className={`${pillBase} ${quality === value ? pillSelected : pillUnselected}`}
                >
                  {qualityLabels[value]}
                </button>
              ))}
            </div>
            <div className="mt-1.5 text-[11px] text-txt-tertiary tabular-nums" data-testid="recording-quality-detail">
              {t('voice:recording.quality.detail', {
                height: preset.height,
                fps: preset.fps,
                size: formatBytes(estimateBytesPerMinute(quality, withAudio)),
              })}
            </div>
          </div>

          <div>
            <div className="label-caps text-txt-tertiary mb-1.5">{t('voice:recording.audio.label')}</div>
            <div className="flex flex-col gap-2">
              <label className="flex items-center justify-between gap-3 text-[13px] text-txt-primary">
                <span>{t('voice:recording.audio.system')}</span>
                <Toggle enabled={systemAudio} onChange={(v) => setSettings({ systemAudio: v })} ariaLabel={t('voice:recording.audio.system')} />
              </label>
              <label className="flex items-center justify-between gap-3 text-[13px] text-txt-primary">
                <span>{t('voice:recording.audio.microphone')}</span>
                <Toggle enabled={microphone} onChange={(v) => setSettings({ microphone: v })} ariaLabel={t('voice:recording.audio.microphone')} />
              </label>
            </div>
          </div>
        </div>
      )}

      {availability.supported && (
        <div className="px-3 pb-3 pt-1 flex flex-col gap-2">
          {recording || phase === 'saving' ? (
            <button
              type="button"
              onClick={() => void stopRecording()}
              disabled={phase === 'saving'}
              className="rec-stop w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-accent-rose hover:bg-accent-rose/80 text-white text-[13px] font-semibold transition-colors disabled:opacity-60"
            >
              <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-sm bg-white" />
              {phase === 'saving' ? t('voice:recording.saving') : t('voice:recording.stop')}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStart}
              disabled={!canStart || busy}
              className="btn-primary w-full px-3 py-2 text-[13px]"
            >
              <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-full bg-white" />
              {phase === 'starting' ? t('voice:recording.starting') : t('voice:recording.start')}
            </button>
          )}
          <div className="text-[11px] text-txt-tertiary text-center">{t('voice:recording.privacy')}</div>
        </div>
      )}
    </div>,
    portalContainer,
  );
}
