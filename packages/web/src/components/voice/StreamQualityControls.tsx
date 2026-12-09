import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useVoiceStore } from '../../stores/voiceStore';
import type { ScreenShareConfig, ScreenShareAudioState, ScreenShareDegradation } from '../../stores/voiceStore';
import { buildScreenShareOptions, effectiveScreenShareConfig, screenShareNetwork, stopScreenShare } from '../../utils/screenShare';
import { getActiveRoom } from '../../hooks/useLiveKit';
import { openScreenShareSetup, useScreenShareSetupStore } from '../../stores/screenShareSetupStore';
import { signalNote, type SignalNote } from '../../utils/screenShareSignal';
import { DEFAULT_STREAMING_LIMITS } from '../../stores/settingsStore';
import { useStreamHostLimits } from '../../utils/streamHostLimits';
import { hostOf } from '../../utils/identity';
import { Toggle } from '../ui/Toggle';
import { isElectron } from '../../platform/platform';
import { browserCanCaptureDisplayAudio } from '../../utils/systemAudioLoopback';
import { RESOLUTION_LABELS, BITRATE_MATRIX_KBPS } from '@backspace/shared/src/constants';
import i18n from '../../i18n';
import { formatters } from '../../i18n/formatters';

/**
 * The stream quality controls (resolution, frame rate, content mode, codec,
 * bitrate, system audio) bound to voiceStore.screenShareConfig.
 *
 * Shared by the two places a user tunes a stream: ScreenShareSetup before it
 * starts, and ScreenShareSettingsPopover while it is live. Presentation-only:
 * the pills show the effective config (`effectiveScreenShareConfig`, the saved
 * choice fitted to the limits of the instance hosting the call, see
 * `utils/streamHostLimits.ts`), and only a click saves. The limits never write
 * into the saved config, so a strict host does not lower it for later streams.
 */

const MODES: { value: ScreenShareConfig['mode']; labelKey: 'voice:streamSettings.mode.gaming' | 'voice:streamSettings.mode.text' }[] = [
  { value: 'gaming', labelKey: 'voice:streamSettings.mode.gaming' },
  { value: 'text', labelKey: 'voice:streamSettings.mode.text' },
];

const CODEC_OPTIONS = [
  { value: 'vp9' as const, labelKey: 'voice:streamSettings.codecOption.vp9' as const },
  { value: 'av1' as const, labelKey: 'voice:streamSettings.codecOption.av1' as const },
  { value: 'h264' as const, labelKey: 'voice:streamSettings.codecOption.h264' as const },
];

const DEGRADATION_OPTIONS: { value: ScreenShareDegradation; labelKey: `voice:streamSettings.degradationOption.${ScreenShareDegradation}` }[] = [
  { value: 'auto', labelKey: 'voice:streamSettings.degradationOption.auto' },
  { value: 'sharpness', labelKey: 'voice:streamSettings.degradationOption.sharpness' },
  { value: 'fluidity', labelKey: 'voice:streamSettings.degradationOption.fluidity' },
  { value: 'balanced', labelKey: 'voice:streamSettings.degradationOption.balanced' },
];

/** The 4K row of the bitrate matrix this host applies, at the frame rate nearest `fps`. */
function uhdTargetKbps(fps: number, overrides: Record<string, number> | null): number {
  const row = BITRATE_MATRIX_KBPS[2160]!;
  const rates = Object.keys(row).map(Number);
  const nearestFps = rates.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
  return overrides?.[`2160_${nearestFps}`] ?? row[nearestFps]!;
}

/** Whole Mbps when the value is round, otherwise one decimal; the number goes through the locale. */
export function formatBitrate(bps: number): string {
  const mbps = bps % 1_000_000 === 0 ? bps / 1_000_000 : Math.round(bps / 100_000) / 10;
  return i18n.t('common:units.mbps', { value: formatters.formatNumber(mbps) });
}

