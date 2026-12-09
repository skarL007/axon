import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SPACE_BIO_MAX_LENGTH,
  SPACE_NICKNAME_MAX_LENGTH,
  type MemberWithUser,
  type User,
} from '@backspace/shared';
import { Avatar } from '../../ui/Avatar';
import { ImageCropModal } from '../../ui/ImageCropModal';
import { useSpaceStore, getMyUserIdForOrigin } from '../../../stores/spaceStore';
import { useAuthStore } from '../../../stores/authStore';
import { useUIStore } from '../../../stores/uiStore';
import { useTransferStore } from '../../../stores/transferStore';
import { waitForTransferAttachment } from '../../../utils/waitForTransfer';
import { getApiForOrigin } from '../../../utils/crossStoreResolvers';
import { effectiveSpaceUser } from '../../../utils/spaceProfile';
import { describeError } from '../../../i18n/errors';

interface SpaceProfilePanelProps {
  spaceId: string;
}

/**
 * Space Settings > Space Profile: the caller's per-space nickname, bio and
 * avatar in this space, with a live preview of how they appear here. Open to
 * every member; nothing here touches the global profile. Nickname and bio are
 * saved together; the avatar is applied as soon as it is uploaded or removed,
 * like the emoji panel's uploads, so no upload is left dangling unsaved.
 * Decorations and the profile style stay global and show as they are.
 */
