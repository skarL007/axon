import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore } from '../../stores/studyStore';

/**
 * Check-in and plan: the subject you are on, what this sitting is for (the
 * goal said out loud at the start, like the study-room check-ins), and a task
 * list with pomodoro estimates.
 */
export function StudyPlanCard() {
  const { t } = useTranslation('study');
  const subjects = useStudyStore((s) => s.subjects);
  const currentSubject = useStudyStore((s) => s.currentSubject);
  const setCurrentSubject = useStudyStore((s) => s.setCurrentSubject);
  const addSubject = useStudyStore((s) => s.addSubject);
  const removeSubject = useStudyStore((s) => s.removeSubject);
  const sessionGoal = useStudyStore((s) => s.sessionGoal);
  const setSessionGoal = useStudyStore((s) => s.setSessionGoal);
  const tasks = useStudyStore((s) => s.tasks);
  const currentTaskId = useStudyStore((s) => s.currentTaskId);
  const addTask = useStudyStore((s) => s.addTask);
  const toggleTask = useStudyStore((s) => s.toggleTask);
  const removeTask = useStudyStore((s) => s.removeTask);
  const setCurrentTask = useStudyStore((s) => s.setCurrentTask);
  const clearDoneTasks = useStudyStore((s) => s.clearDoneTasks);
  const [subjectDraft, setSubjectDraft] = useState('');
  const [taskDraft, setTaskDraft] = useState('');
  const [estimate, setEstimate] = useState(1);

  const open = tasks.filter((task) => !task.done);
  const done = tasks.filter((task) => task.done);
  const plannedRounds = open.reduce((sum, task) => sum + Math.max(0, task.estimate - task.spent), 0);

  return (
    <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05] p-5 space-y-5" aria-labelledby="study-plan-title">
      <h2 id="study-plan-title" className="text-base font-semibold text-txt-primary">{t('plan.title')}</h2>

      <div>
        <div className="label-caps text-txt-tertiary mb-2">{t('plan.subject')}</div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={currentSubject === null}
            onClick={() => setCurrentSubject(null)}
            className={`rounded-full px-3 py-1 text-xs transition-colors ${currentSubject === null ? 'bg-accent-primary text-white' : 'bg-surface-base text-txt-secondary hover:text-txt-primary'}`}
          >
            {t('plan.noSubject')}
          </button>
          {subjects.map((subject) => (
            <span key={subject} className={`group inline-flex items-center rounded-full text-xs transition-colors ${currentSubject === subject ? 'bg-accent-primary text-white' : 'bg-surface-base text-txt-secondary'}`}>
              <button type="button" aria-pressed={currentSubject === subject} onClick={() => setCurrentSubject(subject)} className="pl-3 pr-1.5 py-1 hover:text-txt-primary">
                {subject}
              </button>
              <button
                type="button"
                onClick={() => removeSubject(subject)}
                className="pr-2 py-1 opacity-50 hover:opacity-100"
                aria-label={t('plan.removeSubject', { subject })}
                title={t('plan.removeSubject', { subject })}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addSubject(subjectDraft);
            setSubjectDraft('');
          }}
        >
          <input
            value={subjectDraft}
            onChange={(e) => setSubjectDraft(e.target.value)}
            maxLength={40}
            placeholder={t('plan.subjectPlaceholder')}
            aria-label={t('plan.addSubject')}
            className="input-standard flex-1 min-w-0 rounded-lg px-3 py-2 text-sm"
          />
          <button type="submit" disabled={!subjectDraft.trim()} className="btn-primary rounded-lg px-3 text-sm disabled:opacity-40">
            {t('plan.add')}
          </button>
        </form>
      </div>

      <div>
        <label htmlFor="study-goal" className="label-caps text-txt-tertiary mb-2 block">{t('plan.goal')}</label>
        <input
          id="study-goal"
          value={sessionGoal}
          onChange={(e) => setSessionGoal(e.target.value)}
          maxLength={120}
          placeholder={t('plan.goalPlaceholder')}
          className="input-standard w-full rounded-lg px-3 py-2 text-sm"
        />
        <p className="mt-1 text-[11px] text-txt-tertiary">{t('plan.goalHint')}</p>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <div className="label-caps text-txt-tertiary">{t('plan.tasks')}</div>
          {plannedRounds > 0 && <span className="text-[11px] text-txt-tertiary tabular-nums">{t('plan.roundsLeft', { n: plannedRounds })}</span>}
        </div>
        <form
          className="flex gap-2 mb-2"
          onSubmit={(e) => {
            e.preventDefault();
            addTask(taskDraft, estimate);
            setTaskDraft('');
            setEstimate(1);
          }}
        >
          <input
            value={taskDraft}
            onChange={(e) => setTaskDraft(e.target.value)}
            maxLength={120}
            placeholder={t('plan.taskPlaceholder')}
            aria-label={t('plan.addTask')}
            className="input-standard flex-1 min-w-0 rounded-lg px-3 py-2 text-sm"
          />
          <label className="flex items-center gap-1 rounded-lg bg-surface-input px-2 text-xs text-txt-secondary" title={t('plan.estimate')}>
            <span aria-hidden="true">🍅</span>
            <span className="sr-only">{t('plan.estimate')}</span>
            <input
              type="number"
              min={1}
              max={12}
              value={estimate}
              onChange={(e) => setEstimate(Number(e.target.value))}
              className="input-embedded w-9 bg-transparent py-2 tabular-nums"
            />
          </label>
          <button type="submit" disabled={!taskDraft.trim()} className="btn-primary rounded-lg px-3 text-sm disabled:opacity-40">
            {t('plan.add')}
          </button>
        </form>
        {tasks.length === 0 ? (
          <p className="text-xs text-txt-tertiary py-2">{t('plan.noTasks')}</p>
        ) : (
          <ul className="space-y-1">
            {[...open, ...done].map((task) => {
              const current = task.id === currentTaskId;
              return (
                <li
                  key={task.id}
                  className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 ${current ? 'bg-accent-primary/10 ring-1 ring-accent-primary/40' : 'hover:bg-interactive-hover'}`}
                >
                  <input
                    type="checkbox"
                    checked={task.done}
                    onChange={() => toggleTask(task.id)}
                    aria-label={t('plan.markDone', { task: task.text })}
                    className="h-4 w-4 accent-accent-primary flex-shrink-0"
                  />
                  <button
                    type="button"
                    onClick={() => setCurrentTask(current ? null : task.id)}
                    disabled={task.done}
                    className={`flex-1 min-w-0 text-left text-sm truncate ${task.done ? 'line-through text-txt-tertiary' : 'text-txt-primary'}`}
                    title={current ? t('plan.currentTask') : t('plan.makeCurrent')}
                    aria-pressed={current}
                  >
                    {task.text}
                  </button>
                  <span className="text-[11px] text-txt-tertiary tabular-nums flex-shrink-0" title={t('plan.progress')}>
                    🍅 {task.spent}/{task.estimate}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeTask(task.id)}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-txt-tertiary hover:text-accent-rose px-1"
                    aria-label={t('plan.removeTask', { task: task.text })}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {done.length > 0 && (
          <button type="button" onClick={clearDoneTasks} className="mt-2 text-xs text-txt-tertiary hover:text-txt-primary">
            {t('plan.clearDone', { n: done.length })}
          </button>
        )}
      </div>
    </section>
  );
}
