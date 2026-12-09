import { useEffect, useRef, useState } from 'react';
import { useVoiceStore } from '../../stores/voiceStore';
import type { GridTile } from '../../hooks/useLiveKit';

/**
 * How long a new voice must hold the floor before the stage cuts to it.
 * Short interjections ("uhum", a laugh) do not yank the stage around.
 */
export const STAGE_SWITCH_DELAY_MS = 900;

/**
 * The identity the speaker layouts put on the stage: the remote participant
 * who spoke last, held there until someone else has been speaking for
 * `STAGE_SWITCH_DELAY_MS`. The local user is only a candidate when nobody
 * else has spoken yet, since seeing yourself large is rarely the point.
 */
export function useStageSpeaker(tiles: GridTile[]): string | null {
  const speakingIds = useVoiceStore((s) => s.speakingParticipantIds);
  const [stageIdentity, setStageIdentity] = useState<string | null>(null);
  const candidateRef = useRef<{ identity: string; since: number } | null>(null);
  const timerRef = useRef<number | null>(null);

  const userTiles = tiles.filter((tile) => tile.kind === 'user');
  const remoteIdentities = userTiles.filter((tile) => !tile.participant.isLocal).map((tile) => tile.key);
  const remoteKey = remoteIdentities.join('|');

  useEffect(() => {
    const remotes = remoteKey ? remoteKey.split('|') : [];
    // Whoever is speaking now, the current stage holder first so that two
    // people talking over each other do not swap the stage back and forth.
    const speakingRemote = remotes.filter((id) => speakingIds.has(id));
    if (stageIdentity && speakingRemote.includes(stageIdentity)) {
      candidateRef.current = null;
      return;
    }
    const next = speakingRemote[0];
    if (!next) {
      candidateRef.current = null;
      return;
    }
    if (stageIdentity === null || !remotes.includes(stageIdentity)) {
      // An empty stage (or one whose holder left) takes the first voice at once.
      candidateRef.current = null;
      setStageIdentity(next);
      return;
    }
    if (candidateRef.current?.identity !== next) {
      candidateRef.current = { identity: next, since: Date.now() };
    }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    const wait = Math.max(0, candidateRef.current.since + STAGE_SWITCH_DELAY_MS - Date.now());
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const candidate = candidateRef.current;
      if (candidate && useVoiceStore.getState().speakingParticipantIds.has(candidate.identity)) {
        candidateRef.current = null;
        setStageIdentity(candidate.identity);
      }
    }, wait);
  }, [speakingIds, remoteKey, stageIdentity]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  // A holder who left the call no longer counts.
  if (stageIdentity && !remoteIdentities.includes(stageIdentity)) return null;
  return stageIdentity;
}

/**
 * The tile the speaker layouts put on the stage. Someone else's screen share
 * wins, then the last speaker, then the first remote camera, then your own
 * share (you already see your screen, so it only fills an idle stage), then
 * the first remote participant, then whatever is left.
 */
export function pickStageTile(tiles: GridTile[], speakerIdentity: string | null): GridTile | null {
  const remoteStream = tiles.find((tile) => tile.kind === 'stream' && !tile.participant.isLocal);
  if (remoteStream) return remoteStream;
  if (speakerIdentity) {
    const speaker = tiles.find((tile) => tile.kind === 'user' && tile.key === speakerIdentity);
    if (speaker) return speaker;
  }
  const remoteUsers = tiles.filter((tile) => tile.kind === 'user' && !tile.participant.isLocal);
  const remoteCamera = remoteUsers.find((tile) => tile.kind === 'user' && tile.videoTrack !== null);
  if (remoteCamera) return remoteCamera;
  const ownStream = tiles.find((tile) => tile.kind === 'stream');
  return ownStream ?? remoteUsers[0] ?? tiles[0] ?? null;
}
