import { useTranslation } from 'react-i18next';

interface SpaceProfileHintProps {
  /** True while the card shows the global profile instead of the space one. */
  showingGlobal: boolean;
  onToggle: () => void;
  className?: string;
}

/**
 * The note a profile card opened from a space shows when the member has a
 * per-space profile there: which of the two profiles is on screen, and a
 * button to switch to the other one. Rendered only when the two differ.
 */
export function SpaceProfileHint({ showingGlobal, onToggle, className = '' }: SpaceProfileHintProps) {
  const { t } = useTranslation('social');
  return (
    <div className={`flex items-center gap-1.5 text-[12px] text-txt-tertiary ${className}`} data-testid="space-profile-hint">
      <span>{showingGlobal ? t('profile.spaceProfile.showingMain') : t('profile.spaceProfile.showingSpace')}</span>
      <span aria-hidden="true">&middot;</span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        className="text-txt-secondary hover:text-txt-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus/70 rounded-[4px]"
      >
        {showingGlobal ? t('profile.spaceProfile.viewSpace') : t('profile.spaceProfile.viewMain')}
      </button>
    </div>
  );
}
