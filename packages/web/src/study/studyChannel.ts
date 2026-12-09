import { create } from 'zustand';
import type { Room } from 'livekit-client';
import type { StudyPhase, StudyStatus, StudyTimerMode } from './studyModel';
import { changeAuthor, isNewerRoomRevision, parseRoomMessage, roomFromMessage, type RoomSession, type StudyRoomMessage } from './studyRoom';
import { RADIO_STATIONS, useStudyStore, type RadioStationId } from '../stores/studyStore';

/**
 * Group study over the LiveKit data channel, like the other ephemeral call
 * signals (`deafen`, `stream_watch`, `cinema_reaction`): room-scoped, never
 * seen by the server, and ignored by clients that predate it.
 *
 * Two messages:
 * - `study_status`: what one person is doing (studying, on a break, away),
 *   their subject and today's focus time. Sent on every change, every 30 s
 *   while studying, and to anyone who joins.
 * - `study_room`: the room session, one pomodoro the whole call shares (see
 *   studyRoom.ts), so focus and breaks line up for everyone (talk on the
 *   break, silence in focus).
 * - `study_radio`: the study radio the call shares (see studyRadioSync.ts):
 *   station or YouTube link, playing or not, and a link's position.
 *
 * Times travel as "ms remaining", not epoch values, so a peer's clock offset
 * never shifts the shared timer.
 */

export interface StudyPeerStatus {
  mode: StudyTimerMode;
  phase: StudyPhase;
  status: StudyStatus;
  /** Ms until the phase ends, at send time; null for the stopwatch or when idle. */
  remainingMs: number | null;
  subject: string | null;
  goal: string | null;
  todayFocusMs: number;
  /** Short away reason (water, bathroom, 5 min), or null. */
  away: StudyAwayReason | null;
}

export interface StudyStatusMessage extends StudyPeerStatus {
  type: 'study_status';
  v: 1;
}

export interface StudyRadioMessage {
  type: 'study_radio';
  v: 1;
  rev: number;
  /** Who made the change (copies sent by others keep it). */
  by: string;
  station: RadioStationId;
  customVideoId: string | null;
  playing: boolean;
  /** Seconds into a YouTube link at send time; null for the live stations. */
  positionSec: number | null;
}

/** Where a YouTube link should be: `positionSec` as of local time `at`. */
export interface RadioSeek {
  positionSec: number;
  at: number;
}

const STATION_IDS: readonly RadioStationId[] = [...RADIO_STATIONS.map((s) => s.id), 'custom'];
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function parseRadioMessage(v: Record<string, unknown>): StudyRadioMessage | null {
  const rev = typeof v.rev === 'number' && Number.isInteger(v.rev) && v.rev >= 0 ? v.rev : null;
  const station = STATION_IDS.find((s) => s === v.station);
  const customVideoId = typeof v.customVideoId === 'string' && VIDEO_ID.test(v.customVideoId) ? v.customVideoId : null;
  const positionSec = typeof v.positionSec === 'number' && Number.isFinite(v.positionSec) && v.positionSec >= 0
    ? Math.min(v.positionSec, 24 * 3600)
    : null;
  if (rev === null || !station || typeof v.playing !== 'boolean') return null;
  if (station === 'custom' && !customVideoId) return null;
  const by = typeof v.by === 'string' ? v.by.slice(0, 256) : '';
  return { type: 'study_radio', v: 1, rev, by, station, customVideoId, playing: v.playing, positionSec };
}

export const STUDY_AWAY_REASONS = ['water', 'restroom', 'fiveMinutes', 'call'] as const;
export type StudyAwayReason = (typeof STUDY_AWAY_REASONS)[number];

const PHASES: readonly StudyPhase[] = ['focus', 'shortBreak', 'longBreak'];
const MODES: readonly StudyTimerMode[] = ['pomodoro', 'countdown', 'stopwatch'];
const STATUSES: readonly StudyStatus[] = ['idle', 'running', 'paused'];
const MAX_TEXT = 80;
const MAX_MS = 24 * 3_600_000;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_TEXT) : null;
}

