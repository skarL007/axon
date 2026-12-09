import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GRANTABLE_BADGES, MAX_GRANTED_BADGES, type AdminUser, type GrantableBadgeId } from '@backspace/shared';
import { api } from '../../../api/client';
import { describeError } from '../../../i18n/errors';
import { BadgeIcon } from '../../ui/ProfileBadges';

/**
 * The inline badge editor under a row of the admin Users panel: one toggle
 * chip per grantable badge, saved as the complete set with
 * `PUT /api/admin/users/:id/badges`. Derived badges (admin, early member,
 * Axon+) are not listed: the server computes them.
 */
export function UserBadgeEditor({ user, onSaved, onClose }: {
  user: AdminUser;
  onSaved: (updated: AdminUser) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(['admin', 'social', 'common']);
  const [selected, setSelected] = useState<ReadonlySet<GrantableBadgeId>>(() => new Set(user.grantedBadges));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const original = new Set(user.grantedBadges);
  const dirty = selected.size !== original.size || [...selected].some(badge => !original.has(badge));
  const atLimit = selected.size >= MAX_GRANTED_BADGES;

  const toggle = (badge: GrantableBadgeId) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(badge)) next.delete(badge);
      else if (next.size < MAX_GRANTED_BADGES) next.add(badge);
      return next;
    });
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const updated = await api.admin.setUserBadges(user.id, GRANTABLE_BADGES.filter(badge => selected.has(badge)));
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? describeError(err) : t('admin:users.badges.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-3 bg-white/[0.02] border border-white/[0.04] border-t-0 rounded-b-lg" data-badge-editor={user.id}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="text-xs text-txt-secondary">{t('admin:users.badges.title', { username: user.username })}</div>
        <div className="text-[10px] text-txt-tertiary">{t('admin:users.badges.selected', { selected: selected.size, max: MAX_GRANTED_BADGES })}</div>
      </div>
      <div role="group" aria-label={t('admin:users.badges.groupLabel', { username: user.username })} className="flex flex-wrap gap-1.5">
        {GRANTABLE_BADGES.map(badge => {
          const on = selected.has(badge);
          return (
            <button
              key={badge}
              type="button"
              role="checkbox"
              aria-checked={on}
              disabled={saving || (!on && atLimit)}
              onClick={() => toggle(badge)}
              title={t(`social:profile.badges.${badge}.description`)}
              className={`flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                on
                  ? 'bg-accent-primary/20 text-txt-primary ring-1 ring-accent-primary/60'
                  : 'bg-white/[0.04] text-txt-secondary hover:bg-white/[0.08]'
              }`}
            >
              <BadgeIcon badge={badge} size={16} />
              {t(`social:profile.badges.${badge}.name`)}
            </button>
          );
        })}
      </div>
      {error && <div className="mt-2 text-xs text-txt-danger">{error}</div>}
      <div className="mt-2.5 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="px-2.5 py-1 text-xs text-txt-secondary hover:text-txt-primary rounded transition-colors"
        >
          {t('common:actions.cancel')}
        </button>
        <button
          type="button"
          onClick={save}
          disabled={saving || !dirty}
          className="px-2.5 py-1 text-xs font-medium rounded bg-accent-primary text-white hover:bg-accent-primary-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {saving ? t('admin:users.badges.saving') : t('common:actions.save')}
        </button>
      </div>
    </div>
  );
}
