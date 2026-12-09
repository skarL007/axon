import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore, timerRemainingMs } from '../../stores/studyStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useVoiceParticipantMeta } from '../../hooks/useVoiceParticipantMeta';
import type { ParticipantInfo } from '../../hooks/useLiveKit';
import { Avatar } from '../ui/Avatar';
import { Toggle } from '../ui/Toggle';
import {
  STUDY_AWAY_REASONS,
  studyPeerState as peerState,
  useStudyPeersStore,
  type StudyAwayReason,
  type StudyPeer,
  type StudyPeerState,
} from '../../study/studyChannel';
import { roomRemainingMs } from '../../study/studyRoom';
import { resetStudyTimer, skipStudyPhase, startStudyTimer, toggleStudyTimer } from '../../study/studyRoomControl';
import { formatClock, startOfDay, sumFocus, wholeMinutes } from '../../study/studyModel';

const STATE_DOT: Record<StudyPeerState, string> = {
  focus: 'bg-study-focus',
  break: 'bg-study-break',
  paused: 'bg-accent-amber',
  away: 'bg-accent-amber',
  idle: 'bg-interactive-muted',
};

function MemberRow({ participant, peer, now, localTodayMs }: {
  participant: ParticipantInfo;
  peer: StudyPeer | undefined;
  now: number;
  localTodayMs: number;
}) {
  const { t } = useTranslation('study');
  const { displayName, avatar, user } = useVoiceParticipantMeta(participant);
  const timer = useStudyStore((s) => s.timer);
  const subject = useStudyStore((s) => s.currentSubject);
  const goal = useStudyStore((s) => s.sessionGoal);
  const away = useStudyPeersStore((s) => s.away);

  let state: StudyPeerState;
  let remaining: number | null;
  let shownSubject: string | null;
  let shownGoal: string | null;
  let todayMs: number;
  let awayReason: StudyAwayReason | null;
  if (participant.isLocal) {
    state = away ? 'away' : timer.status === 'paused' ? 'paused' : timer.status !== 'running' ? 'idle'
      : timer.mode === 'pomodoro' && timer.phase !== 'focus' ? 'break' : 'focus';
    remaining = timer.status === 'idle' ? null : timerRemainingMs(timer, now);
    shownSubject = subject;
    shownGoal = goal.trim() || null;
    todayMs = localTodayMs;
    awayReason = away;
  } else {
    state = peerState(peer, now);
    remaining = peer && peer.remainingMs !== null && peer.status === 'running'
      ? Math.max(0, peer.remainingMs - (now - peer.receivedAt))
      : peer?.remainingMs ?? null;
    shownSubject = peer?.subject ?? null;
    shownGoal = peer?.goal ?? null;
    todayMs = peer?.todayFocusMs ?? 0;
    awayReason = peer?.away ?? null;
  }

  return (
    <li className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-interactive-hover">
      <div className="relative flex-shrink-0">
        <Avatar src={avatar} name={displayName} size={32} userId={participant.homeUserId ?? participant.userId} user={user ?? undefined} />
        <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-surface-channel ${STATE_DOT[state]}`} aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-txt-primary">{displayName}</span>
          {participant.isLocal && <span className="text-[10px] text-txt-tertiary">{t('group.you')}</span>}
        </div>
        <div className="truncate text-[11px] text-txt-tertiary">
          {state === 'away' && awayReason ? t(`away.${awayReason}`) : t(`group.state.${state}`)}
          {shownSubject ? ` · ${shownSubject}` : ''}
          {shownGoal ? ` · ${shownGoal}` : ''}
        </div>
      </div>
      <div className="text-right flex-shrink-0">
        {remaining !== null && state !== 'idle' && (
          <div className="text-xs font-semibold tabular-nums text-txt-primary">{formatClock(remaining)}</div>
        )}
        <div className="text-[11px] tabular-nums text-txt-tertiary">{t('group.today', { minutes: wholeMinutes(todayMs) })}</div>
      </div>
    </li>
  );
}

/**
 * Studying together in the call you are in: everyone's live status (studying,
 * break, away, subject and goal, today's focus), the room session (one
 * pomodoro for the whole call), and a quick "back soon" status. Peer-to-peer over the call's data
 * channel; nothing is stored on the server.
 */
export function StudyGroupCard() {
  const { t } = useTranslation('study');
  const inCall = useVoiceStore((s) => s.currentVoiceChannelId !== null || s.activeDmCall !== null);
  const participants = useVoiceStore((s) => s.participants);
  const peers = useStudyPeersStore((s) => s.peers);
  const room = useStudyPeersStore((s) => s.room);
  const away = useStudyPeersStore((s) => s.away);
  const setAway = useStudyPeersStore((s) => s.setAway);
  const sessions = useStudyStore((s) => s.sessions);
  const settings = useStudyStore((s) => s.settings);
  const updateSettings = useStudyStore((s) => s.updateSettings);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (!inCall && !room) {
    return (
      <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05] p-5" aria-labelledby="study-group-title">
        <h2 id="study-group-title" className="text-base font-semibold text-txt-primary mb-1">{t('group.title')}</h2>
        <p className="text-sm text-txt-tertiary">{t('group.joinCall')}</p>
      </section>
    );
  }

  const localTodayMs = sumFocus(sessions, startOfDay(now));
  const ordered = [...participants].sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    const order = { focus: 0, break: 1, paused: 2, away: 3, idle: 4 };
    return order[peerState(peers.get(a.identity), now)] - order[peerState(peers.get(b.identity), now)];
  });
  const studying = participants.filter((p) => !p.isLocal && peerState(peers.get(p.identity), now) === 'focus').length;
  const changedBy = room ? participants.find((p) => p.identity === room.by)?.username ?? room.by : null;
  const pill = 'rounded-full px-3 py-1 text-xs bg-interactive-hover text-txt-primary hover:bg-interactive-active transition-colors';

  return (
    <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05] p-5" aria-labelledby="study-group-title">
      <div className="flex items-center justify-between mb-1">
        <h2 id="study-group-title" className="text-base font-semibold text-txt-primary">{t('group.title')}</h2>
        <span className="text-xs text-txt-tertiary">{t('group.studyingNow', { n: studying })}</span>
      </div>
      <p className="text-[11px] text-txt-tertiary mb-3">{t('group.hint')}</p>

      <div className="rounded-xl bg-surface-base p-3 mb-3 space-y-2">
        {room ? (
          <div className={room.phase === 'focus' ? '' : 'study-on-break'}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-semibold text-txt-primary">{t('room.title')}</span>
              <span className={`study-clock text-lg font-semibold tabular-nums ${room.phase === 'focus' ? 'text-study-focus' : 'text-study-break'}`}>
                {formatClock(roomRemainingMs(room, now))}
              </span>
            </div>
            <div className="text-[11px] text-txt-tertiary">
              {room.running ? t(`phase.${room.phase}`) : t('timer.paused')}
              {changedBy ? ` · ${t('room.by', { name: changedBy })}` : ''}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => toggleStudyTimer()} className={pill}>
                {room.running ? t('actions.pause') : t('actions.resume')}
              </button>
              <button type="button" onClick={() => skipStudyPhase()} className={pill}>{t('actions.skip')}</button>
              <button
                type="button"
                onClick={() => resetStudyTimer()}
                className="rounded-full px-3 py-1 text-xs font-semibold bg-notification/15 text-txt-danger hover:bg-notification hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                {t('room.end')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <button type="button" onClick={() => startStudyTimer()} className="btn-primary w-full rounded-lg py-2 text-sm">
              {t('room.start')}
            </button>
            <p className="text-[11px] text-txt-tertiary">{t('room.hint')}</p>
          </>
        )}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm text-txt-primary">{t('group.silence.label')}</div>
            <div className="text-[11px] text-txt-tertiary">{t('group.silence.description')}</div>
          </div>
          <Toggle enabled={settings.autoMuteInFocus} onChange={(autoMuteInFocus) => updateSettings({ autoMuteInFocus })} ariaLabel={t('group.silence.label')} />
        </div>
      </div>

      <div className="mb-3">
        <div className="label-caps text-txt-tertiary mb-1.5">{t('group.awayTitle')}</div>
        <div className="flex flex-wrap gap-1.5">
          {STUDY_AWAY_REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              aria-pressed={away === reason}
              onClick={() => setAway(away === reason ? null : reason)}
              className={`rounded-full px-3 py-1 text-xs transition-colors ${away === reason ? 'bg-accent-amber text-surface-base' : 'bg-surface-base text-txt-secondary hover:text-txt-primary'}`}
            >
              {t(`away.${reason}`)}
            </button>
          ))}
          {away && (
            <button type="button" onClick={() => setAway(null)} className="rounded-full px-3 py-1 text-xs bg-accent-mint/20 text-accent-mint">
              {t('away.back')}
            </button>
          )}
        </div>
      </div>

      <ul className="space-y-0.5" aria-label={t('group.members')}>
        {ordered.map((participant) => (
          <MemberRow
            key={participant.identity}
            participant={participant}
            peer={peers.get(participant.identity)}
            now={now}
            localTodayMs={localTodayMs}
          />
        ))}
      </ul>
      {!settings.shareStatus && <p className="mt-2 text-[11px] text-accent-amber">{t('group.notSharing')}</p>}
    </section>
  );
}