export function SpaceProfilePanel({ spaceId }: SpaceProfilePanelProps) {
  const { t } = useTranslation(['spaces', 'common']);
  const addToast = useUIStore((s) => s.addToast);
  const globalUser = useAuthStore((s) => s.user);
  const origin = useSpaceStore((s) => s.spaces.find((sp) => sp.id === spaceId)?._instanceOrigin ?? '');
  const myId = getMyUserIdForOrigin(origin);
  const member = useSpaceStore((s) =>
    s.currentSpaceId === spaceId && myId ? s.members.find((m) => m.userId === myId) : undefined,
  );

  const savedNickname = member?.nickname ?? '';
  const savedBio = member?.bio ?? '';
  const [nickname, setNickname] = useState(savedNickname);
  const [bio, setBio] = useState(savedBio);
  const [saving, setSaving] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // A save here, or the same edit from another session (member_updated),
  // resets the form to what the space now holds.
  useEffect(() => {
    setNickname(savedNickname);
    setBio(savedBio);
  }, [savedNickname, savedBio]);

  // Drop the local preview's object URL when it is replaced or the panel closes.
  useEffect(() => () => {
    if (avatarPreview) URL.revokeObjectURL(avatarPreview);
  }, [avatarPreview]);

  const preview = useMemo(() => {
    if (!globalUser) return null;
    return effectiveSpaceUser(globalUser, {
      nickname: nickname.trim() || null,
      avatar: member?.avatar ?? null,
      bio: bio.trim() || null,
    }, origin);
  }, [globalUser, nickname, bio, member?.avatar, origin]);

  if (!globalUser || !member || !preview) return null;

  const trimmedNickname = nickname.trim();
  const trimmedBio = bio.trim();
  const dirty = trimmedNickname !== savedNickname || trimmedBio !== savedBio;
  const hasOverride = Boolean(savedNickname || savedBio || member.avatar);
  const globalName = globalUser.displayName || globalUser.username;
  const previewAvatar = avatarPreview ?? preview.avatar ?? null;
  const previewName = preview.displayName || globalUser.username;
  const api = getApiForOrigin(origin);

  const applyMember = (updated: MemberWithUser) => {
    useSpaceStore.getState().updateMember(spaceId, updated);
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!dirty || saving) return;
    setSaving(true);
    setError('');
    try {
      const body: { nickname?: string | null; bio?: string | null } = {};
      if (trimmedNickname !== savedNickname) body.nickname = trimmedNickname || null;
      if (trimmedBio !== savedBio) body.bio = trimmedBio || null;
      applyMember(await api.spaces.updateMyProfile(spaceId, body));
      addToast(t('spaces:settings.profile.saved'), 'success', 2000);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetFields = () => {
    setNickname('');
    setBio('');
  };

  const uploadAvatar = async (blob: Blob) => {
    setCropSrc(null);
    const previewUrl = URL.createObjectURL(blob);
    setAvatarPreview(previewUrl);
    setAvatarBusy(true);
    setError('');
    const isGif = blob.type === 'image/gif';
    const file = new File([blob], isGif ? 'avatar.gif' : 'avatar.webp', { type: blob.type || 'image/webp' });
    try {
      const tid = await useTransferStore.getState().startUpload(file, { tray: false, origin: origin || undefined });
      const { attachmentId } = await waitForTransferAttachment(tid);
      applyMember(await api.spaces.setMyAvatar(spaceId, { attachmentId }));
      addToast(t('spaces:settings.profile.avatarSaved'), 'success', 2000);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setAvatarPreview(null);
      setAvatarBusy(false);
    }
  };

  const handleAvatarSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // An animated GIF skips the crop, which would flatten it (as on the main profile).
    if (file.type === 'image/gif') {
      void uploadAvatar(file);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setCropSrc(reader.result as string);
    reader.readAsDataURL(file);
  };

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true);
    setError('');
    try {
      applyMember(await api.spaces.removeMyAvatar(spaceId));
      addToast(t('spaces:settings.profile.avatarRemoved'), 'success', 2000);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setAvatarBusy(false);
    }
  };

  return (
    <>
      <form onSubmit={handleSave} className="space-y-5" aria-labelledby="space-profile-title">
        <div>
          <h2 id="space-profile-title" className="text-lg font-semibold text-txt-primary">
            {t('spaces:settings.nav.tabs.profile')}
          </h2>
          <p className="text-sm text-txt-tertiary mt-1">{t('spaces:settings.profile.description')}</p>
        </div>

        {/* Live preview: how the caller appears in this space */}
        <div>
          <div className="label-caps text-txt-tertiary mb-1.5">{t('spaces:settings.profile.preview')}</div>
          <div
            className="rounded-lg border border-white/[0.06] bg-surface-channel px-4 py-3 flex items-start gap-3"
            data-testid="space-profile-preview"
            aria-label={t('spaces:settings.profile.previewHint')}
          >
            <Avatar
              src={previewAvatar}
              name={previewName}
              size={48}
              userId={globalUser.homeUserId ?? globalUser.id}
              user={{ ...globalUser, avatar: previewAvatar } as User}
              decoration="always"
            />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-[15px] leading-tight text-txt-primary truncate" data-testid="space-profile-preview-name">
                {previewName}
              </div>
              <div className="text-[12px] text-txt-tertiary truncate">@{globalUser.username}</div>
              {preview.bio && (
                <div className="text-[12px] text-txt-secondary mt-1.5 whitespace-pre-wrap break-words line-clamp-3" data-testid="space-profile-preview-bio">
                  {preview.bio}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 space-y-4">
          {/* Avatar */}
          <div>
            <div className="block text-xs text-txt-secondary mb-1.5">{t('spaces:settings.profile.avatar')}</div>
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={avatarBusy}
                className="btn-quiet text-sm px-3 py-1.5 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-focus/70 disabled:opacity-50"
              >
                {avatarBusy
                  ? t('spaces:settings.profile.uploading')
                  : member.avatar ? t('spaces:settings.profile.changeAvatar') : t('spaces:settings.profile.uploadAvatar')}
              </button>
              {member.avatar ? (
                <button
                  type="button"
                  onClick={() => { void handleRemoveAvatar(); }}
                  disabled={avatarBusy}
                  className="text-sm text-txt-danger hover:underline rounded-[4px] focus:outline-none focus-visible:ring-2 focus-visible:ring-focus/70 disabled:opacity-50"
                >
                  {t('spaces:settings.profile.removeAvatar')}
                </button>
              ) : (
                <span className="text-xs text-txt-tertiary">{t('spaces:settings.profile.usingMainAvatar')}</span>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={handleAvatarSelect}
              data-testid="space-profile-avatar-input"
            />
          </div>

          {/* Nickname */}
          <div>
            <div className="flex items-baseline justify-between mb-1.5">
              <label htmlFor="space-profile-nickname" className="block text-xs text-txt-secondary">
                {t('spaces:settings.profile.nickname')}
              </label>
              <span className="text-[11px] text-txt-tertiary">
                {t('spaces:settings.profile.counter', { length: nickname.length, max: SPACE_NICKNAME_MAX_LENGTH })}
              </span>
            </div>
            <input
              id="space-profile-nickname"
              type="text"
              className="input-standard w-full"
              value={nickname}
              maxLength={SPACE_NICKNAME_MAX_LENGTH}
              placeholder={t('spaces:settings.profile.nicknamePlaceholder', { name: globalName })}
              onChange={(e) => setNickname(e.target.value)}
              autoComplete="off"
            />
          </div>

          {/* Bio */}
          <div>
            <div className="flex items-baseline justify-between mb-1.5">
              <label htmlFor="space-profile-bio" className="block text-xs text-txt-secondary">
                {t('spaces:settings.profile.bio')}
              </label>
              <span className="text-[11px] text-txt-tertiary">
                {t('spaces:settings.profile.counter', { length: bio.length, max: SPACE_BIO_MAX_LENGTH })}
              </span>
            </div>
            <textarea
              id="space-profile-bio"
              className="input-standard w-full resize-none"
              rows={3}
              value={bio}
              maxLength={SPACE_BIO_MAX_LENGTH}
              placeholder={t('spaces:settings.profile.bioPlaceholder')}
              onChange={(e) => setBio(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="text-sm text-txt-danger">{error}</div>
        )}

        <div className="flex items-center justify-end gap-2 flex-wrap">
          {(hasOverride || nickname || bio) && (
            <button
              type="button"
              onClick={handleResetFields}
              disabled={saving || (!nickname && !bio)}
              className="text-sm text-txt-secondary hover:text-txt-primary hover:underline px-2 py-1.5 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-focus/70 disabled:opacity-50"
            >
              {t('spaces:settings.profile.resetFields')}
            </button>
          )}
          <button
            type="submit"
            disabled={!dirty || saving}
            className="btn-primary text-sm px-4 py-1.5 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-focus/70 disabled:opacity-50"
          >
            {saving ? t('spaces:settings.profile.saving') : t('spaces:settings.profile.save')}
          </button>
        </div>
      </form>

      <ImageCropModal
        isOpen={cropSrc !== null}
        onClose={() => setCropSrc(null)}
        imageSrc={cropSrc ?? ''}
        onCropComplete={(blob) => { void uploadAvatar(blob); }}
        title={t('spaces:settings.profile.cropTitle')}
        cropShape="round"
        aspectRatio={1}
        maxOutputDimension={256}
      />
    </>
  );
}
