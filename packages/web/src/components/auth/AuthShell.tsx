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
import { emitAxonEnvEvent, type AxonAccentKey } from '../ui/axonEnvironmentBus';
import { isElectron } from '../../platform/platform';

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
}

export const AuthStagePulseContext = createContext<AuthStagePulseContextValue>({
  triggerAuthPulse: () => {},
  triggerBrandSurge: () => {},
  brandSurgeId: 0,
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
  const [brandSurgeId, setBrandSurgeId] = useState<number>(0);

  const triggerAuthPulse = useCallback((origin?: AuthStagePulseOrigin) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
    const accent: AxonAccentKey =
      origin?.color === 'mint'
        ? 'mint'
        : origin?.color === 'lavender' || origin?.color === 'marquee'
          ? 'violet'
          : 'sky';
    emitAxonEnvEvent({
      type: 'mascot-pulse',
      x: (origin?.x ?? 0.5) * vw,
      y: (origin?.y ?? 0.35) * vh,
      accent,
      intensity: 0.7,
      kind: 'brand',
    });
  }, []);

  const triggerBrandSurge = useCallback((origin?: AxonBrandPulseOrigin) => {
    setBrandSurgeId((prev) => prev + 1);
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
    const tx = (origin?.x ?? 0.5) * vw;
    const ty = (origin?.y ?? 0.14) * vh;
    emitAxonEnvEvent({
      type: 'mascot-pulse',
      x: tx,
      y: ty,
      accent: 'sky',
      intensity: 0.85,
      kind: 'brand',
    });
    emitAxonEnvEvent({
      type: 'ui-intent',
      targetX: tx,
      targetY: ty,
      accent: 'sky',
      mood: 'excited',
      impulse: true,
    });
  }, []);

  const pulseContextValue = useMemo<AuthStagePulseContextValue>(
    () => ({ triggerAuthPulse, triggerBrandSurge, brandSurgeId }),
    [triggerAuthPulse, triggerBrandSurge, brandSurgeId],
  );

  const isLauncherWindow = isElectron() && !bare;

  if (isLauncherWindow) {
    return (
      <div
        data-launcher-window="true"
        className="h-full w-full flex flex-col relative overflow-hidden auth-stage auth-launcher-window select-none"
      >
        <CyberpunkBackdrop contained />

        {/* Subtle synaptic corner accents framed inside the native launcher window */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 left-2.5 w-3.5 h-3.5 border-t border-l border-sky-400/55 z-20"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2.5 right-2.5 w-3.5 h-3.5 border-b border-r border-fuchsia-400/55 z-20"
        />

        {/* Integrated obsidian drag titlebar clearing Windows native caption controls */}
        <header className="relative z-20 h-8 shrink-0 titlebar-drag flex items-center justify-between pl-4 pr-36 border-b border-white/[0.06] bg-[#08080e]/70 backdrop-blur-md">
          <div
            onMouseEnter={() => triggerBrandSurge({ x: 0.12, y: 0.04 })}
            className="titlebar-no-drag flex items-center gap-2 cursor-default"
          >
            <img
              src="/brand/axon-emblem.webp?v=1"
              alt=""
              aria-hidden="true"
              data-axon-emblem="true"
              className="w-4 h-4 object-contain drop-shadow-[0_0_8px_rgba(56,189,248,0.55)]"
            />
            <span className="font-display text-[11px] font-bold tracking-[0.18em] uppercase text-txt-primary/90">
              {t('common:appName')}
            </span>
          </div>
        </header>

        <AuthStagePulseContext.Provider value={pulseContextValue}>
          <div className="relative z-10 flex-1 min-h-0 overflow-y-auto flex flex-col">
            {wide ? (
              <div className="min-h-full w-full flex flex-col flex-1">{children}</div>
            ) : (
              <main className="min-h-full flex flex-col items-center justify-center px-6 py-5">
                <div
                  className={`auth-card w-full max-w-[440px] ${
                    cardClassName.includes('p-0') ? '' : 'p-6'
                  } overflow-hidden ${cardClassName}`}
                >
                  {children}
                </div>
                {after}
              </main>
            )}
          </div>
        </AuthStagePulseContext.Provider>
      </div>
    );
  }

  return (
    <div className="auth-stage h-full overflow-y-auto">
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
