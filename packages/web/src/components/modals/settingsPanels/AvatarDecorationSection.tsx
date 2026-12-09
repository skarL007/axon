import { useTranslation } from 'react-i18next';
import { AVATAR_DECORATIONS, type AvatarDecoration, type User } from '@backspace/shared';
import { Avatar } from '../../ui/Avatar';

/**
 * The avatar decoration picker: one radio per catalog entry, each previewing
 * the user's own avatar wearing it. Native radios in one named group, so arrow
 * keys move the choice and Tab enters and leaves the group as a single stop.
 * Previews animate on hover (and the selected one always), like the lists the
 * decoration will appear in.
 */
export function AvatarDecorationSection({ value, onChange, user }: {
  value: AvatarDecoration;
  onChange: (decoration: AvatarDecoration) => void;
  user: User;
}) {
  const { t } = useTranslation('settings');
  const name = user.displayName ?? user.username;
  return (
    <fieldset className="my-4">
      <legend className="label-caps text-txt-category mb-2">{t('avatarDecoration.label')}</legend>
      <p className="text-xs text-txt-secondary mb-3">{t('avatarDecoration.description')}</p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-3">
        {AVATAR_DECORATIONS.map(decoration => {
          const selected = decoration === value;
          const label = t(`avatarDecoration.options.${decoration}`);
          return (
            <label
              key={decoration}
              data-decoration-option={decoration}
              className={`group relative flex flex-col items-center rounded-lg px-2 pt-4 pb-3 cursor-pointer border transition-colors focus-within:ring-2 focus-within:ring-focus ${selected ? 'border-focus bg-interactive-selected' : 'border-border-hard bg-surface-channel hover:bg-interactive-hover'}`}
            >
              <input
                type="radio"
                name="avatar-decoration"
                value={decoration}
                aria-label={label}
                checked={selected}
                onChange={() => onChange(decoration)}
                className="absolute top-2 right-2 accent-accent-primary"
              />
              <Avatar
                src={user.avatar}
                name={name}
                size={48}
                user={{ ...user, avatarDecoration: decoration }}
                decoration={selected ? 'always' : 'hover'}
              />
              <span className="block text-xs font-medium text-txt-primary mt-3 text-center leading-tight">{label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