export function formatDegradation(pref: RTCDegradationPreference): string {
  switch (pref) {
    case 'maintain-resolution': return i18n.t('voice:streamSettings.degradation.maintainResolution');
    case 'maintain-framerate': return i18n.t('voice:streamSettings.degradation.maintainFramerate');
    case 'balanced': return i18n.t('voice:streamSettings.degradation.balanced');
    default: return pref;
  }
}

export function formatKbps(kbps: number): string {
  if (kbps >= 1000) {
    const mbps = kbps % 1000 === 0 ? kbps / 1000 : Math.round(kbps / 100) / 10;
    return i18n.t('common:units.mbps', { value: formatters.formatNumber(mbps) });
  }
  return i18n.t('common:units.kbps', { value: formatters.formatNumber(kbps) });
}

/**
 * "Limits set by <host>" under the Stream Settings title, when the call is
 * hosted by an instance other than home. Nothing at home, and nothing when
 * the host is unknown (a relayed DM token), where the defaults apply.
 */
export function StreamHostSubtitle({ className = '' }: { className?: string }) {
  const { t } = useTranslation(['voice']);
  const { origin } = useStreamHostLimits();
  if (!origin) return null;
  return (
    <div className={`text-[11px] text-txt-tertiary break-all ${className}`}>
      {t('voice:streamSettings.hostLimits', { host: hostOf(origin) })}
    </div>
  );
}

/** "4 Mbps · balanced" — the computed outcome of the current config. */
export function StreamSummary({ className = '' }: { className?: string }) {
  const { t } = useTranslation(['voice', 'common']);
  const config = useVoiceStore((s) => s.screenShareConfig);
  const result = buildScreenShareOptions(config);
  return (
    <span className={`text-[12px] text-txt-tertiary ${className}`}>
      {t('voice:streamSettings.summary', {
        bitrate: formatBitrate(result.publish.videoEncoding.maxBitrate),
        degradation: formatDegradation(result.overdrive.degradationPreference),
      })}
    </span>
  );
}

/**
 * What the System Audio switch shows and allows.
 *
 * Before a share it is the preference, read when the capture is taken. While
 * a share is live it is what the share sends (`screenShareAudio`): the
 * preference can be on while nothing goes out (a browser capture without
 * audio), and a switch reading "on" there would be claiming audio viewers do
 * not get. Turning it off always works; turning it on is offered only where
 * `syncScreenShareAudio` can act on it.
 */
export function systemAudioSwitch(
  isScreenSharing: boolean,
  liveAudio: ScreenShareAudioState | null,
  preference: boolean,
): { checked: boolean; disabled: boolean; cannotAddLive: boolean; adding: boolean } {
  const idle = { cannotAddLive: false, adding: false };
  if (!isScreenSharing || liveAudio === null) return { checked: preference, disabled: false, ...idle };
  switch (liveAudio) {
    case 'published': return { checked: true, disabled: false, ...idle };
    case 'acquiring': return { checked: true, disabled: true, cannotAddLive: false, adding: true };
    case 'held':
    case 'acquirable': return { checked: false, disabled: false, ...idle };
    case 'unavailable': return { checked: false, disabled: true, cannotAddLive: true, adding: false };
  }
}

const pillBase = 'px-2.5 py-1.5 rounded-full text-[13px] font-medium transition-colors cursor-pointer select-none text-center';
const pillSelected = 'bg-accent-primary text-white';
const pillUnselected = 'bg-surface-elevated text-txt-secondary hover:bg-interactive-hover';

/**
 * Tells the streamer whether the sound they publish really carries signal
 * (utils/screenShareSignal.ts), and when it does not, why and what to do.
 * Presentational: the caller decides when a share with audio is live.
 */
