import React, { type JSX } from 'react';

/**
 * The Axon mark as an inline icon that takes the text colour, in the
 * 24px box the other navigation icons use. Matches the artwork in
 * `assets/brand/mark-mono-light.svg` and `public/icons/logo-mark.svg`.
 * Decorative: the label next to it names the destination.
 */
export function BackspaceMark(props: { size?: number; className?: string }): JSX.Element {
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
      <path
        fillRule="evenodd"
        d="M52 128a32 32 0 1 0 64 0a32 32 0 1 0 -64 0ZM74 128a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z"
        fill="currentColor"
      />
      <g stroke="currentColor" strokeWidth="12" strokeLinecap="round" fill="none">
        <path d="M64 104C54 92 46 80 40 62" />
        <path d="M50 85L28 80" strokeWidth="8" />
        <path d="M54 128H22" />
        <path d="M64 152C54 164 46 176 40 194" />
        <path d="M50 171L28 176" strokeWidth="8" />
        <path d="M116 128H190" strokeWidth="8" />
        <path d="M186 128C202 128 210 108 224 98" />
        <path d="M186 128H230" />
        <path d="M186 128C202 128 210 148 224 158" />
      </g>
      <circle cx="40" cy="62" r="10" fill="currentColor" />
      <circle cx="20" cy="128" r="9" fill="currentColor" />
      <circle cx="40" cy="194" r="10" fill="currentColor" />
      <circle cx="26" cy="80" r="7" fill="currentColor" />
      <circle cx="26" cy="176" r="7" fill="currentColor" />
      <rect x="124" y="117" width="26" height="22" rx="11" fill="currentColor" />
      <rect x="158" y="117" width="26" height="22" rx="11" fill="currentColor" />
      <circle cx="226" cy="97" r="11" fill="currentColor" />
      <circle cx="233" cy="128" r="11" fill="currentColor" />
      <circle cx="226" cy="159" r="11" fill="currentColor" />
    </svg>
  );
}

export const AxonMark = BackspaceMark;
