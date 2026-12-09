import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore } from '../../stores/studyStore';
import { useFormatters } from '../../i18n/formatters';
import {
  MINUTE_MS,
  addDays,
  computeStreak,
  focusByHour,
  focusBySubject,
  lastDays,
  startOfDay,
  sumFocus,
  wholeMinutes,
} from '../../study/studyModel';

function hoursAndMinutes(ms: number): { h: number; m: number } {
  const minutes = wholeMinutes(ms);
  return { h: Math.floor(minutes / 60), m: minutes % 60 };
}

/**
 * Study metrics: today against the goal, this week against last week (you
 * compare with yourself, not with a leaderboard), a forgiving streak, the
 * last 14 days, subjects, the hours you study best and the session log.
 */
export function StudyMetricsCard() {
  const { t } = useTranslation('study');
  const f = useFormatters();
  const sessions = useStudyStore((s) => s.sessions);
  const settings = useStudyStore((s) => s.settings);
  const subjects = useStudyStore((s) => s.subjects);
  const addManualSession = useStudyStore((s) => s.addManualSession);
  const deleteSession = useStudyStore((s) => s.deleteSession);
  const [manualMinutes, setManualMinutes] = useState(30);
  const [manualSubject, setManualSubject] = useState('');
  const [showLog, setShowLog] = useState(false);

  // Recomputed when the sessions change; the day boundary is read at render.
  const now = Date.now();
  const today = startOfDay(now);
  const data = useMemo(() => {
    const weekStart = addDays(now, -6);
    const prevWeekStart = addDays(now, -13);
    return {
      todayMs: sumFocus(sessions, today),
      weekMs: sumFocus(sessions, weekStart),
      prevWeekMs: sumFocus(sessions, prevWeekStart, weekStart),
      totalMs: sumFocus(sessions, 0),
      days: lastDays(sessions, now, 14),
      streak: computeStreak(sessions, now, settings.streakMinimumMinutes),
      bySubject: focusBySubject(sessions, addDays(now, -29)),
      byHour: focusByHour(sessions, addDays(now, -29)),
      completed: sessions.filter((s) => s.end >= weekStart && s.completed).length,
      started: sessions.filter((s) => s.end >= weekStart).length,
    };
    // `today` changes once a day and keys the memo on the day boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, settings.streakMinimumMinutes, today]);

  const goalMs = settings.dailyGoalMinutes * MINUTE_MS;
  const goalPct = Math.min(100, Math.round((data.todayMs / goalMs) * 100));
  const weekDelta = data.prevWeekMs > 0 ? Math.round(((data.weekMs - data.prevWeekMs) / data.prevWeekMs) * 100) : null;
  const maxDay = Math.max(goalMs, ...data.days.map((d) => d.focusMs), 1);
  const maxHour = Math.max(...data.byHour, 1);
  const maxSubject = Math.max(...data.bySubject.map((s) => s.focusMs), 1);
  const bestHour = data.byHour.some((v) => v > 0) ? data.byHour.indexOf(Math.max(...data.byHour)) : null;
  const todayHm = hoursAndMinutes(data.todayMs);
  const weekHm = hoursAndMinutes(data.weekMs);
  const totalHm = hoursAndMinutes(data.totalMs);
  const recent = [...sessions].sort((a, b) => b.end - a.end).slice(0, 30);

  return (
    <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05] p-5" aria-labelledby="study-metrics-title">
      <h2 id="study-metrics-title" className="text-base font-semibold text-txt-primary mb-4">{t('metrics.title')}</h2>

      <div className="grid grid-cols-2 desktop:grid-cols-4 gap-3 mb-5">
        <div className="rounded-xl bg-surface-base p-3">
          <div className="label-caps text-txt-tertiary">{t('metrics.today')}</div>
          <div className="mt-1 text-2xl font-semibold text-txt-primary tabular-nums">{t('metrics.hm', todayHm)}</div>
          <div className="mt-2 h-1.5 rounded-full bg-interactive-muted overflow-hidden" role="progressbar" aria-valuenow={goalPct} aria-valuemin={0} aria-valuemax={100} aria-label={t('metrics.goalProgress')}>
            <div className="h-full bg-study-focus transition-[width] duration-500" style={{ width: `${goalPct}%` }} />
          </div>
          <div className="mt-1 text-[11px] text-txt-tertiary">{t('metrics.ofGoal', { pct: goalPct, goal: settings.dailyGoalMinutes })}</div>
        </div>
        <div className="rounded-xl bg-surface-base p-3">
          <div className="label-caps text-txt-tertiary">{t('metrics.week')}</div>
          <div className="mt-1 text-2xl font-semibold text-txt-primary tabular-nums">{t('metrics.hm', weekHm)}</div>
          <div className={`mt-2 text-[11px] ${weekDelta === null ? 'text-txt-tertiary' : weekDelta >= 0 ? 'text-accent-mint' : 'text-accent-amber'}`}>
            {weekDelta === null ? t('metrics.noLastWeek') : t('metrics.vsLastWeek', { delta: weekDelta > 0 ? `+${weekDelta}` : `${weekDelta}` })}
          </div>
        </div>
        <div className="rounded-xl bg-surface-base p-3">
          <div className="label-caps text-txt-tertiary">{t('metrics.streak')}</div>
          <div className="mt-1 text-2xl font-semibold text-txt-primary tabular-nums">{t('metrics.days', { count: data.streak.current })}</div>
          <div className="mt-2 text-[11px] text-txt-tertiary">
            {t('metrics.bestStreak', { n: data.streak.best })}{data.streak.restDaysUsed > 0 ? ` · ${t('metrics.restUsed', { n: data.streak.restDaysUsed })}` : ''}
          </div>
        </div>
        <div className="rounded-xl bg-surface-base p-3">
          <div className="label-caps text-txt-tertiary">{t('metrics.total')}</div>
          <div className="mt-1 text-2xl font-semibold text-txt-primary tabular-nums">{t('metrics.hm', totalHm)}</div>
          <div className="mt-2 text-[11px] text-txt-tertiary">
            {t('metrics.completion', { done: data.completed, total: data.started })}
          </div>
        </div>
      </div>

      <div className="mb-5">
        <div className="flex items-center justify-between mb-2">
          <div className="label-caps text-txt-tertiary">{t('metrics.last14')}</div>
          <div className="flex items-center gap-1.5 text-[11px] text-txt-tertiary">
            <span className="inline-block w-3 border-t border-dashed border-accent-amber" aria-hidden="true" />
            {t('metrics.goalLine')}
          </div>
        </div>
        <div className="relative h-36">
          <div
            className="absolute inset-x-0 border-t border-dashed border-accent-amber/70 pointer-events-none"
            style={{ bottom: `calc(${(goalMs / maxDay) * 100}% * 0.86 + 18px)` }}
            aria-hidden="true"
          />
          <ol className="absolute inset-0 flex items-end gap-1" aria-label={t('metrics.last14')}>
            {data.days.map((day) => {
              const isToday = day.start === today;
              const pct = (day.focusMs / maxDay) * 86;
              const minutes = wholeMinutes(day.focusMs);
              const weekday = f.formatWeekdayNarrow(day.start);
              return (
                <li key={day.key} className="flex-1 flex flex-col items-center justify-end h-full min-w-0" title={`${f.formatWeekdayDate(day.start)}: ${t('metrics.minutes', { n: minutes })}`}>
                  <div
                    className={`w-full max-w-[28px] rounded-t-md transition-[height] duration-500 ${day.focusMs >= goalMs ? 'bg-study-break' : isToday ? 'bg-study-focus' : 'bg-accent-primary/70'}`}
                    style={{ height: `${Math.max(day.focusMs > 0 ? 2 : 0, pct)}%` }}
                  />
                  <span className={`mt-1 text-[10px] leading-[14px] ${isToday ? 'text-txt-primary font-semibold' : 'text-txt-tertiary'}`}>{weekday}</span>
                  <span className="sr-only">{t('metrics.minutes', { n: minutes })}</span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <div className="grid desktop:grid-cols-2 gap-5 mb-5">
        <div>
          <div className="label-caps text-txt-tertiary mb-2">{t('metrics.subjects')}</div>
          {data.bySubject.length === 0 ? (
            <p className="text-xs text-txt-tertiary">{t('metrics.empty')}</p>
          ) : (
            <ul className="space-y-2">
              {data.bySubject.slice(0, 8).map((s) => (
                <li key={s.subject ?? '∅'}>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-txt-primary truncate">{s.subject ?? t('plan.noSubject')}</span>
                    <span className="text-txt-tertiary tabular-nums">{t('metrics.hm', hoursAndMinutes(s.focusMs))}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-interactive-muted overflow-hidden">
                    <div className="h-full bg-accent-lavender" style={{ width: `${(s.focusMs / maxSubject) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <div className="label-caps text-txt-tertiary mb-2">{t('metrics.hours')}</div>
          <div className="flex items-end gap-[2px] h-16" aria-hidden="true">
            {data.byHour.map((value, hour) => (
              <div key={hour} className="flex-1 rounded-sm bg-accent-sky" style={{ height: `${Math.max(4, (value / maxHour) * 100)}%`, opacity: value > 0 ? 0.35 + 0.65 * (value / maxHour) : 0.12 }} title={`${hour}h`} />
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-txt-tertiary mt-1 tabular-nums" aria-hidden="true">
            {[0, 6, 12, 18, 23].map((hour) => <span key={hour}>{`${hour}h`}</span>)}
          </div>
          <p className="mt-2 text-xs text-txt-secondary">
            {bestHour === null ? t('metrics.empty') : t('metrics.bestHour', { from: bestHour, to: (bestHour + 1) % 24 })}
          </p>
        </div>
      </div>

      <div className="border-t border-white/[0.06] pt-4">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addManualSession(manualMinutes, manualSubject || null);
          }}
        >
          <div className="text-sm text-txt-primary w-full desktop:w-auto desktop:mr-2 desktop:self-center">{t('metrics.manual')}</div>
          <label className="flex flex-col text-[11px] text-txt-tertiary">
            {t('metrics.manualMinutes')}
            <input type="number" min={1} max={720} value={manualMinutes} onChange={(e) => setManualMinutes(Number(e.target.value))} className="input-standard mt-1 w-20 rounded-lg px-2 py-1.5 text-sm tabular-nums" />
          </label>
          <label className="flex flex-col text-[11px] text-txt-tertiary">
            {t('plan.subject')}
            <select value={manualSubject} onChange={(e) => setManualSubject(e.target.value)} className="input-standard mt-1 rounded-lg px-2 py-1.5 text-sm">
              <option value="">{t('plan.noSubject')}</option>
              {subjects.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <button type="submit" className="btn-primary rounded-lg px-3 py-1.5 text-sm">{t('metrics.addManual')}</button>
          <button type="button" onClick={() => setShowLog((v) => !v)} aria-expanded={showLog} className="ml-auto text-xs text-txt-tertiary hover:text-txt-primary">
            {showLog ? t('metrics.hideLog') : t('metrics.showLog', { n: sessions.length })}
          </button>
        </form>
        {showLog && (
          <ul className="mt-3 max-h-64 overflow-y-auto space-y-1 pr-1">
            {recent.length === 0 && <li className="text-xs text-txt-tertiary">{t('metrics.empty')}</li>}
            {recent.map((s) => (
              <li key={s.id} className="group flex items-center gap-3 rounded-lg px-2 py-1.5 text-xs hover:bg-interactive-hover">
                <span className="text-txt-tertiary tabular-nums w-28 flex-shrink-0">{f.formatDateTime(s.end)}</span>
                <span className="flex-1 min-w-0 truncate text-txt-primary">{s.subject ?? t('plan.noSubject')}</span>
                <span className="text-txt-secondary tabular-nums">{t('metrics.minutes', { n: wholeMinutes(s.focusMs) })}</span>
                <span className="w-16 text-right text-txt-tertiary">{s.completed ? t('metrics.completed') : t('metrics.partial')}</span>
                <button type="button" onClick={() => deleteSession(s.id)} className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-txt-tertiary hover:text-accent-rose" aria-label={t('metrics.deleteSession')}>
                  {t('metrics.delete')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