function ms(value: unknown, max = MAX_MS): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(value, max) : null;
}

function encode(payload: StudyStatusMessage): Uint8Array<ArrayBuffer> {
  // Copied through Uint8Array.from so the buffer is a plain ArrayBuffer,
  // which LiveKit's publishData requires (see streamWatchProtocol.ts).
  return Uint8Array.from(new TextEncoder().encode(JSON.stringify(payload)));
}

export function encodeStudyStatus(status: StudyPeerStatus): Uint8Array<ArrayBuffer> {
  return encode({ type: 'study_status', v: 1, ...status });
}

/** Parses either message; anything malformed or foreign is null. */
export function parseStudyMessage(payload: Uint8Array): StudyStatusMessage | StudyRoomMessage | StudyRadioMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const v = parsed as Record<string, unknown>;
  if (v.type === 'study_status') {
    const mode = MODES.find((m) => m === v.mode);
    const phase = PHASES.find((p) => p === v.phase);
    const status = STATUSES.find((s) => s === v.status);
    if (!mode || !phase || !status) return null;
    const away = STUDY_AWAY_REASONS.find((r) => r === v.away) ?? null;
    return {
      type: 'study_status',
      v: 1,
      mode,
      phase,
      status,
      remainingMs: ms(v.remainingMs),
      subject: text(v.subject),
      goal: text(v.goal),
      todayFocusMs: ms(v.todayFocusMs) ?? 0,
      away,
    };
  }
  if (v.type === 'study_room') return parseRoomMessage(v);
  if (v.type === 'study_radio') return parseRadioMessage(v);
  return null;
}

export interface StudyPeer extends StudyPeerStatus {
  identity: string;
  /** Local epoch ms the status arrived; `remainingMs` counts down from here. */
  receivedAt: number;
}

interface StudyPeersState {
  peers: Map<string, StudyPeer>;
  /** The call's room session, or null when none runs. */
  room: RoomSession | null;
  /**
   * The newest revision seen and who made it. Kept after a session ends, so
   * a late copy of an older state cannot bring it back.
   */
  roomRev: number;
  roomBy: string;
  /** The newest radio revision seen, and who made it (0: the call has no shared radio yet). */
  radioRev: number;
  radioBy: string;
  /** Where the shared YouTube link should be, from the last change received. */
  radioSeek: RadioSeek | null;
  away: StudyAwayReason | null;
  upsertPeer: (identity: string, status: StudyPeerStatus, now?: number) => void;
  removePeer: (identity: string) => void;
  /** Hold a revision of the session (null: ended at that revision). */
  setRoom: (room: RoomSession | null, rev: number, by: string) => void;
  /** Phases moved on locally; the revision does not change. */
  advanceRoomTo: (room: RoomSession) => void;
  setRadioRevision: (rev: number, by: string, seek: RadioSeek | null) => void;
  setAway: (away: StudyAwayReason | null) => void;
  clear: () => void;
}

const STALE_REPLY_COOLDOWN_MS = 1_000;
let staleRoomResponder: (() => void) | null = null;
let lastStaleReplyAt = 0;

/**
 * Registers the anti-entropy responder (wired by StudyController) so when a
 * peer keeps broadcasting an older room revision after we ended the session,
 * we immediately reply with our ended tombstone and heal them too.
 */
export function setStaleRoomResponder(fn: (() => void) | null): void {
  staleRoomResponder = fn;
  if (!fn) lastStaleReplyAt = 0;
}

