import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { VoiceUser } from './VoiceUser';
import { StreamTile } from './StreamTile';
import { StreamAudioControls } from './StreamAudioControls';
import { useVoiceStore } from '../../stores/voiceStore';
import { useWatchPartyStore } from '../../stores/watchPartyStore';
import { useCinemaStore, type CinemaStageKind } from '../../stores/cinemaStore';
import { deriveGridTiles } from '../../hooks/useLiveKit';
import { useGridLayout } from '../../hooks/useGridLayout';
import { CINEMA_REVEAL_IDLE_MS, usePointerReveal, VOICE_CHROME_ATTR } from '../../hooks/usePointerReveal';
import type { ParticipantInfo, GridTile } from '../../hooks/useLiveKit';
import { useTrackStats } from '../../hooks/useTrackStats';
import { EmptyState } from '../ui/EmptyState';
import { WatchPartyStage } from './cinema/WatchPartyStage';
import { CinemaStageFrame } from './cinema/CinemaStageFrame';
import { CinemaReactionBar } from './cinema/CinemaReactions';
import { DarkRoomToggle } from './cinema/DarkRoomToggle';
import { CinemaAudienceControls, CinemaAudienceStrip } from './cinema/CinemaAudience';
import { cinemaAudience, shouldShowCinemaAudience } from '../../utils/cinemaAudience';
import { gridTileAspect, useVoiceViewStore } from '../../stores/voiceViewStore';
import { pickStageTile, useStageSpeaker } from './stageSpeaker';

interface VoiceGridProps {
  participants: ParticipantInfo[];
}

/**
 * The cinema chrome over a focused screen share: the dark room switch and the
 * reaction row. Revealed by pointer movement or a key press and hidden after
 * three seconds, like the watch party controls.
 */
