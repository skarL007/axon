import { getActiveRoom } from '../hooks/useLiveKit';
import { useStudyStore, type RadioStationId } from '../stores/studyStore';
import { publishStudy, useStudyPeersStore, type StudyRadioMessage } from './studyChannel';
import { inStudyRoom } from './studyRoomControl';

/**
 * The study radio, shared by the call: what plays (station or YouTube link)
 * and whether it plays are the room's, so everyone hears the same music; the
 * volume and the dip while people talk stay each person's own. Same
 * revision rule as the room session (studyRoom.ts): the highest `rev` wins,
 * ties go to the larger identity.
 *
 * The stations are 24/7 live streams, so every player is at the live edge
 * and already in step. A YouTube link is a plain video: its position travels
 * too (seconds at send time), and players more than a couple of seconds off
 * seek to it.
 */
export type RadioChange = Partial<{ station: RadioStationId; customVideoId: string | null; playing: boolean }>;

/** A plain video further off than this from the room seeks into step. */
export const RADIO_SEEK_TOLERANCE_SEC = 2;

let positionProvider: (() => number | null) | null = null;

/** The player tells the sync where a YouTube link is (null while it cannot say). */
export function setRadioPositionProvider(provider: (() => number | null) | null): void {
  positionProvider = provider;
}

function currentPosition(): number | null {
  const { radio } = useStudyStore.getState();
  if (radio.station !== 'custom' || !radio.playing) return null;
  try {
    return positionProvider?.() ?? null;
  } catch {
    return null;
  }
}

export function encodeRadioMessage(rev: number, by: string): Uint8Array<ArrayBuffer> {
  const { radio } = useStudyStore.getState();
  const message: StudyRadioMessage = {
    type: 'study_radio',
    v: 1,
    rev,
    by,
    station: radio.station,
    customVideoId: radio.station === 'custom' ? radio.customVideoId : null,
    playing: radio.playing,
    positionSec: currentPosition(),
  };
  // A plain ArrayBuffer copy, which LiveKit's publishData requires.
  return Uint8Array.from(new TextEncoder().encode(JSON.stringify(message)));
}

function myIdentity(): string | null {
  return getActiveRoom()?.localParticipant.identity ?? null;
}

/**
 * Every radio change goes through here: in a call it becomes the room's
 * (sent to everyone), alone it is just yours.
 */
export function changeRadio(change: RadioChange): void {
  useStudyStore.getState().setRadio(change);
  const me = myIdentity();
  if (!inStudyRoom() || !me) return;
  const peers = useStudyPeersStore.getState();
  const rev = peers.radioRev + 1;
  peers.setRadioRevision(rev, me, null);
  publishStudy(getActiveRoom(), encodeRadioMessage(rev, me));
}

/** Sends the room's radio as held, for someone who joined (and as a heartbeat). */
export function shareRadio(): void {
  const { radioRev, radioBy } = useStudyPeersStore.getState();
  if (radioRev === 0 || !myIdentity()) return;
  publishStudy(getActiveRoom(), encodeRadioMessage(radioRev, radioBy));
}

/** Music you bring into a call becomes the room's, unless the call already has some. */
export function offerRadioToRoom(): void {
  const { radioRev } = useStudyPeersStore.getState();
  const { radio } = useStudyStore.getState();
  if (radioRev !== 0 || !radio.playing || !inStudyRoom()) return;
  changeRadio({});
}
