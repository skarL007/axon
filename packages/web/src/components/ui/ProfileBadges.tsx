import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeProfileBadges, type ProfileBadgeId } from '@backspace/shared';
import { Tooltip } from './Tooltip';

/**
 * Profile badges: the icon set and the row shown on the profile card and modal.
 *
 * Every icon is original 20×20 SVG drawn here, coloured from a theme accent
 * token so a re-theme re-tints the set. Names and one-line descriptions come
 * from the `social` catalog (`profile.badges.<id>.name|description`).
 */

const tone = (token: string, alpha?: number): string =>
  alpha === undefined ? `rgb(var(--${token}))` : `rgb(var(--${token}) / ${alpha})`;

const ICONS: Record<ProfileBadgeId, () => ReactElement> = {
  instance_admin: () => (
    <>
      <path d="M10 1.8 16.5 4.3v5c0 4.2-2.8 7.5-6.5 8.9-3.7-1.4-6.5-4.7-6.5-8.9v-5z" style={{ fill: tone('accent-amber', 0.22), stroke: tone('accent-amber') }} strokeWidth="1.5" strokeLinejoin="round" />
      <path d="m7 9.8 2.1 2.1L13.3 7.6" style={{ stroke: tone('accent-amber') }} fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  founder: () => (
    <>
      <path d="M10 2.5 12 7l4.8.4-3.6 3.2 1.1 4.7L10 12.8l-4.3 2.5 1.1-4.7-3.6-3.2L8 7z" style={{ fill: tone('accent-lavender'), stroke: tone('accent-lavender') }} strokeWidth="1" strokeLinejoin="round" />
      <path d="M5 18h10" style={{ stroke: tone('accent-lavender', 0.7) }} strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  early_member: () => (
    <>
      <circle cx="10" cy="10" r="7.3" style={{ fill: tone('accent-sky', 0.2), stroke: tone('accent-sky') }} strokeWidth="1.5" />
      <path d="M10 5.6V10l3 2" style={{ stroke: tone('accent-sky') }} fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  beloved: () => (
    <path d="M10 17.2C5.4 13.6 2.6 11 2.6 7.6 2.6 5.3 4.3 3.6 6.5 3.6c1.5 0 2.7.8 3.5 2 .8-1.2 2-2 3.5-2 2.2 0 3.9 1.7 3.9 4 0 3.4-2.8 6-7.4 9.6z" style={{ fill: tone('accent-rose'), stroke: tone('accent-rose') }} strokeWidth="1" strokeLinejoin="round" />
  ),
  bug_hunter: () => (
    <>
      <ellipse cx="10" cy="11.5" rx="4.2" ry="5.2" style={{ fill: tone('accent-mint', 0.25), stroke: tone('accent-mint') }} strokeWidth="1.5" />
      <path d="M10 6.3v10.4M7.5 4.6 6 3M12.5 4.6 14 3M5.8 9.5H3M5.8 13.5 3.3 15M14.2 9.5H17M14.2 13.5l2.5 1.5" style={{ stroke: tone('accent-mint') }} fill="none" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  artist: () => (
    <>
      <path d="M10 2.8c-4.1 0-7.2 2.9-7.2 6.7 0 3.4 2.6 6.4 6 6.4 1.2 0 1.6-.8 1.3-1.7-.4-1.1.2-2 1.4-2h1.8c2.3 0 3.9-1.4 3.9-3.3 0-3.3-3.2-6.1-7.2-6.1z" style={{ fill: tone('accent-peach', 0.25), stroke: tone('accent-peach') }} strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx="6.4" cy="9" r="1.2" style={{ fill: tone('accent-rose') }} />
      <circle cx="9" cy="6" r="1.2" style={{ fill: tone('accent-amber') }} />
      <circle cx="12.6" cy="6.6" r="1.2" style={{ fill: tone('accent-sky') }} />
    </>
  ),
  gamer: () => (
    <>
      <path d="M6 6.5h8c2.3 0 3.6 2.5 3.9 5.6.2 2-1.7 3-3 1.8l-1.7-1.6H6.8l-1.7 1.6c-1.3 1.2-3.2.2-3-1.8C2.4 9 3.7 6.5 6 6.5z" style={{ fill: tone('accent-lavender', 0.25), stroke: tone('accent-lavender') }} strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M6.5 8.6v2.6M5.2 9.9h2.6" style={{ stroke: tone('accent-lavender') }} strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="13" cy="9.2" r=".9" style={{ fill: tone('accent-lavender') }} />
      <circle cx="14.6" cy="10.8" r=".9" style={{ fill: tone('accent-lavender') }} />
    </>
  ),
  cinephile: () => (
    <>
      <rect x="2.6" y="6.6" width="14.8" height="10" rx="1.6" style={{ fill: tone('accent-coral', 0.2), stroke: tone('accent-coral') }} strokeWidth="1.4" />
      <path d="m2.8 6.4 13.5-3.6.6 2.2L3.4 8.6z" style={{ fill: tone('accent-coral'), stroke: tone('accent-coral') }} strokeWidth="1" strokeLinejoin="round" />
      <path d="m8.5 9.5 3.6 2.1-3.6 2.1z" style={{ fill: tone('accent-coral') }} />
    </>
  ),
  music_lover: () => (
    <>
      <path d="M8 14.5V4.6l8-1.8v9.6" style={{ stroke: tone('accent-sky') }} fill="none" strokeWidth="1.6" strokeLinejoin="round" />
      <ellipse cx="5.8" cy="14.8" rx="2.4" ry="1.9" style={{ fill: tone('accent-sky') }} />
      <ellipse cx="13.8" cy="12.7" rx="2.4" ry="1.9" style={{ fill: tone('accent-sky') }} />
    </>
  ),
  night_owl: () => (
    <>
      <path d="M13.8 2.9a7.4 7.4 0 1 0 3.4 10.8A6 6 0 0 1 13.8 2.9z" style={{ fill: tone('accent-lavender', 0.3), stroke: tone('accent-lavender') }} strokeWidth="1.4" strokeLinejoin="round" />
      <path d="m15.5 4.2.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z" style={{ fill: tone('accent-amber') }} />
    </>
  ),
  axon_plus: () => (
    <>
      <path d="M10 1.9 17.2 6v8L10 18.1 2.8 14V6z" style={{ fill: tone('accent-primary', 0.22), stroke: tone('accent-primary') }} strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M10 6.6v6.8M6.6 10h6.8" style={{ stroke: tone('accent-primary') }} strokeWidth="1.9" strokeLinecap="round" />
    </>
  ),
};

export function BadgeIcon({ badge, size = 18 }: { badge: ProfileBadgeId; size?: number }) {
  const Icon = ICONS[badge];
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false" data-badge-icon={badge}>
      <Icon />
    </svg>
  );
}

/**
 * The badges a profile shows, as a row of icons with a tooltip each. Ids this
 * client does not know (a newer peer's) are ignored; nothing renders when no
 * known badge remains.
 */
export function ProfileBadges({ badges, className = '' }: { badges: readonly string[] | undefined; className?: string }) {
  const { t } = useTranslation('social');
  const known = normalizeProfileBadges(badges ?? []);
  if (known.length === 0) return null;
  return (
    <div role="list" aria-label={t('profile.badges.label')} className={`profile-badges glass-pill rounded-lg ${className}`}>
      {known.map(badge => {
        const name = t(`profile.badges.${badge}.name`);
        const description = t(`profile.badges.${badge}.description`);
        return (
          <div role="listitem" key={badge}>
            <Tooltip content={`${name} · ${description}`} position="top" delay={120}>
              <span className="profile-badge" tabIndex={0} role="img" aria-label={`${name}: ${description}`} data-profile-badge={badge}>
                <BadgeIcon badge={badge} />
              </span>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}