export const useStudyPeersStore = create<StudyPeersState>()((set) => ({
  peers: new Map(),
  room: null,
  roomRev: 0,
  roomBy: '',
  radioRev: 0,
  radioBy: '',
  radioSeek: null,
  away: null,
  upsertPeer: (identity, status, now = Date.now()) => set((state) => {
    const peers = new Map(state.peers);
    peers.set(identity, { ...status, identity, receivedAt: now });
    return { peers };
  }),
  removePeer: (identity) => set((state) => {
    if (!state.peers.has(identity)) return state;
    const peers = new Map(state.peers);
    peers.delete(identity);
    return { peers };
  }),
  setRoom: (room, roomRev, roomBy) => set({ room, roomRev, roomBy }),
  advanceRoomTo: (room) => set((state) => (state.room && state.room.rev === room.rev ? { room } : state)),
  setRadioRevision: (radioRev, radioBy, radioSeek) => set({ radioRev, radioBy, radioSeek }),
  setAway: (away) => set({ away }),
  clear: () => {
    lastStaleReplyAt = 0;
    set({ peers: new Map(), room: null, roomRev: 0, roomBy: '', radioRev: 0, radioBy: '', radioSeek: null });
  },
}));

/** Peer statuses older than this are treated as gone (missed heartbeats). */
export const STUDY_PEER_STALE_MS = 95_000;

export type StudyPeerState = 'focus' | 'break' | 'paused' | 'away' | 'idle';

/** What a peer is doing at `now`, from their last status. */
export function studyPeerState(peer: StudyPeer | undefined, now: number): StudyPeerState {
  if (!peer || now - peer.receivedAt > STUDY_PEER_STALE_MS) return 'idle';
  if (peer.away) return 'away';
  if (peer.status === 'paused') return 'paused';
  if (peer.status !== 'running') return 'idle';
  return peer.mode === 'pomodoro' && peer.phase !== 'focus' ? 'break' : 'focus';
}

/**
 * Data-channel receiver, called from `useLiveKit.handleDataReceived`. Returns
 * true when the payload was a study message (handled or dropped).
 */
export function receiveStudyMessage(payload: Uint8Array, senderIdentity: string): boolean {
  const msg = parseStudyMessage(payload);
  if (!msg) return false;
  const store = useStudyPeersStore.getState();
  if (msg.type === 'study_status') {
    store.upsertPeer(senderIdentity, {
      mode: msg.mode,
      phase: msg.phase,
      status: msg.status,
      remainingMs: msg.remainingMs,
      subject: msg.subject,
      goal: msg.goal,
      todayFocusMs: msg.todayFocusMs,
      away: msg.away,
    });
    return true;
  }
  if (msg.type === 'study_radio') {
    // The room's radio: what plays and whether it plays; volume stays yours.
    const author = changeAuthor(msg.by, senderIdentity);
    if (isNewerRoomRevision(msg.rev, author, store.radioRev, store.radioBy)) {
      store.setRadioRevision(msg.rev, author, msg.positionSec === null ? null : { positionSec: msg.positionSec, at: Date.now() });
      useStudyStore.getState().setRadio(msg.station === 'custom'
        ? { station: msg.station, customVideoId: msg.customVideoId, playing: msg.playing }
        : { station: msg.station, playing: msg.playing });
    }
    return true;
  }
  const author = changeAuthor(msg.by, senderIdentity);
  if (isNewerRoomRevision(msg.rev, author, store.roomRev, store.roomBy)) {
    store.setRoom(roomFromMessage(msg, senderIdentity, Date.now()), msg.rev, author);
  } else if (msg.state !== 'ended' && store.room === null && store.roomRev > 0) {
    const now = Date.now();
    if (now - lastStaleReplyAt >= STALE_REPLY_COOLDOWN_MS) {
      lastStaleReplyAt = now;
      staleRoomResponder?.();
    }
  }
  return true;
}

export function forgetStudyPeer(identity: string): void {
  useStudyPeersStore.getState().removePeer(identity);
}

export function publishStudy(room: Room | null, payload: Uint8Array<ArrayBuffer>): void {
  if (!room) return;
  room.localParticipant.publishData(payload, { reliable: true }).catch((err: unknown) => {
    console.warn('[study] message could not be sent:', err);
  });
}
