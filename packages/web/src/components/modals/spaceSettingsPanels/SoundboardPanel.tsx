import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SOUNDBOARD_FILE_ACCEPT,
  SOUNDBOARD_MAX_SOUNDS,
  SOUNDBOARD_MAX_FILE_BYTES,
  SOUNDBOARD_MAX_DURATION_MS,
  SOUNDBOARD_NAME_MAX_LENGTH,
  SOUNDBOARD_VOLUME_DEFAULT,
  normalizeSoundboardName,
  type SoundboardSound,
} from '@backspace/shared';
import { useSpaceStore } from '../../../stores/spaceStore';
import { useUIStore } from '../../../stores/uiStore';
import { useSoundboardStore, soundboardKey } from '../../../stores/soundboardStore';
import { useTransferStore } from '../../../stores/transferStore';
import { waitForTransferAttachment } from '../../../utils/waitForTransfer';
import { getApiForOrigin } from '../../../utils/crossStoreResolvers';
import { hasPermissionBit, PermissionBits } from '../../../utils/permissions';
import { describeError } from '../../../i18n/errors';
import { useFormatters } from '../../../i18n/formatters';
import { AudioManager } from '../../../audio/AudioManager';
import { previewSoundboardSound, forgetSoundboardSound } from '../../../utils/soundboardPlayback';
import {
  checkSoundFileBasics,
  checkSoundDuration,
  defaultSoundName,
  hasSoundboardRoom,
  type SoundFileProblem,
} from '../../../utils/soundboardFile';
import { SoundEmojiButton } from './SoundEmojiButton';

const PLAY_ICON = 'M8 5v14l11-7z';
const TRASH_ICON = 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z';

const SLIDER_CLASS = 'w-full h-1.5 rounded-full appearance-none cursor-pointer disabled:cursor-not-allowed [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-txt-primary [&::-webkit-slider-thumb]:shadow-md';

function sliderBackground(value: number): React.CSSProperties {
  return {
    background: `linear-gradient(to right, rgb(var(--accent-primary)) 0%, rgb(var(--accent-primary)) ${value}%, rgb(var(--interactive-muted)) ${value}%, rgb(var(--interactive-muted)) 100%)`,
  };
}

/** A file picked for upload that passed the client-side checks. */
interface PendingSound {
  file: File;
  buffer: AudioBuffer;
}

function useProblemText(): (problem: SoundFileProblem) => string {
  const { t } = useTranslation(['spaces']);
  const f = useFormatters();
  return (problem) => {
    switch (problem.kind) {
      case 'wrongType': return t('spaces:settings.soundboard.problems.wrongType');
      case 'tooLarge': return t('spaces:settings.soundboard.problems.tooLarge', { kb: f.formatNumber(problem.maxKb) });
      case 'undecodable': return t('spaces:settings.soundboard.problems.undecodable');
      case 'tooLong': return t('spaces:settings.soundboard.problems.tooLong', {
        seconds: f.formatNumber(problem.seconds),
        max: f.formatNumber(problem.maxSeconds),
      });
    }
  };
}

/**
 * Space Settings > Soundboard: add, preview, rename, re-emoji, re-volume and
 * delete the space's sounds. Every request goes to the space's own instance
 * (`getApiForOrigin(space._instanceOrigin)`), the upload included, because the
 * sounds are stored and served there. The tab is shown only to holders of
 * MANAGE_SOUNDBOARD; the server checks it again on every write.
 */
