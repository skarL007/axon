import { useTranslation } from 'react-i18next';
import { useStudyStore } from '../../stores/studyStore';
import { computeStreak, MINUTE_MS, startOfDay, sumFocus, wholeMinutes } from '../../study/studyModel';
import { StudyTimerCard } from './StudyTimerCard';
import { StudyPlanCard } from './StudyPlanCard';
import { StudyRadioCard } from './StudyRadioCard';
import { StudyGroupCard } from './StudyGroupCard';
import { StudyMetricsCard } from './StudyMetricsCard';
import { StudySettingsCard } from './StudySettingsCard';

/**
 * Study mode (`/study`): the timer, the plan, the radio, studying together
 * with the call you are in, and the metrics. The engine (StudyController)
 * runs app-wide, so leaving this page keeps the timer and the music going.
 */
export function StudyPage() {
  const { t } = useTranslation('study');
  const sessions = useStudyStore((s) => s.sessions);
  const settings = useStudyStore((s) => s.settings);
  const now = Date.now();
  const todayMs = sumFocus(sessions, startOfDay(now));
  const goalPct = Math.min(100, Math.round((todayMs / (settings.dailyGoalMinutes * MINUTE_MS)) * 100));
  const streak = computeStreak(sessions, now, settings.streakMinimumMinutes);

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-surface-chat">
      <header className="h-12 px-5 flex items-center justify-between gap-3 border-b border-border-hard flex-shrink-0 bg-surface-chat">
        <div className="flex items-center gap-2.5 min-w-0">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" className="text-study-focus flex-shrink-0" aria-hidden="true">
            <path d="M12 3L1 9l11 6 9-4.91V17h2V9L12 3zM5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82z" />
          </svg>
          <h1 className="font-bold text-[15px] tracking-[-0.02em] text-txt-primary truncate">{t('title')}</h1>
        </div>
        <div className="flex items-center gap-3 text-xs text-txt-secondary flex-shrink-0">
          <span className="hidden desktop:inline tabular-nums" title={t('metrics.goalProgress')}>
            {t('header.today', { minutes: wholeMinutes(todayMs), goal: settings.dailyGoalMinutes })}
          </span>
          <span className="h-1.5 w-24 rounded-full bg-interactive-muted overflow-hidden hidden desktop:block" aria-hidden="true">
            <span className="block h-full bg-study-focus" style={{ width: `${goalPct}%` }} />
          </span>
          <span className="rounded-full bg-accent-amber/15 text-accent-amber px-2 py-0.5 font-semibold tabular-nums" title={t('metrics.streak')}>
            {t('header.streak', { n: streak.current })}
          </span>
        </div>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] p-4 desktop:p-6 pb-28 grid gap-4 desktop:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="space-y-4 min-w-0">
            <StudyTimerCard />
            <StudyPlanCard />
          </div>
          <div className="space-y-4 min-w-0">
            <StudyGroupCard />
            <StudyRadioCard />
            <StudySettingsCard />
          </div>
          <div className="desktop:col-span-2 min-w-0">
            <StudyMetricsCard />
          </div>
        </div>
      </div>
    </div>
  );
}
