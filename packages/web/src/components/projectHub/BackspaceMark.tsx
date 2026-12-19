import React, { useId, type JSX } from 'react';

/**
 * The Axon mark as an inline icon that takes the text colour, in the
 * 24px box the other navigation icons use. Matches the artwork in
 * `assets/brand/mark-mono-light.svg` and `public/icons/logo-mark.svg`.
 * Decorative: the label next to it names the destination.
 */
export function BackspaceMark(props: { size?: number; className?: string }): JSX.Element {
  const uid = useId();
  const { size = 24, className } = props;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <mask id={`axonav-${uid}`} maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
          <image href="/icons/logo-mark.svg" width="256" height="256" />
        </mask>
      </defs>
      <rect width="256" height="256" fill="currentColor" mask={`url(#axonav-${uid})`} />
    </svg>
  );
}

export const AxonMark = BackspaceMark;
