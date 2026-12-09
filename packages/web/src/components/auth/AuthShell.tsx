import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { AxonBrandLockup } from '../ui/AxonBrandLockup';
import {
  SynapticField,
  type SynapticAccentKey,
  type SynapticFieldPointer,
  type SynapticFieldPulse,
} from '../ui/SynapticField';
import { CyberpunkBackdrop } from './CyberpunkBackdrop';

export interface AuthStagePulseOrigin {
  /** Normalized horizontal origin (0..1). */
  x?: number;
  /** Normalized vertical origin (0..1). */
  y?: number;
  /** Optional accent color override. */
  color?: SynapticAccentKey;
}

export interface AuthStagePulseContextValue {
  /** Trigger a concentric synaptic wave across the auth stage backdrop. */
  triggerAuthPulse: (origin?: AuthStagePulseOrigin) => void;
  /** Stage-wide normalized pointer offset (-1..1), or null when outside. */
  pointer: SynapticFieldPointer | null;
}

export const AuthStagePulseContext = createContext<AuthStagePulseContextValue>({
  triggerAuthPulse: () => {},
  pointer: null,
});

export function useAuthStagePulse(): AuthStagePulseContextValue {
  return useContext(AuthStagePulseContext);
}

/**
 * The stage every pre-login screen stands on (login, register, invite join):
 * obsidian atmospheric room (`.auth-stage`), interactive `SynapticField`,
 * animated `AxonBrandLockup` at the top, and the frosted-glass card (`.auth-card`).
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
  const [pointer, setPointer] = useState<SynapticFieldPointer | null>(null);
  const [pulse, setPulse] = useState<SynapticFieldPulse>({ id: 0 });

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
    const y = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2));
    setPointer({ x, y });
  }, []);

  const handlePointerLeave = useCallback(() => {
    setPointer(null);
  }, []);

  const triggerAuthPulse = useCallback((origin?: AuthStagePulseOrigin) => {
    setPulse((prev) => ({
      id: prev.id + 1,
      x: origin?.x,
      y: origin?.y,
      color: origin?.color,
    }));
  }, []);

  const pulseContextValue = useMemo<AuthStagePulseContextValue>(
    () => ({ triggerAuthPulse, pointer }),
    [triggerAuthPulse, pointer],
  );

  return (
    <div
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="auth-stage h-full overflow-y-auto"
    >
      <CyberpunkBackdrop />
      <div className="auth-orbit" aria-hidden="true" />
      <SynapticField variant="auth" pointer={pointer} pulse={pulse} />

      <AuthStagePulseContext.Provider value={pulseContextValue}>
        <main className="min-h-full flex flex-col items-center justify-center px-4 py-10 md:py-14">
          <header className="mb-7">
            <AxonBrandLockup size="hero" tagline={t('auth:brand.tagline')} showFilament />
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
      </AuthStagePulseContext.Provider>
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
