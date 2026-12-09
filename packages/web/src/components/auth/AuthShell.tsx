import React, { type JSX, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AxonMark } from '../ui/AxonMark';
import { CyberpunkBackdrop } from './CyberpunkBackdrop';

/**
 * The stage every pre-login screen stands on (login, register, invite join):
 * obsidian atmospheric room (`.auth-stage`), subtle synaptic mesh, the Axon
 * lockup at the top, and the frosted-glass card (`.auth-card`).
 *
 * Pass `wide` for two-column auth screens such as LoginPage (`max-w-[820px]`);
 * single-column screens default to `max-w-[440px]`.
 */
export function AuthShell(props: {
  children: ReactNode;
  /** Content below the card, outside it (rare). */
  after?: ReactNode;
  /** Extra classes for the card, e.g. `text-center` or `p-0`. */
  cardClassName?: string;
  /** Render the content without a card (the loading state). */
  bare?: boolean;
  /** Expand card container to two-column Discord-style width (`max-w-[820px]`). */
  wide?: boolean;
}): JSX.Element {
  const { children, after, cardClassName = '', bare = false, wide = false } = props;
  const { t } = useTranslation(['auth', 'common']);
  return (
    <div className="auth-stage h-full overflow-y-auto">
      <CyberpunkBackdrop />
      <div className="auth-orbit" aria-hidden="true" />
      {/* Subtle synaptic constellation mesh behind auth cards */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 900"
        fill="none"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none fixed inset-0 w-full h-full z-0 opacity-80"
      >
        <g stroke="currentColor" className="text-sky-300/[0.065]" strokeWidth="1">
          <path d="M90 140 L260 210 L420 120 L650 165 L860 95 L1120 175 L1340 110" />
          <path d="M260 210 L190 430 L345 550 L165 760" />
          <path d="M1120 175 L1235 390 L1085 570 L1295 780" />
          <path d="M345 550 L620 710 L890 675 L1085 570" />
        </g>
        <g fill="currentColor" className="text-sky-300/[0.15]">
          <circle cx="90" cy="140" r="2.5" />
          <circle cx="260" cy="210" r="3" />
          <circle cx="420" cy="120" r="2.5" />
          <circle cx="860" cy="95" r="2.5" />
          <circle cx="1120" cy="175" r="3" />
          <circle cx="1340" cy="110" r="2.5" />
          <circle cx="190" cy="430" r="2.5" />
          <circle cx="1235" cy="390" r="2.8" />
        </g>
        <g fill="currentColor" className="text-violet-300/[0.16]">
          <circle cx="345" cy="550" r="3" />
          <circle cx="1085" cy="570" r="3" />
          <circle cx="620" cy="710" r="2.5" />
          <circle cx="890" cy="675" r="2.5" />
        </g>
      </svg>

      <main className="min-h-full flex flex-col items-center justify-center px-4 py-10 md:py-14">
        <header className="flex flex-col items-center gap-2.5 mb-7 select-none">
          <div className="auth-mark flex items-center gap-3">
            <AxonMark height={26} />
            <span className="font-display text-[1.625rem] leading-none font-semibold text-txt-primary tracking-[-0.02em]">
              {t('common:appName')}
            </span>
          </div>
          <p className="label-caps text-txt-category">{t('auth:brand.tagline')}</p>
        </header>
        {bare ? (
          children
        ) : (
          <div
            className={`auth-card w-full ${wide ? 'max-w-[820px]' : 'max-w-[440px]'} ${
              cardClassName.includes('p-0') ? '' : 'p-6 md:p-8'
            } overflow-hidden ${cardClassName}`}
          >
            {children}
          </div>
        )}
        {after}
      </main>
    </div>
  );
}

/** The card's headline and its one line of welcome beneath. */
export function AuthHeading(props: {
  title: ReactNode;
  subtitle?: ReactNode;
  eyebrow?: ReactNode;
  align?: 'center' | 'left';
}): JSX.Element {
  const { title, subtitle, eyebrow, align = 'center' } = props;
  return (
    <div className={`${align === 'left' ? 'text-left' : 'text-center'} mb-7`}>
      {eyebrow && <p className="label-caps text-txt-tertiary mb-2">{eyebrow}</p>}
      <h1 className="font-display text-[1.75rem] sm:text-[1.875rem] leading-[2.2rem] tracking-[-0.02em] font-semibold text-txt-primary text-balance">
        {title}
      </h1>
      {subtitle && <p className="text-txt-secondary text-body mt-1.5 text-balance">{subtitle}</p>}
    </div>
  );
}
