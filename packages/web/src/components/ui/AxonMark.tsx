import React, { type JSX } from 'react';

/**
 * The Axon mark (a neuron: soma and nucleus, branching dendrites, a
 * myelinated axon and its terminal boutons) as an inline icon that takes the
 * text colour. Geometry is `assets/brand/mark.svg`, cropped to the artwork so
 * the mark sits on the text baseline in a lockup. Decorative: the wordmark or
 * label next to it names the product.
 */
export function AxonMark(props: { height?: number; className?: string }): JSX.Element {
  const { height = 24, className } = props;
  // The artwork spans 236 x 156 units of the 256 master.
  const width = Math.round((height * 236) / 156);
  return (
    <svg
      width={width}
      height={height}
      viewBox="10 50 236 156"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        fillRule="evenodd"
        d="M52 128a32 32 0 1 0 64 0a32 32 0 1 0 -64 0ZM74 128a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z"
        fill="currentColor"
      />
      <g stroke="currentColor" strokeWidth="12" strokeLinecap="round">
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
      <g fill="currentColor">
        <circle cx="40" cy="62" r="10" />
        <circle cx="20" cy="128" r="9" />
        <circle cx="40" cy="194" r="10" />
        <circle cx="26" cy="80" r="7" />
        <circle cx="26" cy="176" r="7" />
        <rect x="124" y="117" width="26" height="22" rx="11" />
        <rect x="158" y="117" width="26" height="22" rx="11" />
        <circle cx="226" cy="97" r="11" />
        <circle cx="233" cy="128" r="11" />
        <circle cx="226" cy="159" r="11" />
      </g>
    </svg>
  );
}
