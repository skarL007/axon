import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { changeRadio } from '../../study/studyRadioSync';
import { youtubeVideoId } from '@backspace/shared/src/watchParty';
import { RADIO_STATIONS, useStudyStore, type RadioStationId } from '../../stores/studyStore';
import { Toggle } from '../ui/Toggle';

const STATION_EMOJI: Record<Exclude<RadioStationId, 'custom'>, string> = {
  lofiGirl: '📚',
  studyWithMe: '🍅',
  jazz: '🎷',
  piano: '🎹',
  asian: '⛩️',
  rainy: '☔',
  lofiSleep: '💤',
  synthwave: '🌌',
};

/** A YouTube video id from a pasted link (or a bare 11-character id), or null. */
function parseYouTubeLink(raw: string): string | null {
  const value = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
  try {
    return youtubeVideoId(new URL(value.startsWith('http') ? value : `https://${value}`));
  } catch {
    return null;
  }
}

/** Picks the station, the volume and whether talk in a call lowers the music. */
export function StudyRadioCard() {
  const { t } = useTranslation('study');
  const radio = useStudyStore((s) => s.radio);
  const setRadio = useStudyStore((s) => s.setRadio);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState(false);

  const choose = (station: RadioStationId) => changeRadio({ station, playing: true });

  return (
    <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05] p-5" aria-labelledby="study-radio-title">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 id="study-radio-title" className="text-base font-semibold text-txt-primary truncate">{t('radio.title')}</h2>
        <button
          type="button"
          onClick={() => changeRadio({ playing: !radio.playing })}
          className={`shrink-0 h-10 px-4 rounded-full text-sm font-semibold transition-colors ${radio.playing ? 'bg-accent-primary text-white' : 'bg-surface-base text-txt-primary hover:bg-interactive-hover'}`}
          aria-pressed={radio.playing}
        >
          {radio.playing ? t('radio.pause') : t('radio.play')}
        </button>
      </div>

      <div role="radiogroup" aria-label={t('radio.stations')} className="space-y-1.5">
        {RADIO_STATIONS.map((station) => {
          const selected = radio.station === station.id;
          return (
            <button
              key={station.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => choose(station.id)}
              className={`w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
                selected ? 'bg-accent-primary/15 ring-1 ring-accent-primary/50' : 'bg-surface-base hover:bg-interactive-hover'
              }`}
            >
              <span className="text-xl" aria-hidden="true">{STATION_EMOJI[station.id]}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-txt-primary truncate">{t(`radio.station.${station.id}`)}</span>
                <span className="block text-[11px] text-txt-tertiary truncate">{t(`radio.stationHint.${station.id}`)}</span>
              </span>
              {selected && radio.playing && (
                <span className="flex items-end gap-0.5 h-4" aria-hidden="true">
                  <span className="w-0.5 h-2 bg-accent-primary animate-pulse" />
                  <span className="w-0.5 h-4 bg-accent-primary animate-pulse [animation-delay:150ms]" />
                  <span className="w-0.5 h-3 bg-accent-primary animate-pulse [animation-delay:300ms]" />
                </span>
              )}
            </button>
          );
        })}
      </div>

      <form
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          const id = parseYouTubeLink(link);
          if (!id) {
            setLinkError(true);
            return;
          }
          setLinkError(false);
          changeRadio({ station: 'custom', customVideoId: id, playing: true });
          setLink('');
        }}
      >
        <label htmlFor="study-radio-link" className="label-caps text-txt-tertiary mb-1.5 block">{t('radio.custom')}</label>
        <div className="flex gap-2">
          <input
            id="study-radio-link"
            value={link}
            onChange={(e) => {
              setLink(e.target.value);
              setLinkError(false);
            }}
            placeholder={t('radio.customPlaceholder')}
            aria-invalid={linkError || undefined}
            aria-describedby={linkError ? 'study-radio-link-error' : undefined}
            className={`input-standard flex-1 min-w-0 rounded-lg px-3 py-2 text-sm ${linkError ? 'ring-2 ring-accent-rose' : ''}`}
          />
          <button type="submit" disabled={!link.trim()} className="btn-primary rounded-lg px-3 text-sm disabled:opacity-40">
            {t('radio.tune')}
          </button>
        </div>
        {linkError && <p id="study-radio-link-error" className="mt-1 text-xs text-accent-rose">{t('radio.invalidLink')}</p>}
        {radio.station === 'custom' && radio.customVideoId && (
          <p className="mt-1 text-[11px] text-txt-tertiary">{t('radio.customActive')}</p>
        )}
      </form>

      <div className="mt-4">
        <div className="flex items-center justify-between mb-1.5">
          <label htmlFor="study-radio-volume" className="text-sm text-txt-primary">{t('radio.volume')}</label>
          <span className="text-xs text-txt-tertiary tabular-nums">{radio.volume}</span>
        </div>
        <input
          id="study-radio-volume"
          type="range"
          min={0}
          max={100}
          value={radio.volume}
          onChange={(e) => setRadio({ volume: Number(e.target.value) })}
          className="w-full accent-accent-primary"
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm text-txt-primary">{t('radio.duck.label')}</div>
          <div className="text-[11px] text-txt-tertiary">{t('radio.duck.description')}</div>
        </div>
        <Toggle enabled={radio.duckInCalls} onChange={(duckInCalls) => setRadio({ duckInCalls })} ariaLabel={t('radio.duck.label')} />
      </div>
      <p className="mt-3 text-[11px] text-txt-tertiary">{t('radio.credit')}</p>
    </section>
  );
}
