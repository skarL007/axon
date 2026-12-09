// Dev-only workbench for study mode and the call layouts. Nothing in the app
// imports this file; `dev-study.html` is its only entry. Scenes:
//   ?scene=study  the /study page with a seeded history and a study group
//   ?scene=call   the call stage with the view menu, five people and a share
//   ?scene=mini   the always-on-top study window at its real size
import { StudyRoomHud } from '../components/study/StudyRoomHud';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import i18n, { initI18n } from '../i18n';
import { initializeInterfaceScale } from '../platform/interfaceScale';
import { useVoiceStore } from '../stores/voiceStore';
import { useStudyStore } from '../stores/studyStore';
import { useStudyPeersStore } from '../study/studyChannel';
import { MINUTE_MS, addDays, type StudySession } from '../study/studyModel';
import type { ParticipantInfo } from '../hooks/useLiveKit';
import { StudyPage } from '../components/study/StudyPage';
import { StudyController } from '../components/study/StudyController';
import { CallMiniWindow } from '../components/voice/CallMiniWindow';
import { StudyMiniView } from '../components/study/StudyMiniView';
import { VoiceGrid } from '../components/voice/VoiceGrid';
import { VoiceViewControls } from '../components/voice/VoiceViewControls';
import '../styles/globals.css';

function person(name: string, opts: Partial<ParticipantInfo> = {}): ParticipantInfo {
  return {
    identity: `${name}:${name}`, userId: name, username: name, homeUserId: null, isMuted: false, isDeafened: false,
    isCameraOn: false, isScreenSharing: false, isLocal: false, audioTrack: null, videoTrack: null, screenTrack: null,
    screenAudioTrack: null, lkVideoTrack: null, lkScreenTrack: null, cachedUser: null, ...opts,
  };
}

const PEOPLE = [
  person('you', { isLocal: true }),
  person('alex', { isScreenSharing: true }),
  person('ana'),
  person('bia', { isMuted: true }),
  person('caio'),
];

function seedStudy(): void {
  const now = Date.now();
  const subjects = ['Cálculo', 'Inglês', 'Biologia'];
  const sessions: StudySession[] = [];
  for (let d = 0; d < 20; d++) {
    if (d === 3 || d === 11) continue;
    const base = addDays(now, -d) + 9 * 3_600_000;
    const rounds = 1 + ((d * 7) % 5);
    for (let r = 0; r < rounds; r++) {
      const end = Math.min(now - 60_000, base + (r + 1) * 31 * MINUTE_MS + ((d * 13) % 6) * 3_600_000);
      sessions.push({ id: `${d}-${r}`, start: end - 25 * MINUTE_MS, end, focusMs: 25 * MINUTE_MS, subject: subjects[(d + r) % 3] ?? null, mode: 'pomodoro', completed: r % 4 !== 3 });
    }
  }
  useStudyStore.setState({ sessions, subjects, currentSubject: 'Cálculo', sessionGoal: 'Terminar a lista 3' });
  const store = useStudyStore.getState();
  if (store.tasks.length === 0) {
    store.addTask('Lista 3 de derivadas', 3);
    store.addTask('Vocabulário unidade 5', 1);
  }
  useVoiceStore.setState({ currentVoiceChannelId: 'preview', participants: PEOPLE, speakingParticipantIds: new Set(['ana:ana']) });
  const peers = useStudyPeersStore.getState();
  peers.upsertPeer('alex:alex', { mode: 'pomodoro', phase: 'focus', status: 'running', remainingMs: 14 * MINUTE_MS, subject: 'História', goal: 'cap. 4', todayFocusMs: 95 * MINUTE_MS, away: null });
  peers.upsertPeer('ana:ana', { mode: 'pomodoro', phase: 'shortBreak', status: 'running', remainingMs: 3 * MINUTE_MS, subject: 'Física', goal: null, todayFocusMs: 50 * MINUTE_MS, away: null });
  peers.upsertPeer('bia:bia', { mode: 'stopwatch', phase: 'focus', status: 'paused', remainingMs: null, subject: null, goal: null, todayFocusMs: 20 * MINUTE_MS, away: 'water' });
  peers.setRoom({
    rev: 3,
    by: 'alex:alex',
    phase: 'focus',
    running: true,
    targetMs: 25 * MINUTE_MS,
    endsAt: now + 14 * MINUTE_MS,
    remainingMs: 14 * MINUTE_MS,
    round: 1,
    lengths: { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsBeforeLongBreak: 4 },
  }, 3, 'alex:alex');
}

function CallScene() {
  return (
    <div className="flex-1 min-w-0 h-[calc(100*var(--app-vh))] flex flex-col bg-surface-base">
      <div className="h-12 px-5 flex items-center justify-between border-b border-border-hard flex-shrink-0">
        <span className="font-bold text-[15px] text-txt-primary">{i18n.t('voice:view.button')}</span>
        <VoiceViewControls />
      </div>
      <div className="flex-1 flex min-h-0 relative pb-20">
        <StudyRoomHud
          fullscreen={new URLSearchParams(window.location.search).has('fs')}
          revealed={new URLSearchParams(window.location.search).get('fs') !== 'hidden'}
        />
        <VoiceGrid participants={PEOPLE} />
      </div>
    </div>
  );
}

async function main(): Promise<void> {
  const host = document.getElementById('root');
  if (!host) throw new Error('missing #root');
  initializeInterfaceScale();
  await initI18n();
  const hudStyle = new URLSearchParams(window.location.search).get('hud');
  if (hudStyle) useStudyStore.getState().updateSettings({ hudStyle: hudStyle as never });
  document.documentElement.dataset.theme = new URLSearchParams(window.location.search).get('theme') ?? 'cyberpunk';
  await i18n.changeLanguage(new URLSearchParams(window.location.search).get('lang') ?? 'pt-BR');
  const scene = new URLSearchParams(window.location.search).get('scene') ?? 'study';
  seedStudy();
  createRoot(host).render(
    <MemoryRouter initialEntries={[scene === 'study' ? '/study' : '/']}>
      <div className="h-[calc(100*var(--app-vh))] flex">
        {scene === 'study' ? <StudyPage /> : scene === 'mini' ? (
          <div className="m-6 w-[320px] h-[240px] overflow-hidden rounded-lg ring-1 ring-white/10 [&>div]:!h-full"><StudyMiniView /></div>
        ) : <CallScene />}
        <StudyController />
        <CallMiniWindow />
      </div>
    </MemoryRouter>,
  );
}

void main();
