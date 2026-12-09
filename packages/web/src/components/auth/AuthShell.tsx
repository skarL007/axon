import React, { type JSX, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AxonMark } from '../ui/AxonMark';
import { CyberpunkBackdrop } from './CyberpunkBackdrop';

/**
 * The stage every pre-login screen stands on (login, register, invite join):
 * the dark room with the projector beam (`.auth-stage`), the Axon lockup at
 * the top, and the form card in the light (`.auth-card`). The page owns its
 * scroll because the app root is `overflow-hidden`; the inner column is
 * `min-h-full` so short content still centres.
 */
export function AuthShell(props: {
  children: ReactNode;
  /** Content below the card, outside it (rare). */
  after?: ReactNode;
  /** Extra classes for the card, e.g. `text-center`. */
  cardClassName?: string;
  /** Render the content without a card (the loading state). */
  bare?: boolean;
}): JSX.Element {
  const { children, after, cardClassName = '', bare = false } = props;
  const { t } = useTranslation(['auth', 'common']);
  return (
    <div className="auth-stage h-full overflow-y-auto">
      <CyberpunkBackdrop />
      <div className="auth-orbit" aria-hidden="true" />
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
          <div className={`auth-card w-full max-w-[440px] p-6 md:p-8 overflow-hidden ${cardClassName}`}>
            {children}
          </div>
        )}
        {after}
      </main>
    </div>
  );
}

/** The card's headline and its one line of welcome beneath. */
export function AuthHeading(props: { title: ReactNode; subtitle?: ReactNode; eyebrow?: ReactNode }): JSX.Element {
  const { title, subtitle, eyebrow } = props;
  return (
    <div className="text-center mb-7">
      {eyebrow && <p className="label-caps text-txt-tertiary mb-2">{eyebrow}</p>}
      <h1 className="font-display text-[1.875rem] leading-[2.25rem] tracking-[-0.02em] font-semibold text-txt-primary text-balance">{title}</h1>
      {subtitle && <p className="text-txt-secondary text-body mt-2 text-balance">{subtitle}</p>}
    </div>
  );
}
