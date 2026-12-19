import { useTranslation } from 'react-i18next';
import { PROFILE_STYLES, type ProfileStyle, type User } from '@backspace/shared';
import { Avatar } from '../../ui/Avatar';

export function ProfileStyleSection({ value, onChange, user }: {
  value: ProfileStyle;
  onChange: (style: ProfileStyle) => void;
  user: User;
}) {
  const { t } = useTranslation('settings');
  return (
    <fieldset>
      <legend className="label-caps text-txt-category mb-2">{t('profileStyle.label')}</legend>
      <p className="text-xs text-txt-secondary mb-3">{t('profileStyle.description')}</p>
      <div className="profile-choices grid grid-cols-2 gap-3">
        {PROFILE_STYLES.map(style => (
          <label key={style} className={`relative rounded-lg p-4 cursor-pointer border ${style === value ? 'border-focus bg-interactive-selected' : 'border-border-hard bg-surface-channel'}`}>
            <input type="radio" name="profile-style" aria-label={t(`profileStyle.options.${style}`)} value={style} checked={style === value} onChange={() => onChange(style)} className="absolute top-3 right-3 accent-accent-primary" />
            <Avatar src={user.avatar} name={user.displayName ?? user.username} size={40} user={{ ...user, profileStyle: style }} />
            <span className="block text-sm font-medium text-txt-primary mt-3">{t(`profileStyle.options.${style}`)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
