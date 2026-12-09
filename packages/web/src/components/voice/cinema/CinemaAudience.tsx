import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useVoiceStore } from '../../../stores/voiceStore';
import { useCinemaStore, type CinemaAudiencePosition } from '../../../stores/cinemaStore';
import { useVoiceParticipantMeta } from '../../../hooks/useVoiceParticipantMeta';
import type { ParticipantInfo } from '../../../hooks/useLiveKit';
import type { CinemaAudience } from '../../../utils/cinemaAudience';

/**
 * One seat in the audience: a participant's live camera in a small rounded
 * tile. The track is attached with LiveKit's `track.attach()`, which
 * registers the element with the room's adaptive-stream observer
 * (`adaptiveStream: true` in useLiveKit): the SFU picks the simulcast layer
 * that fits the painted size, so these small tiles pull the low layer, and a
 * hidden strip pauses the track. That is the same path `VoiceUser` uses, so
 * no separate bandwidth logic exists for the strip.
 */
function AudienceSeat({ participant, position }: { participant: ParticipantInfo; position: CinemaAudiencePosition }) {
  const { t } = useTranslation('voice');
  const videoRef = useRef<HTMLVideoElement>(null);
  const isSpeaking = useVoiceStore((s) => s.speakingParticipantIds.has(participant.identity));
  const { displayName } = useVoiceParticipantMeta(participant);
  const name = participant.isLocal ? t('cinema.audience.you', { name: displayName }) : displayName;

  useEffect(() => {
    const videoEl = videoRef.current;
    const track = participant.lkVideoTrack;
    if (!videoEl || !track) return;
    track.attach(videoEl);
    return () => {
      track.detach(videoEl);
    };
  }, [participant.lkVideoTrack]);

  return (
    <div
      data-testid="cinema-audience-seat"
      data-speaking={isSpeaking ? '' : undefined}
      title={name}
      className={`cinema-audience-seat group/seat relative flex-shrink-0 overflow-hidden rounded-xl bg-surface-channel transition-[box-shadow,opacity] duration-200 ${
        position === 'bottom' ? 'h-full aspect-[4/3]' : 'w-full aspect-[4/3]'
      } ${isSpeaking ? 'speaking-ring' : 'ring-1 ring-beam/[0.07]'}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`h-full w-full object-cover ${participant.isLocal ? '-scale-x-100' : ''}`}
      />
      <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-1.5 pb-1 pt-3 text-[10px] font-medium text-txt-primary opacity-0 transition-opacity group-hover/seat:opacity-100 group-focus-within/seat:opacity-100 [@media(hover:none)]:opacity-100">
        {name}
      </span>
    </div>
  );
}

/**
 * The audience strip: everyone with a camera on, beside the stage (below it
 * or to its right), and a chip counting the rest. In dark room it dims with
 * the room but stays readable, and a seat lights up fully while its
 * participant speaks (`.cinema-audience` rules in globals.css).
 */
export function CinemaAudienceStrip({ audience, position }: { audience: CinemaAudience; position: CinemaAudiencePosition }) {
  const { t } = useTranslation('voice');
  return (
    <div
      role="group"
      aria-label={t('cinema.audience.label')}
      onClick={(e) => e.stopPropagation()}
      className={`cinema-audience flex flex-shrink-0 gap-2 no-scrollbar ${
        position === 'bottom'
          ? 'h-[84px] w-full flex-row items-center justify-center overflow-x-auto px-2 pt-2'
          : 'w-[132px] h-full flex-col items-stretch justify-center overflow-y-auto py-2 pl-2'
      }`}
    >
      {audience.onCamera.map((participant) => (
        <AudienceSeat key={participant.identity} participant={participant} position={position} />
      ))}
      {audience.offCameraCount > 0 && (
        <span
          className={`cinema-audience-seat glass-pill flex flex-shrink-0 items-center justify-center rounded-full px-2.5 py-1 text-[11px] font-medium text-txt-secondary ${
            position === 'right' ? 'self-center' : ''
          }`}
          title={t('cinema.audience.cameraOff', { count: audience.offCameraCount })}
        >
          {t('cinema.audience.more', { count: audience.offCameraCount })}
        </span>
      )}
    </div>
  );
}

/**
 * Show or hide the audience strip, and move it between the bottom and the
 * right of the stage. Both choices persist locally (`cinemaStore`).
 */
export function CinemaAudienceControls({ buttonClassName }: { buttonClassName: string }) {
  const { t } = useTranslation('voice');
  const visible = useCinemaStore((s) => s.audienceVisible);
  const position = useCinemaStore((s) => s.audiencePosition);
  const toggleAudience = useCinemaStore((s) => s.toggleAudience);
  const setAudiencePosition = useCinemaStore((s) => s.setAudiencePosition);
  const toggleLabel = visible ? t('cinema.audience.hide') : t('cinema.audience.show');
  const moveLabel = position === 'bottom' ? t('cinema.audience.moveRight') : t('cinema.audience.moveBottom');

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          toggleAudience();
        }}
        aria-pressed={visible}
        aria-label={toggleLabel}
        title={toggleLabel}
        className={`${buttonClassName} ${visible ? 'control-btn-on' : ''}`}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z" />
        </svg>
      </button>
      {visible && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setAudiencePosition(position === 'bottom' ? 'right' : 'bottom');
          }}
          aria-label={moveLabel}
          title={moveLabel}
          className={buttonClassName}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            {position === 'bottom'
              ? <path d="M3 5h12v14H3V5zm14 0h4v14h-4V5z" />
              : <path d="M3 3h18v12H3V3zm0 14h18v4H3v-4z" />}
          </svg>
        </button>
      )}
    </>
  );
}
