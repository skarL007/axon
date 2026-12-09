import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EMOJI_FILE_ACCEPT,
  EMOJI_FILE_MIME_TYPES,
  EMOJI_MAX_FILE_BYTES,
  EMOJI_MAX_PER_SPACE,
  EMOJI_NAME_MAX_LENGTH,
  EMOJI_NAME_MIN_LENGTH,
  isValidEmojiName,
  type SpaceEmoji,
} from '@backspace/shared';
import { useSpaceStore } from '../../../stores/spaceStore';
import { useUIStore } from '../../../stores/uiStore';
import { emojiImageUrl, useEmojiStore } from '../../../stores/emojiStore';
import { useTransferStore } from '../../../stores/transferStore';
import { waitForTransferAttachment } from '../../../utils/waitForTransfer';
import { getApiForOrigin } from '../../../utils/crossStoreResolvers';
import { hasPermissionBit, PermissionBits } from '../../../utils/permissions';
import { describeError } from '../../../i18n/errors';
import { useFormatters } from '../../../i18n/formatters';

const TRASH_ICON = 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z';

/**
 * A usable emoji name from a file name: its base name with every character
 * outside `[A-Za-z0-9_]` turned into `_`, runs of `_` collapsed, cut to the
 * longest name allowed. Empty when nothing usable is left.
 */
export function emojiNameFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]*$/, '');
  const name = base
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, EMOJI_NAME_MAX_LENGTH);
  return name.length >= EMOJI_NAME_MIN_LENGTH ? name : '';
}

/** A file picked for upload that passed the client-side checks. */
interface PendingEmoji {
  file: File;
  previewUrl: string;
}

type LoadState = 'loading' | 'loaded' | 'error';

/**
 * Space Settings > Emoji: the space's custom emoji as a grid. Every member
 * sees it; holders of MANAGE_EMOJIS also upload, rename and delete (the
 * server checks the bit again on every write). Requests go to the space's
 * own instance, the upload included, because the emoji are stored and served
 * there. The list is the shared emoji store's, so edits made elsewhere show
 * here as their events arrive.
 */
