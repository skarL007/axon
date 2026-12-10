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
import { AxonBrandLockup, type AxonBrandPulseOrigin } from '../ui/AxonBrandLockup';
import { CyberpunkBackdrop } from './CyberpunkBackdrop';

export interface AuthStagePointer {
  /** Normalized horizontal offset from center (-1..1). */
  x: number;
  /** Normalized vertical offset from center (-1..1). */
  y: number;
}

export interface AuthStagePulseOrigin {
  /** Normalized horizontal origin (0..1). */
  x?: number;
  /** Normalized vertical origin (0..1). */
  y?: number;
  /** Optional accent color key. */
  color?: 'sky' | 'lavender' | 'mint' | 'marquee';
}

export interface AuthStagePulseContextValue {
  /** Lightweight compatibility hook for stage pulse callbacks. */
  triggerAuthPulse: (origin?: AuthStagePulseOrigin) => void;
  /** Trigger a brand surge counter from the Axon header lockup. */
  triggerBrandSurge: (origin?: AxonBrandPulseOrigin) => void;
  /** Monotonic counter of triggered brand surges. */
  brandSurgeId: number;
  /** Stage-wide normalized pointer offset (-1..1), or null when outside. */
  pointer: AuthStagePointer | null;
}

export const AuthStagePulseContext = createContext<AuthStagePulseContextValue>({
  triggerAuthPulse: () => {},
  triggerBrandSurge: () => {},
  brandSurgeId: 0,
  pointer: null,
});

export function useAuthStagePulse(): AuthStagePulseContextValue {
  return useContext(AuthStagePulseContext);
}

/**
 * The stage every pre-login screen stands on (login, register, invite join):
 * the clean 08/12 obsidian atmospheric room (`.auth-stage`), pointer-driven
 * `CyberpunkBackdrop`, subtle `.auth-orbit`, studio-cadence `AxonBrandLockup`,
 * and frosted-glass card (`.auth-card`).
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
  const [pointer, setPointer] = useState<AuthStagePointer | null>(null);
  const [brandSurgeId, setBrandSurgeId] = useState<number>(0);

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

  const triggerAuthPulse = useCallback((_origin?: AuthStagePulseOrigin) => {
    // Clean 08/12 backdrop keeps the stage calm without SynapticField shockwaves.
  }, []);

  const triggerBrandSurge = useCallback((_origin?: AxonBrandPulseOrigin) => {
    setBrandSurgeId((prev) => prev + 1);
  }, []);

  const pulseContextValue = useMemo<AuthStagePulseContextValue>(
    () => ({ triggerAuthPulse, triggerBrandSurge, brandSurgeId, pointer }),
    [triggerAuthPulse, triggerBrandSurge, brandSurgeId, pointer],
  );

  return (
    <div
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="auth-stage h-full overflow-y-auto"
    >
      <CyberpunkBackdrop />
      <div className="auth-orbit" aria-hidden="true" />

      <AuthStagePulseContext.Provider value={pulseContextValue}>
        <main className="min-h-full flex flex-col items-center justify-center px-4 py-10 md:py-14">
          <header className="mb-7">
            <AxonBrandLockup
              size="hero"
              tagline={t('auth:brand.tagline')}
              showFilament
              onBrandPulse={triggerBrandSurge}
            />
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