export function ScreenShareSignalNote({
  note,
  canShareTab,
  onShareTab,
}: {
  note: SignalNote;
  /** The browser can capture a tab's sound, so the way out can be offered here. */
  canShareTab: boolean;
  onShareTab: () => void;
}) {
  const { t } = useTranslation(['voice', 'common']);
  const silent = note.key === 'silentSurround' || note.key === 'silentQuiet';
  return (
    <div
      data-testid="screen-share-signal"
      role="status"
      className={`text-[10px] mt-0.5 ${silent ? 'text-accent-amber' : 'text-txt-tertiary'}`}
    >
      {note.key === 'capturing' && t('voice:streamSettings.signal.capturing')}
      {note.key === 'signal' && t('voice:streamSettings.signal.signal')}
      {note.key === 'silentQuiet' && t('voice:streamSettings.signal.silentQuiet', { seconds: note.seconds })}
      {note.key === 'silentSurround' && t('voice:streamSettings.signal.silentSurround', { seconds: note.seconds, channels: note.channels })}
      {note.key === 'silentSurround' && canShareTab && (
        <button
          type="button"
          onClick={onShareTab}
          className="mt-1.5 flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-accent-primary/20 text-accent-primary hover:bg-accent-primary/30 transition-colors"
        >
          {t('voice:streamSettings.signal.shareTab')}
        </button>
      )}
    </div>
  );
}