export function EmojiPanel({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const space = useSpaceStore((s) => s.spaces.find((x) => x.id === spaceId));
  const spacePerms = useSpaceStore((s) => s.spacePermissions.get(spaceId));
  const canManage = hasPermissionBit(spacePerms, PermissionBits.MANAGE_EMOJIS);
  const origin = space?._instanceOrigin ?? '';
  const originEmojis = useEmojiStore((s) => s.byOrigin[origin]?.emojis);
  const loadSpace = useEmojiStore((s) => s.loadSpace);
  const upsertEmoji = useEmojiStore((s) => s.upsertEmoji);
  const removeEmoji = useEmojiStore((s) => s.removeEmoji);
  const addToast = useUIStore((s) => s.addToast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [pending, setPending] = useState<PendingEmoji | null>(null);
  const [name, setName] = useState('');
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState('');

  const emojis = useMemo(
    () => (originEmojis ?? []).filter((emoji) => emoji.spaceId === spaceId),
    [originEmojis, spaceId],
  );

  const reload = React.useCallback(() => {
    setLoadState('loading');
    loadSpace(origin, spaceId)
      .then(() => setLoadState('loaded'))
      .catch(() => setLoadState('error'));
  }, [origin, spaceId, loadSpace]);

  useEffect(() => {
    reload();
  }, [reload]);

  // The preview's object URL lives as long as the pick does.
  useEffect(() => {
    if (!pending) return;
    return () => URL.revokeObjectURL(pending.previewUrl);
  }, [pending]);

  const roomLeft = emojis.length < EMOJI_MAX_PER_SPACE;
  const trimmedName = name.trim();
  const nameValid = isValidEmojiName(trimmedName);
  const nameTaken = nameValid && emojis.some((e) => e.name.toLowerCase() === trimmedName.toLowerCase());
  const canSubmit = !!pending && nameValid && !nameTaken && !uploading && roomLeft && canManage;

  const resetForm = () => {
    setPending(null);
    setName('');
    setFormError('');
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;
    setFormError('');
    if (!EMOJI_FILE_MIME_TYPES.includes(file.type)) {
      setPending(null);
      setFormError(t('spaces:settings.emoji.problems.wrongType'));
      return;
    }
    if (file.size > EMOJI_MAX_FILE_BYTES) {
      setPending(null);
      setFormError(t('spaces:settings.emoji.problems.tooLarge', { kb: f.formatNumber(EMOJI_MAX_FILE_BYTES / 1024) }));
      return;
    }
    setPending({ file, previewUrl: URL.createObjectURL(file) });
    setName((current) => current || emojiNameFromFileName(file.name));
  };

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
      const emoji = await getApiForOrigin(origin).emojis.create(spaceId, { attachmentId, name: trimmedName });
      upsertEmoji(origin, emoji);
      addToast(t('spaces:settings.emoji.added', { name: emoji.name }), 'success');
      resetForm();
    } catch (err) {
      setFormError(describeError(err));
    } finally {
      setUploading(false);
    }
  };

  if (!space) return null;

  const nameHint = trimmedName.length > 0 && !nameValid
    ? t('spaces:settings.emoji.nameRules', { min: f.formatNumber(EMOJI_NAME_MIN_LENGTH), max: f.formatNumber(EMOJI_NAME_MAX_LENGTH) })
    : nameTaken
      ? t('spaces:settings.emoji.nameTaken', { name: trimmedName })
      : '';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-title font-semibold text-txt-primary">{t('spaces:settings.emoji.title')}</h2>
        <p className="text-sm text-txt-secondary mt-1">{t('spaces:settings.emoji.description')}</p>
      </div>

      {canManage ? (
        <form onSubmit={handleUpload} className="rounded-lg bg-glass-highlight border border-glass-border p-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="label-caps text-txt-tertiary">{t('spaces:settings.emoji.addTitle')}</div>
            <div className="text-xs text-txt-tertiary tabular-nums">
              {t('spaces:settings.emoji.usage', { used: f.formatNumber(emojis.length), max: f.formatNumber(EMOJI_MAX_PER_SPACE) })}
            </div>
          </div>

          {!roomLeft ? (
            <p className="text-sm text-txt-warning">{t('spaces:settings.emoji.limitReached', { max: f.formatNumber(EMOJI_MAX_PER_SPACE) })}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={EMOJI_FILE_ACCEPT}
                  onChange={handleFileSelected}
                  className="hidden"
                  aria-hidden="true"
                  tabIndex={-1}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="px-3 py-2 rounded-md bg-surface-input text-sm text-txt-primary hover:bg-interactive-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {t('spaces:settings.emoji.chooseFile')}
                </button>
                <div className="min-w-0 flex-1 text-xs text-txt-tertiary">
                  {pending ? (
                    <span className="text-txt-secondary truncate block">{pending.file.name}</span>
                  ) : (
                    t('spaces:settings.emoji.fileHint', { kb: f.formatNumber(EMOJI_MAX_FILE_BYTES / 1024) })
                  )}
                </div>
              </div>

              {pending && (
                <div className="space-y-3">
                  <div className="flex items-end gap-3">
                    <div className="w-12 h-12 flex-shrink-0 rounded-lg bg-surface-input flex items-center justify-center">
                      <img src={pending.previewUrl} alt="" draggable={false} className="w-8 h-8 object-contain" />
                    </div>
                    <label className="flex-1 min-w-0">
                      <span className="block text-xs text-txt-secondary mb-1">{t('spaces:settings.emoji.nameLabel')}</span>
                      <input
                        type="text"
                        value={name}
                        maxLength={EMOJI_NAME_MAX_LENGTH}
                        onChange={(e) => setName(e.target.value)}
                        disabled={uploading}
                        aria-invalid={nameHint ? true : undefined}
                        className="input-standard w-full"
                      />
                    </label>
                  </div>
                  {nameHint && <p className="text-xs text-txt-warning">{nameHint}</p>}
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
                      {uploading ? t('spaces:settings.emoji.uploading') : t('spaces:settings.emoji.upload')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {formError && <p className="text-sm text-txt-danger" role="alert">{formError}</p>}
        </form>
      ) : (
        <div className="rounded-lg bg-glass-highlight border border-glass-border p-4 flex items-center justify-between gap-3">
          <p className="text-sm text-txt-secondary">{t('spaces:settings.emoji.readOnly')}</p>
          <div className="text-xs text-txt-tertiary tabular-nums flex-shrink-0">
            {t('spaces:settings.emoji.usage', { used: f.formatNumber(emojis.length), max: f.formatNumber(EMOJI_MAX_PER_SPACE) })}
          </div>
        </div>
      )}

      <div>
        <div className="label-caps text-txt-tertiary mb-2">{t('spaces:settings.emoji.listTitle')}</div>
        {loadState === 'loading' && emojis.length === 0 ? (
          <p className="text-sm text-txt-tertiary" role="status">{t('common:states.loading')}</p>
        ) : loadState === 'error' && emojis.length === 0 ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-txt-danger">{t('spaces:settings.emoji.loadFailed')}</p>
            <button
              onClick={reload}
              className="px-3 py-1.5 rounded-md bg-surface-input text-xs text-txt-primary hover:bg-interactive-hover transition-colors"
            >
              {t('spaces:settings.emoji.retry')}
            </button>
          </div>
        ) : emojis.length === 0 ? (
          <p className="text-sm text-txt-tertiary">{t(canManage ? 'spaces:settings.emoji.empty' : 'spaces:settings.emoji.emptyReadOnly')}</p>
        ) : (
          <ul className="grid grid-cols-1 desktop:grid-cols-2 gap-2">
            {emojis.map((emoji) => (
              <EmojiTile
                key={emoji.id}
                emoji={emoji}
                origin={origin}
                spaceId={spaceId}
                canManage={canManage}
                siblings={emojis}
                onSaved={(updated) => upsertEmoji(origin, updated)}
                onDeleted={() => removeEmoji(origin, spaceId, emoji.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

interface EmojiTileProps {
  emoji: SpaceEmoji;
  origin: string;
  spaceId: string;
  canManage: boolean;
  /** The space's emoji, for the client-side name check. */
  siblings: readonly SpaceEmoji[];
  onSaved: (emoji: SpaceEmoji) => void;
  onDeleted: () => void;
}

/** One emoji: its image and name, renamed in place and deleted with a confirm step by managers. */
function EmojiTile({ emoji, origin, spaceId, canManage, siblings, onSaved, onDeleted }: EmojiTileProps) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const addToast = useUIStore((s) => s.addToast);
  const [name, setName] = useState(emoji.name);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');

  // Another manager's rename arrives through the store; follow it unless
  // this tile is mid-save.
  useEffect(() => {
    if (!saving) setName(emoji.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emoji.name]);

  const commitName = async () => {
    const next = name.trim();
    if (next === emoji.name) {
      setName(emoji.name);
      return;
    }
    if (!isValidEmojiName(next)) {
      setError(t('spaces:settings.emoji.nameRules', { min: f.formatNumber(EMOJI_NAME_MIN_LENGTH), max: f.formatNumber(EMOJI_NAME_MAX_LENGTH) }));
      setName(emoji.name);
      return;
    }
    if (siblings.some((other) => other.id !== emoji.id && other.name.toLowerCase() === next.toLowerCase())) {
      setError(t('spaces:settings.emoji.nameTaken', { name: next }));
      setName(emoji.name);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const updated = await getApiForOrigin(origin).emojis.rename(spaceId, emoji.id, { name: next });
      onSaved(updated);
    } catch (err) {
      setError(describeError(err));
      setName(emoji.name);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await getApiForOrigin(origin).emojis.delete(spaceId, emoji.id);
      onDeleted();
      addToast(t('spaces:settings.emoji.deleted', { name: emoji.name }), 'success');
    } catch (err) {
      setError(describeError(err));
      setSaving(false);
      setConfirmDelete(false);
    }
  };

  const label = `:${emoji.name}:`;

  return (
    <li className="rounded-lg bg-glass-highlight border border-glass-border p-3">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 flex-shrink-0 rounded-md bg-surface-input flex items-center justify-center">
          <img
            src={emojiImageUrl(origin, emoji)}
            alt={label}
            title={label}
            draggable={false}
            loading="lazy"
            className="w-8 h-8 object-contain"
          />
        </div>
        {canManage ? (
          <input
            type="text"
            value={name}
            maxLength={EMOJI_NAME_MAX_LENGTH}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            onBlur={() => { void commitName(); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
              } else if (e.key === 'Escape') {
                setName(emoji.name);
              }
            }}
            disabled={saving}
            aria-label={t('spaces:settings.emoji.nameFor', { name: emoji.name })}
            className="input-standard flex-1 min-w-0 py-1.5"
          />
        ) : (
          <span className="flex-1 min-w-0 truncate text-sm text-txt-primary">{label}</span>
        )}
        {emoji.animated && (
          <span className="text-[10px] label-caps text-txt-tertiary flex-shrink-0">{t('spaces:settings.emoji.animated')}</span>
        )}
        {canManage && (
          <button
            type="button"
            onClick={() => { void handleDelete(); }}
            onBlur={() => setConfirmDelete(false)}
            disabled={saving}
            aria-label={confirmDelete
              ? t('spaces:settings.emoji.confirmDelete')
              : t('spaces:settings.emoji.deleteNamed', { name: emoji.name })}
            title={confirmDelete ? t('spaces:settings.emoji.confirmDelete') : t('spaces:settings.emoji.delete')}
            className={confirmDelete
              ? 'h-8 px-2 rounded-md bg-accent-rose/20 text-txt-danger text-xs font-semibold transition-colors flex-shrink-0'
              : 'w-8 h-8 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-danger hover:bg-accent-rose/10 disabled:opacity-50 transition-colors flex-shrink-0'}
          >
            {confirmDelete ? t('spaces:settings.emoji.confirmDelete') : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={TRASH_ICON} /></svg>
            )}
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-xs text-txt-danger" role="alert">{error}</p>}
    </li>
  );
}