export function SoundboardPanel({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const problemText = useProblemText();
  const space = useSpaceStore((s) => s.spaces.find((x) => x.id === spaceId));
  const spacePerms = useSpaceStore((s) => s.spacePermissions.get(spaceId));
  const canManage = hasPermissionBit(spacePerms, PermissionBits.MANAGE_SOUNDBOARD);
  const origin = space?._instanceOrigin ?? '';
  const entry = useSoundboardStore((s) => s.bySpace[soundboardKey(origin, spaceId)]);
  const load = useSoundboardStore((s) => s.load);
  const upsertSound = useSoundboardStore((s) => s.upsertSound);
  const removeSound = useSoundboardStore((s) => s.removeSound);
  const addToast = useUIStore((s) => s.addToast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingSound | null>(null);
  const [checking, setChecking] = useState(false);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string | null>(null);
  const [volume, setVolume] = useState(SOUNDBOARD_VOLUME_DEFAULT);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    load(origin, spaceId, { force: true }).catch(() => { /* the error state renders below */ });
  }, [origin, spaceId, load]);

  const sounds = entry?.sounds ?? [];
  const roomLeft = hasSoundboardRoom(sounds.length);

  const resetForm = () => {
    setPending(null);
    setName('');
    setEmoji(null);
    setVolume(SOUNDBOARD_VOLUME_DEFAULT);
    setFormError('');
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;
    setFormError('');
    setPending(null);
    const basic = checkSoundFileBasics({ name: file.name, size: file.size, type: file.type });
    if (basic) {
      setFormError(problemText(basic));
      return;
    }
    setChecking(true);
    try {
      const buffer = await AudioManager.getInstance().decodeFile(await file.arrayBuffer());
      const durationProblem = checkSoundDuration(buffer.duration);
      if (durationProblem) {
        setFormError(problemText(durationProblem));
        return;
      }
      setPending({ file, buffer });
      setName((current) => current || defaultSoundName(file.name));
    } catch {
      setFormError(problemText({ kind: 'undecodable' }));
    } finally {
      setChecking(false);
    }
  };

  const handlePreviewPending = () => {
    if (!pending) return;
    void AudioManager.getInstance().playDecoded(pending.buffer, volume / 100);
  };

  const normalizedName = normalizeSoundboardName(name);
  const canSubmit = !!pending && normalizedName.length > 0 && !uploading && roomLeft && canManage;

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pending || !canSubmit) return;
    setUploading(true);
    setFormError('');
    try {
      const transferId = await useTransferStore.getState().startUpload(pending.file, {
        tray: false,
        origin: origin || undefined,
      });
      const { attachmentId } = await waitForTransferAttachment(transferId);
      const sound = await getApiForOrigin(origin).soundboard.create(spaceId, {
        attachmentId,
        name: normalizedName,
        emoji,
        volume,
      });
      upsertSound(origin, sound);
      addToast(t('spaces:settings.soundboard.added', { name: sound.name }), 'success');
      resetForm();
    } catch (err) {
      setFormError(describeError(err));
    } finally {
      setUploading(false);
    }
  };

  if (!space) return null;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-title font-semibold text-txt-primary">{t('spaces:settings.soundboard.title')}</h2>
        <p className="text-sm text-txt-secondary mt-1">{t('spaces:settings.soundboard.description')}</p>
      </div>

      {/* Add a sound */}
      <form onSubmit={handleUpload} className="rounded-lg bg-glass-highlight border border-glass-border p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="label-caps text-txt-tertiary">{t('spaces:settings.soundboard.addTitle')}</div>
          <div className="text-xs text-txt-tertiary tabular-nums">
            {t('spaces:settings.soundboard.usage', { used: f.formatNumber(sounds.length), max: f.formatNumber(SOUNDBOARD_MAX_SOUNDS) })}
          </div>
        </div>

        {!roomLeft ? (
          <p className="text-sm text-txt-warning">{t('spaces:settings.soundboard.limitReached', { max: f.formatNumber(SOUNDBOARD_MAX_SOUNDS) })}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept={SOUNDBOARD_FILE_ACCEPT}
                onChange={handleFileSelected}
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading || checking || !canManage}
                className="px-3 py-2 rounded-md bg-surface-input text-sm text-txt-primary hover:bg-interactive-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {checking ? t('spaces:settings.soundboard.checking') : t('spaces:settings.soundboard.chooseFile')}
              </button>
              <div className="min-w-0 flex-1 text-xs text-txt-tertiary">
                {pending ? (
                  <span className="text-txt-secondary truncate block">
                    {t('spaces:settings.soundboard.pickedFile', {
                      name: pending.file.name,
                      seconds: f.formatNumber(Math.round(pending.buffer.duration * 10) / 10),
                    })}
                  </span>
                ) : (
                  t('spaces:settings.soundboard.fileHint', {
                    seconds: f.formatNumber(SOUNDBOARD_MAX_DURATION_MS / 1000),
                    kb: f.formatNumber(SOUNDBOARD_MAX_FILE_BYTES / 1024),
                  })
                )}
              </div>
            </div>

            {pending && (
              <div className="space-y-3">
                <div className="flex items-end gap-3">
                  <SoundEmojiButton
                    emoji={emoji}
                    onChange={setEmoji}
                    disabled={uploading}
                    label={t('spaces:settings.soundboard.emojiLabel')}
                  />
                  <label className="flex-1 min-w-0">
                    <span className="block text-xs text-txt-secondary mb-1">{t('spaces:settings.soundboard.nameLabel')}</span>
                    <input
                      type="text"
                      value={name}
                      maxLength={SOUNDBOARD_NAME_MAX_LENGTH}
                      onChange={(e) => setName(e.target.value)}
                      disabled={uploading}
                      className="input-standard w-full"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handlePreviewPending}
                    disabled={uploading}
                    aria-label={t('spaces:settings.soundboard.preview')}
                    title={t('spaces:settings.soundboard.preview')}
                    className="w-10 h-10 flex-shrink-0 rounded-lg bg-surface-input flex items-center justify-center text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover disabled:opacity-50 transition-colors"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={PLAY_ICON} /></svg>
                  </button>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="soundboard-new-volume" className="text-xs text-txt-secondary">{t('spaces:settings.soundboard.volumeLabel')}</label>
                    <span className="text-xs text-txt-tertiary tabular-nums">{f.formatPercent(volume)}</span>
                  </div>
                  <input
                    id="soundboard-new-volume"
                    type="range"
                    min={0}
                    max={100}
                    value={volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    disabled={uploading}
                    className={SLIDER_CLASS}
                    style={sliderBackground(volume)}
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={resetForm}
                    disabled={uploading}
                    className="px-3 py-2 rounded-md text-sm text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover transition-colors"
                  >
                    {t('common:actions.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={!canSubmit}
                    className="px-4 py-2 rounded-md bg-accent-primary hover:bg-accent-primary-hover text-sm font-semibold text-txt-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {uploading ? t('spaces:settings.soundboard.uploading') : t('spaces:settings.soundboard.upload')}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {formError && <p className="text-sm text-txt-danger" role="alert">{formError}</p>}
      </form>

      {/* Existing sounds */}
      <div>
        <div className="label-caps text-txt-tertiary mb-2">{t('spaces:settings.soundboard.listTitle')}</div>
        {!entry || (entry.status === 'loading' && sounds.length === 0) ? (
          <p className="text-sm text-txt-tertiary" role="status">{t('common:states.loading')}</p>
        ) : entry.status === 'error' && sounds.length === 0 ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-txt-danger">{t('spaces:settings.soundboard.loadFailed')}</p>
            <button
              onClick={() => { load(origin, spaceId, { force: true }).catch(() => { /* shown above */ }); }}
              className="px-3 py-1.5 rounded-md bg-surface-input text-xs text-txt-primary hover:bg-interactive-hover transition-colors"
            >
              {t('spaces:settings.soundboard.retry')}
            </button>
          </div>
        ) : sounds.length === 0 ? (
          <p className="text-sm text-txt-tertiary">{t('spaces:settings.soundboard.empty')}</p>
        ) : (
          <ul className="space-y-2">
            {sounds.map((sound) => (
              <SoundRow
                key={sound.id}
                sound={sound}
                origin={origin}
                spaceId={spaceId}
                canManage={canManage}
                onSaved={(updated) => upsertSound(origin, updated)}
                onDeleted={() => {
                  forgetSoundboardSound(origin, sound);
                  removeSound(origin, spaceId, sound.id);
                }}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

interface SoundRowProps {
  sound: SoundboardSound;
  origin: string;
  spaceId: string;
  canManage: boolean;
  onSaved: (sound: SoundboardSound) => void;
  onDeleted: () => void;
}

/** One stored sound: preview, emoji, name and volume edited in place, delete with a confirm step. */
function SoundRow({ sound, origin, spaceId, canManage, onSaved, onDeleted }: SoundRowProps) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const addToast = useUIStore((s) => s.addToast);
  const [name, setName] = useState(sound.name);
  const [volume, setVolume] = useState(sound.volume);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');

  // Another manager's edit arrives through the store; follow it unless this
  // row is mid-save.
  useEffect(() => {
    if (!saving) {
      setName(sound.name);
      setVolume(sound.volume);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sound.name, sound.volume]);

  const save = async (patch: { name?: string; emoji?: string | null; volume?: number }) => {
    setSaving(true);
    setError('');
    try {
      const updated = await getApiForOrigin(origin).soundboard.update(spaceId, sound.id, patch);
      onSaved(updated);
    } catch (err) {
      setError(describeError(err));
      setName(sound.name);
      setVolume(sound.volume);
    } finally {
      setSaving(false);
    }
  };

  const commitName = () => {
    const normalized = normalizeSoundboardName(name);
    if (normalized === sound.name) {
      setName(sound.name);
      return;
    }
    if (normalized.length === 0) {
      setName(sound.name);
      return;
    }
    void save({ name: normalized });
  };

  const commitVolume = () => {
    if (volume !== sound.volume) void save({ volume });
  };

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await getApiForOrigin(origin).soundboard.delete(spaceId, sound.id);
      onDeleted();
      addToast(t('spaces:settings.soundboard.deleted', { name: sound.name }), 'success');
    } catch (err) {
      setError(describeError(err));
      setSaving(false);
      setConfirmDelete(false);
    }
  };

  const durationSeconds = f.formatNumber(Math.round(sound.durationMs / 100) / 10);

  return (
    <li className="rounded-lg bg-glass-highlight border border-glass-border p-3">
      <div className="flex items-center gap-3">
        <SoundEmojiButton
          emoji={sound.emoji}
          onChange={(next) => void save({ emoji: next })}
          disabled={!canManage || saving}
          label={t('spaces:settings.soundboard.emojiFor', { name: sound.name })}
        />
        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={name}
              maxLength={SOUNDBOARD_NAME_MAX_LENGTH}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
              disabled={!canManage || saving}
              aria-label={t('spaces:settings.soundboard.nameFor', { name: sound.name })}
              className="input-standard flex-1 min-w-0 py-1.5"
            />
            <span className="text-xs text-txt-tertiary tabular-nums flex-shrink-0">
              {t('spaces:settings.soundboard.duration', { seconds: durationSeconds })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              onPointerUp={commitVolume}
              onKeyUp={commitVolume}
              onBlur={commitVolume}
              disabled={!canManage || saving}
              aria-label={t('spaces:settings.soundboard.volumeFor', { name: sound.name })}
              className={SLIDER_CLASS}
              style={sliderBackground(volume)}
            />
            <span className="w-10 text-right text-xs text-txt-tertiary tabular-nums flex-shrink-0">{f.formatPercent(volume)}</span>
          </div>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            type="button"
            onClick={() => previewSoundboardSound(origin, { ...sound, volume })}
            aria-label={t('spaces:settings.soundboard.previewNamed', { name: sound.name })}
            title={t('spaces:settings.soundboard.preview')}
            className="w-8 h-8 rounded-md flex items-center justify-center text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={PLAY_ICON} /></svg>
          </button>
          {canManage && (
            <button
              type="button"
              onClick={handleDelete}
              onBlur={() => setConfirmDelete(false)}
              disabled={saving}
              aria-label={confirmDelete
                ? t('spaces:settings.soundboard.confirmDelete')
                : t('spaces:settings.soundboard.deleteNamed', { name: sound.name })}
              title={confirmDelete ? t('spaces:settings.soundboard.confirmDelete') : t('spaces:settings.soundboard.delete')}
              className={confirmDelete
                ? 'h-8 px-2 rounded-md bg-accent-rose/20 text-txt-danger text-xs font-semibold transition-colors'
                : 'w-8 h-8 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-danger hover:bg-accent-rose/10 disabled:opacity-50 transition-colors'}
            >
              {confirmDelete ? t('spaces:settings.soundboard.confirmDelete') : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={TRASH_ICON} /></svg>
              )}
            </button>
          )}
        </div>
      </div>
      {error && <p className="mt-2 text-xs text-txt-danger" role="alert">{error}</p>}
    </li>
  );
}