export function StreamQualityControls() {
  const { t } = useTranslation(['voice', 'common']);
  const config = useVoiceStore((s) => s.screenShareConfig);
  const setConfig = useVoiceStore((s) => s.setScreenShareConfig);
  const { origin: hostOrigin, limits } = useStreamHostLimits();
  const electronPlatform = isElectron() ? window.backspace?.platform : null;
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const liveAudio = useVoiceStore((s) => s.screenShareAudio);
  const audioSwitch = systemAudioSwitch(isScreenSharing, liveAudio, config.shareAudio);
  const signal = useVoiceStore((s) => s.screenShareSignal);
  const outputChannels = useVoiceStore((s) => s.screenShareAudioOutputChannels);
  const note = isScreenSharing && liveAudio === 'published'
    ? signalNote(signal, { outputChannels, desktop: isElectron() })
    : null;
  // A browser that cannot return audio from getDisplayMedia (capability, not user agent): say so up front instead of failing after the pick.
  const audioCapable = isElectron() || browserCanCaptureDisplayAudio();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const network = screenShareNetwork(config);

  // Unknown limits (not yet fetched, or a host that cannot be asked) show the
  // same defaults the stream itself falls back to.
  const hostLimits = limits ?? DEFAULT_STREAMING_LIMITS;
  const effective = effectiveScreenShareConfig(config, hostLimits);

  const RESOLUTIONS = hostLimits.allowedResolutions.map((r) => ({
    value: r as ScreenShareConfig['height'],
    label: RESOLUTION_LABELS[r as keyof typeof RESOLUTION_LABELS] ?? `${r}p`,
  }));
  const FRAME_RATES = hostLimits.allowedFramerates.map((f) => ({
    value: f as ScreenShareConfig['fps'],
    label: `${f}`,
  }));

  const result = buildScreenShareOptions(config);
  // What Auto resolves to right now, in kbps; also the slider's starting point when switching to Custom
  const autoKbps = Math.round(result.publish.videoEncoding.maxBitrate / 1000);
  const uhdKbps = effective.height === 2160 ? uhdTargetKbps(effective.fps, hostLimits.bitrateMatrixOverrides) : null;

  return (
    <div className="flex flex-col gap-3">
      {/* Resolution */}
      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('voice:streamSettings.resolution')}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {RESOLUTIONS.map((r) => (
            <button
              key={String(r.value)}
              onClick={() => setConfig({ height: r.value })}
              aria-pressed={effective.height === r.value}
              className={`${pillBase} ${effective.height === r.value ? pillSelected : pillUnselected}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Frame Rate */}
      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('voice:streamSettings.frameRate')}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {FRAME_RATES.map((f) => (
            <button
              key={f.value}
              onClick={() => setConfig({ fps: f.value })}
              aria-pressed={effective.fps === f.value}
              className={`${pillBase} ${effective.fps === f.value ? pillSelected : pillUnselected}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {uhdKbps != null && (
          <div className="text-[10px] text-txt-tertiary mt-1.5">
            {t('voice:streamSettings.uhdHint', { fps: effective.fps, bitrate: formatKbps(uhdKbps) })}
            {hostLimits.maxBitrateKbps < uhdKbps && (
              <div className="text-accent-amber/80 mt-0.5">
                {t('voice:streamSettings.uhdCapped', { cap: formatKbps(hostLimits.maxBitrateKbps), bitrate: formatKbps(uhdKbps) })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Content Mode */}
      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('voice:streamSettings.contentMode')}
        </div>
        <div className="flex gap-1.5">
          {MODES.map((m) => (
            <button
              key={m.value}
              onClick={() => setConfig({ mode: m.value })}
              aria-pressed={config.mode === m.value}
              className={`${pillBase} ${config.mode === m.value ? pillSelected : pillUnselected}`}
            >
              {t(m.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Codec */}
      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('voice:streamSettings.codec')}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {CODEC_OPTIONS.map((c) => {
            const isSelected = config.codec === c.value;
            return (
              <button
                key={c.value}
                onClick={() => setConfig({ codec: c.value })}
                aria-pressed={isSelected}
                className={`${pillBase} ${isSelected ? pillSelected : pillUnselected}`}
              >
                {t(c.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bitrate — Auto | Custom pills like every other row; the slider only exists in Custom */}
      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('voice:streamSettings.bitrate')}
        </div>
        {hostLimits.allowCustomBitrate ? (
          <>
            <div className="flex gap-1.5">
              <button
                onClick={() => setConfig({ customBitrateKbps: null })}
                aria-pressed={effective.customBitrateKbps == null}
                className={`${pillBase} ${effective.customBitrateKbps == null ? pillSelected : pillUnselected}`}
              >
                {t('voice:streamSettings.auto')}
              </button>
              <button
                onClick={() => {
                  // Start the slider where Auto currently sits so switching changes nothing yet
                  if (effective.customBitrateKbps == null) setConfig({ customBitrateKbps: autoKbps });
                }}
                aria-pressed={effective.customBitrateKbps != null}
                className={`${pillBase} ${effective.customBitrateKbps != null ? pillSelected : pillUnselected}`}
              >
                {t('voice:streamSettings.custom')}
              </button>
            </div>
            {effective.customBitrateKbps != null && (
              <div className="flex items-center gap-2 mt-2">
                <input
                  type="range"
                  min={hostLimits.minBitrateKbps}
                  max={hostLimits.maxBitrateKbps}
                  step={hostLimits.bitrateStepKbps}
                  value={effective.customBitrateKbps}
                  onChange={(e) => setConfig({ customBitrateKbps: Number(e.target.value) })}
                  className="flex-1 min-w-0 h-1.5 accent-accent-primary cursor-pointer appearance-none bg-interactive-muted rounded-full
                    [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5
                    [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-md
                    [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-0
                    [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:rounded-full
                    [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:cursor-pointer"
                />
                <span className="text-[12px] font-medium text-txt-primary min-w-[64px] flex-shrink-0 text-right">
                  {formatKbps(effective.customBitrateKbps)}
                </span>
              </div>
            )}
          </>
        ) : (
          <div>
            <div className="text-[12px] text-txt-secondary font-medium">
              {formatKbps(autoKbps)}
            </div>
            <div className="text-[10px] text-txt-tertiary mt-0.5">
              {hostOrigin
                ? t('voice:streamSettings.customBitrateDisabledByHost', { host: hostOf(hostOrigin) })
                : t('voice:streamSettings.customBitrateDisabled')}
            </div>
          </div>
        )}
      </div>

      {/* Advanced network: collapsed by default; every option applies to the running share */}
      <div>
        <button
          type="button"
          onClick={() => setAdvancedOpen((open) => !open)}
          aria-expanded={advancedOpen}
          className="flex w-full items-center justify-between label-caps text-txt-tertiary hover:text-txt-secondary transition-colors cursor-pointer"
        >
          <span>{t('voice:streamSettings.advanced')}</span>
          <svg
            width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
            className={`transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
          >
            <path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
          </svg>
        </button>
        {advancedOpen && (
          <div className="flex flex-col gap-3 mt-2">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1 pt-1">
                <div className="text-[12px] font-medium text-txt-secondary">
                  {t('voice:streamSettings.layers')}
                </div>
                <div className="text-[10px] text-txt-tertiary mt-0.5">
                  {t('voice:streamSettings.layersHint')}
                </div>
              </div>
              <Toggle
                enabled={network.layers}
                onChange={(enabled) => setConfig({ layers: enabled })}
                ariaLabel={t('voice:streamSettings.layers')}
              />
            </div>

            <div>
              <div className="text-[12px] font-medium text-txt-secondary mb-1.5">
                {t('voice:streamSettings.underLoad')}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {DEGRADATION_OPTIONS.map((d) => (
                  <button
                    key={d.value}
                    onClick={() => setConfig({ degradation: d.value })}
                    aria-pressed={network.degradation === d.value}
                    className={`${pillBase} ${network.degradation === d.value ? pillSelected : pillUnselected}`}
                  >
                    {t(d.labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1 pt-1">
                <div className="text-[12px] font-medium text-txt-secondary">
                  {t('voice:streamSettings.networkPriority')}
                </div>
                <div className="text-[10px] text-txt-tertiary mt-0.5">
                  {t('voice:streamSettings.networkPriorityHint')}
                </div>
              </div>
              <Toggle
                enabled={network.highNetworkPriority}
                onChange={(enabled) => setConfig({ highNetworkPriority: enabled })}
                ariaLabel={t('voice:streamSettings.networkPriority')}
              />
            </div>

            <div className="text-[10px] text-txt-tertiary">
              {t('voice:streamSettings.adaptiveNote')}
            </div>
          </div>
        )}
      </div>

      {/* System Audio */}
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1 pt-1">
            <div className="label-caps text-txt-tertiary">
              {t('voice:streamSettings.systemAudio')}
            </div>
            {!audioCapable && (
              <div className="text-[10px] text-txt-tertiary mt-0.5">
                {t('voice:screenPicker.audioUnsupportedBrowser')}
              </div>
            )}
            {audioSwitch.cannotAddLive && (
              <div className="mt-1">
                <div className="text-[10px] text-txt-tertiary">
                  {t('voice:streamSettings.systemAudioLiveUnavailable')}
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const room = getActiveRoom();
                    if (room) {
                      await stopScreenShare(room);
                    }
                    useVoiceStore.getState().setScreenShareConfig({ shareAudio: true });
                    useScreenShareSetupStore.getState().open();
                  }}
                  className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-accent-primary/20 text-accent-primary hover:bg-accent-primary/30 transition-colors"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
                  </svg>
                  {t('voice:streamSettings.restartWithAudio')}
                </button>
              </div>
            )}
            {audioSwitch.adding && (
              <div className="text-[10px] text-txt-tertiary mt-0.5" role="status">
                {t('voice:streamSettings.systemAudioAdding')}
              </div>
            )}
            {note && (
              <ScreenShareSignalNote
                note={note}
                canShareTab={!isElectron() && browserCanCaptureDisplayAudio()}
                onShareTab={async () => {
                  const room = getActiveRoom();
                  if (room) await stopScreenShare(room);
                  openScreenShareSetup('tab-audio');
                }}
              />
            )}
            {audioSwitch.checked && audioCapable && !audioSwitch.adding && (
              <div className="text-[10px] text-accent-amber/80 mt-0.5">
                {electronPlatform === 'win32'
                  ? t('voice:streamSettings.electronWindowsAudioNote')
                  : electronPlatform === 'darwin'
                    ? t('voice:streamSettings.electronMacAudioNote')
                    : electronPlatform === 'linux'
                      ? t('voice:streamSettings.electronLinuxAudioNote')
                      : t('voice:streamSettings.chromeEchoNote')}
              </div>
            )}
          </div>
          <Toggle
            enabled={audioSwitch.checked && audioCapable}
            disabled={audioSwitch.disabled || !audioCapable}
            onChange={(enabled) => setConfig({ shareAudio: enabled })}
            ariaLabel={t('voice:streamSettings.systemAudio')}
          />
        </div>
      </div>
    </div>
  );
}