function StreamCinemaStage({
  participant,
  children,
}: {
  participant: ParticipantInfo;
  children: React.ReactNode;
}) {
  const { t } = useTranslation('voice');
  const ref = useRef<HTMLDivElement>(null);
  const revealed = usePointerReveal(ref, true, CINEMA_REVEAL_IDLE_MS, true);
  const [reactionsOpen, setReactionsOpen] = useState(false);

  useEffect(() => {
    if (!revealed) setReactionsOpen(false);
  }, [revealed]);

  return (
    <CinemaStageFrame>
      <div ref={ref} className="relative h-full w-full">
        {children}
        <div
          {...{ [VOICE_CHROME_ATTR]: '' }}
          onClick={(e) => e.stopPropagation()}
          className={`absolute bottom-12 right-3 z-20 flex flex-col items-end gap-2 transition-opacity duration-300 motion-reduce:transition-none focus-within:opacity-100 [@media(hover:none)]:opacity-100 ${
            revealed ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {reactionsOpen && (
            <div className="glass-pill rounded-full px-1.5 py-1">
              <CinemaReactionBar />
            </div>
          )}
          <div className="flex items-center gap-2">
            <StreamAudioControls
              participant={participant}
              showAttenuation
              className="glass-bubble rounded-full px-2 py-1"
            />
            <div className="glass-bubble rounded-full p-1 flex items-center gap-1">
              <button
                type="button"
                onClick={() => setReactionsOpen((open) => !open)}
                aria-expanded={reactionsOpen}
                aria-label={t('cinema.reactions.open')}
                title={t('cinema.reactions.open')}
                className={`control-btn w-9 h-9 ${reactionsOpen ? 'control-btn-open' : ''}`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm-3.5-9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm7 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12 17.5c2.33 0 4.31-1.46 5.11-3.5H6.89c.8 2.04 2.78 3.5 5.11 3.5z" />
                </svg>
              </button>
              <CinemaAudienceControls buttonClassName="control-btn w-9 h-9" />
              <DarkRoomToggle />
            </div>
          </div>
        </div>
      </div>
    </CinemaStageFrame>
  );
}

export function VoiceGrid({ participants }: VoiceGridProps) {
  const { t } = useTranslation(['voice', 'common']);
  const focusedParticipantId = useVoiceStore((s) => s.focusedParticipantId);
  const setFocusedParticipant = useVoiceStore((s) => s.setFocusedParticipant);
  const watchingStreams = useVoiceStore((s) => s.watchingStreams);
  const watchParty = useWatchPartyStore((s) => s.current);
  const setStage = useCinemaStore((s) => s.setStage);
  const audienceVisible = useCinemaStore((s) => s.audienceVisible);
  const audiencePosition = useCinemaStore((s) => s.audiencePosition);
  const unwatchedCameras = useVoiceStore((s) => s.unwatchedCameras);
  const [stripHidden, setStripHidden] = useState(false);
  const layoutMode = useVoiceViewStore((s) => s.layout);
  const videoFit = useVoiceViewStore((s) => s.videoFit);
  const hideNoVideo = useVoiceViewStore((s) => s.hideNoVideo);
  const setHideNoVideo = useVoiceViewStore((s) => s.setHideNoVideo);

  const allTiles = useMemo(() => deriveGridTiles(participants), [participants]);
  // "Video only": tiles of people with neither a camera nor a share give way,
  // so the stage holds only moving pictures. Stream tiles always stay.
  const tiles = useMemo(
    () => (hideNoVideo ? allTiles.filter((tile) => tile.kind === 'stream' || tile.videoTrack !== null) : allTiles),
    [allTiles, hideNoVideo],
  );
  const stageSpeakerIdentity = useStageSpeaker(tiles);
  const shouldCollectStreamStats = tiles.some((tile) =>
    tile.kind === 'stream'
    && (tile.participant.isLocal || watchingStreams.has(tile.participant.userId)),
  );
  // One WebRTC poller feeds every stream tile. Running useTrackStats inside
  // each tile multiplied full PeerConnection scans by the number of streams.
  const streamStats = useTrackStats(shouldCollectStreamStats);

  // Tiles take the shape of the cameras on show (most webcams are 4:3, a
  // phone held upright is 9:16), so filling a tile crops nothing.
  const videoAspects = useVoiceViewStore((s) => s.videoAspects);
  const tileAspect = useMemo(
    () => gridTileAspect(tiles.flatMap((tile) => {
      const aspect = tile.kind === 'user' && tile.videoTrack ? videoAspects.get(tile.participant.identity) : undefined;
      return aspect ? [aspect] : [];
    })),
    [tiles, videoAspects],
  );
  const { cols, tileWidth, tileHeight, ref: gridRef } = useGridLayout(tiles.length, { aspectRatio: tileAspect });

  // Reset strip visibility when focus target changes
  useEffect(() => {
    setStripHidden(false);
  }, [focusedParticipantId]);

  // A watch party takes the stage when it starts (or when this view opens on
  // one): whatever tile was focused gives way to the player.
  const watchPartySessionId = watchParty?.session.sessionId ?? null;
  useEffect(() => {
    if (watchPartySessionId !== null) setFocusedParticipant(null);
  }, [watchPartySessionId, setFocusedParticipant]);

  // Unfocus if the focused stream tile no longer exists
  useEffect(() => {
    const currentStreamKeys = new Set(
      tiles
        .filter(
          (t): t is GridTile & { kind: 'stream' } =>
            t.kind === 'stream' && t.screenTrack?.readyState === 'live',
        )
        .map((t) => t.key),
    );

    if (
      focusedParticipantId &&
      focusedParticipantId.endsWith(':stream') &&
      !currentStreamKeys.has(focusedParticipantId)
    ) {
      setFocusedParticipant(null);
    }
  }, [tiles, focusedParticipantId, setFocusedParticipant]);

  const focusedTile = focusedParticipantId
    ? tiles.find((t) => t.key === focusedParticipantId) ?? null
    : null;

  // What is on the stage decides whether dark room has anything to frame.
  const stageKind: CinemaStageKind | null = focusedTile
    ? (focusedTile.kind === 'stream' ? 'stream' : null)
    : (watchParty ? 'watchParty' : null);
  useEffect(() => {
    setStage(stageKind);
  }, [stageKind, setStage]);
  useEffect(() => () => setStage(null), [setStage]);

  // The audience strip: cameras that are on, beside the stage.
  const audience = useMemo(() => cinemaAudience(participants, unwatchedCameras), [participants, unwatchedCameras]);
  const showAudience = shouldShowCinemaAudience(stageKind !== null, audienceVisible, audience);
  // A camera already in the audience strip is not repeated in the members
  // strip, so its track is attached (and its layer requested) once.
  const audienceIdentities = new Set(showAudience ? audience.onCamera.map((p) => p.identity) : []);
  const withoutAudience = (list: GridTile[]) =>
    list.filter((tile) => !(tile.kind === 'user' && audienceIdentities.has(tile.participant.identity)));

  /** The stage with the audience strip below it or to its right. */
  const renderStageArea = (stage: React.ReactNode) => (
    <div className={`flex-1 min-h-0 min-w-0 flex ${audiencePosition === 'right' ? 'flex-row' : 'flex-col'}`}>
      <div className="flex-1 min-h-0 min-w-0 relative">{stage}</div>
      {showAudience && <CinemaAudienceStrip audience={audience} position={audiencePosition} />}
    </div>
  );

  if (tiles.length === 0 && allTiles.length > 0 && !watchParty) {
    return (
      <div className="flex-1 flex flex-col gap-4 items-center justify-center">
        <EmptyState
          icon={(
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
              <path d="M21 6.5l-4 4V7c0-.55-.45-1-1-1H9.82L21 17.18V6.5zM3.27 2L2 3.27 4.73 6H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.21 0 .39-.08.54-.18L19.73 21 21 19.73 3.27 2z" />
            </svg>
          )}
          title={t('voice:grid.noVideoTitle')}
          body={t('voice:grid.noVideoBody')}
        />
        <button
          type="button"
          onClick={() => setHideNoVideo(false)}
          className="btn-primary px-5 py-2 rounded-full text-sm"
        >
          {t('voice:grid.showEveryone')}
        </button>
      </div>
    );
  }

  if (tiles.length === 0 && !watchParty) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <EmptyState
          icon={(
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
              <path d="M11 5L6 9H2V15H6L11 19V5ZM15.54 8.46C16.48 9.4 17 10.67 17 12S16.48 14.6 15.54 15.54L14.12 14.12C14.69 13.55 15 12.79 15 12S14.69 10.45 14.12 9.88L15.54 8.46Z" />
            </svg>
          )}
          title={t('voice:grid.waitingTitle')}
          body={t('voice:grid.waitingForOthers')}
        />
      </div>
    );
  }

  // Render a single tile polymorphically
  const renderTile = (tile: GridTile, large?: boolean, inCinemaStage?: boolean) =>
    tile.kind === 'user' ? (
      <VoiceUser tile={tile} large={large} fit={videoFit} />
    ) : (
      <StreamTile tile={tile} large={large} stats={streamStats} inCinemaStage={inCinemaStage} />
    );

  /** A strip tile takes its own camera's shape (16:9 for a share or no camera). */
  const stripAspect = (tile: GridTile): number => {
    const aspect = tile.kind === 'user' && tile.videoTrack ? videoAspects.get(tile.participant.identity) : undefined;
    return aspect ? Math.max(9 / 16, Math.min(21 / 9, aspect)) : 16 / 9;
  };

  /**
   * The members strip under a stage. In dark room it recedes with the rest of
   * the room (`.dark-room-recede`) and comes back under the pointer.
   */
  const renderStrip = (stripTiles: GridTile[], leading?: React.ReactNode, vertical = false) => {
    const count = stripTiles.length + (leading ? 1 : 0);
    if (count === 0) return null;
    if (vertical) {
      // The sidebar layout: the other tiles in a column beside the stage.
      return (
        <div className={`dark-room-recede flex-shrink-0 flex flex-col min-h-0 transition-[width] duration-200 motion-reduce:transition-none ${stripHidden ? 'w-12' : 'w-[clamp(150px,22%,280px)]'}`}>
          <div className="flex justify-center flex-shrink-0 py-1">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setStripHidden(!stripHidden);
              }}
              className="h-7 px-2 bg-black/50 hover:bg-black/70 rounded-full flex items-center gap-1.5 text-white/60 hover:text-white transition-colors text-xs"
              title={stripHidden ? t('voice:grid.showMembers') : t('voice:grid.hideMembers')}
              aria-label={stripHidden ? t('voice:grid.showMembers') : t('voice:grid.hideMembers')}
              aria-expanded={!stripHidden}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                {stripHidden ? <path d="M14 7l-5 5 5 5z" /> : <path d="M10 17l5-5-5-5z" />}
              </svg>
              {!stripHidden && <span>{t('voice:grid.hideMembers')}</span>}
            </button>
          </div>
          {!stripHidden && (
            <div className="flex-1 min-h-0 flex flex-col gap-2 p-2 pt-0 overflow-y-auto no-scrollbar">
              {leading && <div className="w-full aspect-video flex-shrink-0">{leading}</div>}
              {stripTiles.map((tile) => (
                <div
                  key={tile.key}
                  onClick={() => setFocusedParticipant(tile.key)}
                  className="w-full flex-shrink-0 cursor-pointer hover:opacity-80 transition-opacity"
                  style={{ aspectRatio: stripAspect(tile) }}
                >
                  {renderTile(tile)}
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }
    return (
      <>
        {/* Centered Hide/Show Members button — divider between the stage and the strip */}
        <div className="flex justify-center flex-shrink-0 py-1 dark-room-recede">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setStripHidden(!stripHidden);
            }}
            className="px-4 py-1 bg-black/50 hover:bg-black/70 rounded-full flex items-center gap-2 text-white/60 hover:text-white transition-colors text-xs"
            title={stripHidden ? t('voice:grid.showMembers') : t('voice:grid.hideMembers')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              {stripHidden
                ? <path d="M7 14l5-5 5 5z" />
                : <path d="M7 10l5 5 5-5z" />
              }
            </svg>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <path d="M14 8.00598C14 10.211 12.206 12.006 10 12.006C7.795 12.006 6 10.211 6 8.00598C6 5.80098 7.794 4.00598 10 4.00598C12.206 4.00598 14 5.80098 14 8.00598ZM2 19.006C2 15.473 5.29 13.006 10 13.006C14.711 13.006 18 15.473 18 19.006V20.006H2V19.006ZM20 20.006H22V19.006C22 16.451 20.178 14.471 17.532 13.471C19.461 14.601 20 16.561 20 19.006V20.006Z" />
            </svg>
            <span>{stripHidden ? t('voice:grid.showMembers') : t('voice:grid.hideMembers')}</span>
          </button>
        </div>

        {/* Bottom strip of the other tiles */}
        {!stripHidden && (
          <div className="dark-room-recede h-[120px] max-h-[calc(20*var(--app-vh))] min-h-[80px] flex-shrink-0 flex items-center justify-center gap-2 p-2 bg-surface-base/50 overflow-x-auto no-scrollbar">
            {leading}
            {stripTiles.map((tile) => (
              <div
                key={tile.key}
                onClick={() => setFocusedParticipant(tile.key)}
                className="h-full flex-shrink-0 cursor-pointer hover:opacity-80 transition-opacity"
                style={{ aspectRatio: stripAspect(tile) }}
              >
                {renderTile(tile)}
              </div>
            ))}
          </div>
        )}
      </>
    );
  };

  // The stage: a tile pinned by hand, or, in the speaker and sidebar layouts,
  // the tile picked automatically (a screen share first, else whoever spoke
  // last). Auto-picking needs at least two tiles to be worth a stage.
  const autoStageTile = !focusedTile && !watchParty && layoutMode !== 'grid' && tiles.length >= 2
    ? pickStageTile(tiles, stageSpeakerIdentity)
    : null;
  const stageTile = focusedTile ?? autoStageTile;
  const pinned = focusedTile !== null;
  const verticalStrip = layoutMode === 'sidebar';

  if (stageTile) {
    const otherTiles = tiles.filter((t) => t.key !== stageTile.key);
    const backToParty = watchParty ? (
      <button
        type="button"
        onClick={() => setFocusedParticipant(null)}
        className="h-full aspect-video flex-shrink-0 rounded-xl bg-surface-channel ring-1 ring-marquee/40 hover:ring-marquee/70 flex flex-col items-center justify-center gap-1.5 px-3 text-txt-primary transition-colors"
        title={t('voice:cinema.returnToParty')}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" className="text-accent-amber" aria-hidden="true">
          <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z" />
        </svg>
        <span className="text-[11px] font-semibold leading-tight text-center line-clamp-2">{t('voice:cinema.returnToParty')}</span>
      </button>
    ) : undefined;
    const focusedContent = (
      <>
        {renderTile(stageTile, true, stageTile.kind === 'stream')}
        {/* Grid button — top-right, only for a stage pinned by hand */}
        {pinned && <button
          onClick={(e) => {
            e.stopPropagation();
            setFocusedParticipant(null);
          }}
          className="absolute top-4 right-4 z-10 h-7 px-3 bg-black/60 hover:bg-black/80 rounded-lg flex items-center gap-2 text-white/70 hover:text-white transition-colors"
          title={t('voice:grid.backToGrid')}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M3 3h8v8H3V3zm0 10h8v8H3v-8zm10-10h8v8h-8V3zm0 10h8v8h-8v-8z" />
          </svg>
          <span className="text-xs font-medium">{t('voice:grid.gridButton')}</span>
        </button>}
      </>
    );
    return (
      <div className={`flex-1 flex ${verticalStrip ? 'flex-row' : 'flex-col'} overflow-hidden relative min-w-0 ${stageKind ? 'cinema-room' : ''}`}>
        {/* Main stage */}
        <div
          className="flex-1 p-2 min-h-0 min-w-0 cursor-pointer relative flex"
          onClick={() => setFocusedParticipant(pinned ? null : stageTile.key)}
          title={pinned ? t('voice:grid.returnToGridHint') : t('voice:grid.pinHint')}
        >
          {stageTile.kind === 'stream'
            ? renderStageArea(<StreamCinemaStage participant={stageTile.participant}>{focusedContent}</StreamCinemaStage>)
            : <div className="relative h-full w-full">{focusedContent}</div>}
        </div>
        {renderStrip(withoutAudience(otherTiles), backToParty, verticalStrip)}
      </div>
    );
  }

  // Watch party on the stage, everyone else in the strip below.
  if (watchParty) {
    return (
      <div className={`flex-1 flex ${verticalStrip ? 'flex-row' : 'flex-col'} overflow-hidden relative min-w-0 cinema-room`}>
        <div className="flex-1 p-2 min-h-0 min-w-0 relative flex">
          {renderStageArea(<WatchPartyStage view={watchParty} />)}
        </div>
        {renderStrip(withoutAudience(tiles), undefined, verticalStrip)}
      </div>
    );
  }

  // Default grid mode — container-aware layout via ResizeObserver
  return (
    <div ref={gridRef} className="flex-1 overflow-hidden min-h-0">
      <div
        className="grid h-full w-full"
        style={{
          gridTemplateColumns: `repeat(${cols}, ${tileWidth}px)`,
          gridAutoRows: `${tileHeight}px`,
          gap: '8px',
          justifyContent: 'center',
          alignContent: 'center',
        }}
      >
        {tiles.map((t) => (
          <div
            key={t.key}
            onClick={() => setFocusedParticipant(t.key)}
            className="cursor-pointer hover:opacity-90 transition-opacity"
          >
            {renderTile(t)}
          </div>
        ))}
      </div>
    </div>
  );
}
