import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SpaceEvent, UpdateSpaceEventRequest } from '@backspace/shared';
import {
  SPACE_EVENT_DESCRIPTION_MAX_LENGTH,
  SPACE_EVENT_OPEN_ENDED_LIVE_MS,
  SPACE_EVENT_TITLE_MAX_LENGTH,
  normalizeSpaceEventDescription,
  normalizeSpaceEventTitle,
} from '@backspace/shared/src/constants';
import { Modal } from '../ui/Modal';
import { useUIStore } from '../../stores/uiStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useEventStore, useSpaceEventsEntry } from '../../stores/eventStore';
import { describeError } from '../../i18n/errors';
import { fromDateTimeLocalValue, schedulableVoiceChannels, toDateTimeLocalValue } from '../../utils/spaceEventActions';

const HOUR_MS = 60 * 60 * 1000;
const OPEN_ENDED_HOURS = Math.round(SPACE_EVENT_OPEN_ENDED_LIVE_MS / HOUR_MS);
/** Show the "characters left" hint once the description gets this close to the limit. */
const DESCRIPTION_HINT_THRESHOLD = 100;

/** The next whole hour at least 30 minutes away: a sensible default start. */
function defaultStart(now: number): number {
  const d = new Date(now + 30 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return d.getTime() + HOUR_MS;
}

interface FormState {
  title: string;
  description: string;
  channelId: string;
  start: string;
  end: string;
}

/**
 * Create or edit a scheduled session (glass-modal tier, input-standard
 * fields). Opened with `{ spaceId }` to create, `{ spaceId, eventId }` to
 * edit. The client checks what it can (title, channel, start in the future,
 * end after start) and the space's instance decides; its refusals are shown
 * with `describeError`. An edit sends only the fields that changed, so
 * editing a live session never re-sends its past start.
 */
export function SpaceEventEditorModal() {
  const { t } = useTranslation(['spaces', 'common', 'errors']);
  const activeModal = useUIStore((s) => s.activeModal);
  const modalData = useUIStore((s) => s.modalData);
  const openModal = useUIStore((s) => s.openModal);
  const closeModal = useUIStore((s) => s.closeModal);
  const channels = useSpaceStore((s) => s.channels);
  const channelPermissions = useSpaceStore((s) => s.channelPermissions);
  const createEvent = useEventStore((s) => s.createEvent);
  const updateEvent = useEventStore((s) => s.updateEvent);

  const isOpen = activeModal === 'spaceEventEditor';
  const spaceId = typeof modalData.spaceId === 'string' ? modalData.spaceId : null;
  const eventId = typeof modalData.eventId === 'string' ? modalData.eventId : null;
  const entry = useSpaceEventsEntry(isOpen ? spaceId : null);
  const editing: SpaceEvent | null = eventId ? entry?.events.find((e) => e.id === eventId) ?? null : null;

  const choices = useMemo(() => {
    const allowed = schedulableVoiceChannels(channels, channelPermissions);
    // The session's own channel stays selectable when editing, even where the
    // viewer (its creator) could not schedule a new one.
    if (editing && !allowed.some((c) => c.id === editing.channelId)) {
      const own = channels.find((c) => c.id === editing.channelId);
      if (own) return [own, ...allowed];
    }
    return allowed;
  }, [channels, channelPermissions, editing]);

  const [form, setForm] = useState<FormState>({ title: '', description: '', channelId: '', start: '', end: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Fill the form each time the dialog opens, from the session being edited
  // or with defaults for a new one.
  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setSaving(false);
    if (editing) {
      setForm({
        title: editing.title,
        description: editing.description,
        channelId: editing.channelId,
        start: toDateTimeLocalValue(editing.startsAt),
        end: editing.endsAt !== null ? toDateTimeLocalValue(editing.endsAt) : '',
      });
    } else {
      const preferred = typeof modalData.channelId === 'string' ? modalData.channelId : '';
      setForm({
        title: '',
        description: '',
        channelId: choices.some((c) => c.id === preferred) ? preferred : choices[0]?.id ?? '',
        start: toDateTimeLocalValue(defaultStart(Date.now())),
        end: '',
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on open and when the edited session first arrives; re-running on every WS update would overwrite what the user is typing
  }, [isOpen, editing?.id]);

  const backToAgenda = () => {
    if (spaceId) openModal('spaceEvents', { spaceId });
    else closeModal();
  };

  const update = (patch: Partial<FormState>) => setForm((prev) => ({ ...prev, ...patch }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spaceId || saving) return;
    setError('');

    const title = normalizeSpaceEventTitle(form.title);
    if (!title) {
      setError(t('spaces:events.editor.errors.titleRequired'));
      return;
    }
    if (!form.channelId) {
      setError(t('spaces:events.editor.errors.channelRequired'));
      return;
    }
    const startsAt = fromDateTimeLocalValue(form.start);
    if (startsAt === null) {
      setError(t('spaces:events.editor.errors.startRequired'));
      return;
    }
    // Compared as the field shows it (to the minute): a stored start with
    // seconds is not "changed" because the input cannot show them.
    const startChanged = !editing || form.start !== toDateTimeLocalValue(editing.startsAt);
    const endChanged = !editing || form.end !== (editing.endsAt !== null ? toDateTimeLocalValue(editing.endsAt) : '');
    if (startChanged && startsAt <= Date.now()) {
      setError(t('spaces:events.editor.errors.startInPast'));
      return;
    }
    const endsAt = form.end ? fromDateTimeLocalValue(form.end) : null;
    if (form.end && endsAt === null) {
      setError(t('spaces:events.editor.errors.endBeforeStart'));
      return;
    }
    const effectiveStart = startChanged || !editing ? startsAt : editing.startsAt;
    if (endsAt !== null && endsAt <= effectiveStart) {
      setError(t('spaces:events.editor.errors.endBeforeStart'));
      return;
    }
    const description = normalizeSpaceEventDescription(form.description);

    setSaving(true);
    try {
      if (editing) {
        const patch: UpdateSpaceEventRequest = {};
        if (title !== editing.title) patch.title = title;
        if (description !== editing.description) patch.description = description;
        if (form.channelId !== editing.channelId) patch.channelId = form.channelId;
        if (startChanged) patch.startsAt = startsAt;
        if (endChanged) patch.endsAt = endsAt;
        if (Object.keys(patch).length > 0) await updateEvent(spaceId, editing.id, patch);
      } else {
        await createEvent(spaceId, { channelId: form.channelId, title, description, startsAt, endsAt });
      }
      backToAgenda();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || !spaceId) return null;

  // The session being edited was cancelled or ended while the dialog was open.
  if (eventId && !editing) {
    return (
      <Modal isOpen onClose={backToAgenda} title={t('spaces:events.editor.editTitle')} maxWidth="max-w-lg" mobileStyle="sheet">
        <p className="text-sm text-txt-secondary" role="alert">{t('errors:event_not_found')}</p>
      </Modal>
    );
  }

  const descriptionLeft = SPACE_EVENT_DESCRIPTION_MAX_LENGTH - form.description.length;
  const minStart = toDateTimeLocalValue(Date.now());

  return (
    <Modal
      isOpen
      onClose={backToAgenda}
      title={editing ? t('spaces:events.editor.editTitle') : t('spaces:events.editor.createTitle')}
      maxWidth="max-w-lg"
      mobileStyle="sheet"
    >
      <form onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="mb-3 p-2 bg-accent-rose/10 border border-accent-rose/30 rounded text-txt-danger text-sm" role="alert">
            {error}
          </div>
        )}

        {choices.length === 0 ? (
          <p className="mb-4 text-sm text-txt-secondary">{t('spaces:events.editor.noChannels')}</p>
        ) : (
          <>
            <div className="mb-4">
              <label htmlFor="space-event-title" className="field-label">
                {t('spaces:events.editor.titleLabel')}
              </label>
              <input
                id="space-event-title"
                type="text"
                value={form.title}
                onChange={(e) => update({ title: e.target.value })}
                maxLength={SPACE_EVENT_TITLE_MAX_LENGTH}
                className="input-standard w-full rounded-lg"
                placeholder={t('spaces:events.editor.titlePlaceholder')}
                autoFocus
                required
              />
            </div>

            <div className="mb-4">
              <label htmlFor="space-event-channel" className="field-label">
                {t('spaces:events.editor.channelLabel')}
              </label>
              <select
                id="space-event-channel"
                value={form.channelId}
                onChange={(e) => update({ channelId: e.target.value })}
                className="input-standard w-full rounded-lg"
              >
                {choices.map((channel) => (
                  <option key={channel.id} value={channel.id}>{channel.name}</option>
                ))}
              </select>
            </div>

            <div className="mb-4 grid grid-cols-1 desktop:grid-cols-2 gap-3">
              <div>
                <label htmlFor="space-event-start" className="field-label">
                  {t('spaces:events.editor.startLabel')}
                </label>
                <input
                  id="space-event-start"
                  type="datetime-local"
                  value={form.start}
                  min={editing && editing.startsAt <= Date.now() ? undefined : minStart}
                  onChange={(e) => update({ start: e.target.value })}
                  className="input-standard w-full rounded-lg"
                  required
                />
              </div>
              <div>
                <label htmlFor="space-event-end" className="field-label">
                  {t('spaces:events.editor.endLabel')}
                </label>
                <div className="flex items-center gap-1">
                  <input
                    id="space-event-end"
                    type="datetime-local"
                    value={form.end}
                    min={form.start || minStart}
                    onChange={(e) => update({ end: e.target.value })}
                    className="input-standard w-full rounded-lg"
                  />
                  {form.end && (
                    <button
                      type="button"
                      onClick={() => update({ end: '' })}
                      className="p-1.5 text-txt-tertiary hover:text-txt-primary transition-colors flex-shrink-0"
                      aria-label={t('spaces:events.editor.clearEnd')}
                      title={t('spaces:events.editor.clearEnd')}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
            <p className="-mt-2 mb-4 text-xs text-txt-tertiary">
              {t('spaces:events.editor.endHint', { count: OPEN_ENDED_HOURS })}
            </p>

            <div className="mb-4">
              <label htmlFor="space-event-description" className="field-label">
                {t('spaces:events.editor.descriptionLabel')}
              </label>
              <textarea
                id="space-event-description"
                value={form.description}
                onChange={(e) => update({ description: e.target.value })}
                maxLength={SPACE_EVENT_DESCRIPTION_MAX_LENGTH}
                rows={4}
                className="input-standard w-full rounded-lg resize-y min-h-[88px]"
                placeholder={t('spaces:events.editor.descriptionPlaceholder')}
              />
              {descriptionLeft <= DESCRIPTION_HINT_THRESHOLD && (
                <p className={`mt-1 text-xs ${descriptionLeft === 0 ? 'text-txt-warning' : 'text-txt-tertiary'}`}>
                  {t('spaces:events.editor.charactersLeft', { count: descriptionLeft })}
                </p>
              )}
            </div>
          </>
        )}

        <div className="sticky bottom-0 z-10 pointer-events-none">
          <div className="flex justify-center pt-3 pb-1">
            <div className="glass-bubble rounded-full px-3 py-2 flex items-center gap-3 pointer-events-auto">
              <button
                type="button"
                onClick={backToAgenda}
                className="px-3 py-1 text-sm text-txt-tertiary hover:text-txt-secondary transition-colors"
              >
                {t('common:actions.cancel')}
              </button>
              <button
                type="submit"
                disabled={saving || choices.length === 0}
                className="btn-primary px-4 py-1.5 text-sm rounded-full"
              >
                {saving
                  ? t('spaces:events.editor.submitting')
                  : editing ? t('spaces:events.editor.submitSave') : t('spaces:events.editor.submitCreate')}
              </button>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}
