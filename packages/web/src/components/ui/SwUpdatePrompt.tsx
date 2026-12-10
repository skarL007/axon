import { useRegisterSW } from 'virtual:pwa-register/react';
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { hasProtectedActivity, useHasProtectedActivity } from '../../utils/activeSessionGuard';
import { holdVoiceSessionLock, runWhenNoVoiceSession } from '../../utils/voiceSessionLock';

const UPDATE_CHECK_INTERVAL_MS = 60_000;
const VISIBILITY_CHECK_THROTTLE_MS = 15_000;
const USER_IDLE_GRACE_MS = 15_000;
const MANUAL_RELOAD_FALLBACK_MS = 1_200;
const BUILD_ID_RE = /^[a-f0-9]{6,64}$/i;

function isInsideUpdatePill(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-sw-update-pill]') !== null;
}

function getRunningBuildId(): string | null {
  if (typeof document === 'undefined') return null;
  const raw = document.querySelector('meta[name="axon-build-id"]')?.getAttribute('content')?.trim() ?? '';
  return BUILD_ID_RE.test(raw) ? raw : null;
}

async function fetchCurrentWebBuildId(): Promise<string | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { buildId?: unknown };
    if (typeof body.buildId === 'string' && BUILD_ID_RE.test(body.buildId.trim())) {
      return body.buildId.trim();
    }
  } catch {
    // Offline or mid-deploy restart — retry on the next tick.
  }
  return null;
}

/**
 * Applies new frontend builds without dropping active sessions.
 *
 * The service worker runs in `prompt` mode (without `skipWaiting: true`), so a
 * new build waits instead of taking over on its own. Applying it swaps the
 * worker, which deletes the old build's precache, and the page then reloads
 * onto the new build. Therefore:
 *
 * - `SKIP_WAITING` is sent only when no tab of this origin holds a protected
 *   activity (voice/DM call, Watch Party, recording, or active file transfer).
 *   Each busy tab holds the shared Web Lock (`voiceSessionLock`) and the
 *   update runs under the exclusive lock.
 * - While the user is in a protected activity or actively typing/clicking, a
 *   discreet `.glass-pill` offers a 1-click "Update now" button (with an
 *   inline confirmation step if a protected activity is running) and otherwise
 *   auto-reloads as soon as the activity finishes and the user becomes idle.
 * - When Service Workers are unavailable (e.g. private browsing / registration
 *   error), a lightweight `/version.json` poller acts as fallback.
 */
export function SwAutoUpdate() {
  const { t } = useTranslation('common');
  const portalContainer = usePortalContainer();
  const [reloadPending, setReloadPending] = useState(false);
  const [versionUpdateAvailable, setVersionUpdateAvailable] = useState(false);
  const [swRegistration, setSwRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [swFallbackActive, setSwFallbackActive] = useState(() => (
    typeof navigator === 'undefined' || !navigator.serviceWorker
  ));
  const [userBusy, setUserBusy] = useState(false);
  const [waitingForOtherTab, setWaitingForOtherTab] = useState(false);
  const [pillDismissed, setPillDismissed] = useState(false);
  const [confirmingForceReload, setConfirmingForceReload] = useState(false);
  const [isApplyingUpdate, setIsApplyingUpdate] = useState(false);
  const [runningBuildState, setRunningBuildState] = useState<'unknown' | 'checking' | 'current' | 'stale'>('unknown');

  const initialBuildIdRef = useRef<string | null>(getRunningBuildId());
  const lastCheckAtRef = useRef<number>(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualReloadFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didReloadRef = useRef(false);
  const updatePendingRef = useRef(false);
  const manualReloadRequestedRef = useRef(false);

  const clearManualFallbackTimer = useCallback(() => {
    if (manualReloadFallbackTimerRef.current !== null) {
      clearTimeout(manualReloadFallbackTimerRef.current);
      manualReloadFallbackTimerRef.current = null;
    }
  }, []);

  const performReload = useCallback(() => {
    if (didReloadRef.current) return;
    didReloadRef.current = true;
    clearManualFallbackTimer();
    window.location.reload();
  }, [clearManualFallbackTimer]);

  useEffect(() => clearManualFallbackTimer, [clearManualFallbackTimer]);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (!registration) {
        setSwFallbackActive(true);
        return;
      }
      setSwRegistration(registration);
      setSwFallbackActive(false);
    },
    onRegisterError() {
      setSwFallbackActive(true);
    },
    // Suppresses the plugin's own immediate reload, which would ignore active sessions.
    onNeedReload() {},
  });

  const inProtectedActivity = useHasProtectedActivity();
  const hasUpdate = needRefresh || reloadPending || versionUpdateAvailable;
  updatePendingRef.current = hasUpdate;

  // When a waiting SW appears on a page that carries an embedded buildId
  // (<meta name="axon-build-id">), check /version.json so a fresh F5 load
  // already running the latest bundle never flashes the update pill or reloads
  // a second time when the waiting SW promotes in the background.
  useEffect(() => {
    if (!needRefresh || reloadPending || versionUpdateAvailable) {
      setRunningBuildState('unknown');
      return;
    }
    const runningBuildId = getRunningBuildId();
    if (!runningBuildId) {
      setRunningBuildState('stale');
      return;
    }
    let cancelled = false;
    setRunningBuildState('checking');
    void fetchCurrentWebBuildId().then((latestBuildId) => {
      if (cancelled) return;
      if (latestBuildId && latestBuildId === runningBuildId) {
        setRunningBuildState('current');
      } else {
        setRunningBuildState('stale');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needRefresh, reloadPending, versionUpdateAvailable]);

  // Reset confirmation and dismissal whenever a fresh update cycle begins.
  useEffect(() => {
    if (!hasUpdate) {
      setPillDismissed(false);
      setConfirmingForceReload(false);
      setIsApplyingUpdate(false);
      setWaitingForOtherTab(false);
      manualReloadRequestedRef.current = false;
      didReloadRef.current = false;
      clearManualFallbackTimer();
    }
  }, [hasUpdate, clearManualFallbackTimer]);

  useEffect(() => {
    if (!inProtectedActivity) setConfirmingForceReload(false);
  }, [inProtectedActivity]);

  // Listen for SW controller swaps (triggered by this tab or another tab).
  useEffect(() => {
    const container = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!container) return;
    let disposed = false;
    let previousController = container.controller;
    const onControllerChange = () => {
      if (manualReloadRequestedRef.current) {
        previousController = container.controller;
        performReload();
        return;
      }
      const hadPrevious = previousController !== null;
      previousController = container.controller;
      if (!hadPrevious) return;

      const runningBuildId = getRunningBuildId();
      if (!runningBuildId) {
        setReloadPending(true);
        return;
      }
      void fetchCurrentWebBuildId().then((latestBuildId) => {
        if (disposed) return;
        // A tab that already fetched the latest HTML via F5 (NetworkFirst
        // navigation) does not need a redundant second reload when the new SW
        // takes control in the background.
        if (latestBuildId && latestBuildId === runningBuildId) {
          return;
        }
        setReloadPending(true);
      });
    };
    container.addEventListener('controllerchange', onControllerChange);
    return () => {
      disposed = true;
      container.removeEventListener('controllerchange', onControllerChange);
    };
  }, [performReload]);

  // Poll for updates cleanly (with unmount cleanup, error swallowing,
  // visibilitychange & online triggers, plus /version.json fallback).
  const checkNow = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < VISIBILITY_CHECK_THROTTLE_MS) return;
    lastCheckAtRef.current = now;

    if (swRegistration) {
      try {
        await Promise.resolve(swRegistration.update());
      } catch {
        // Network offline or server mid-restart — next tick will retry.
      }
      return;
    }

    if (swFallbackActive) {
      const buildId = await fetchCurrentWebBuildId();
      if (!buildId) return;
      if (initialBuildIdRef.current === null) {
        initialBuildIdRef.current = buildId;
      } else if (initialBuildIdRef.current !== buildId) {
        setVersionUpdateAvailable(true);
      }
    }
  }, [swRegistration, swFallbackActive]);

  useEffect(() => {
    if (!swRegistration && !swFallbackActive) return;

    // Seed initial buildId immediately when running in non-SW fallback mode.
    if (swFallbackActive && initialBuildIdRef.current === null) {
      void checkNow(true);
    }

    const interval = setInterval(() => {
      void checkNow(true);
    }, UPDATE_CHECK_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkNow(false);
      }
    };
    const onOnline = () => {
      void checkNow(false);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [swRegistration, swFallbackActive, checkNow]);

  // Track recent interactive user input so an idle reload does not surprise
  // someone mid-click or mid-typing in a modal; backgrounding the tab clears it.
  useEffect(() => {
    const clearIdleTimer = () => {
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };

    const markInteractive = (event: Event) => {
      if (isInsideUpdatePill(event.target)) return;
      setUserBusy(true);
      clearIdleTimer();
      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        setUserBusy(false);
      }, USER_IDLE_GRACE_MS);
    };

    const onVisibility = () => {
      if (document.hidden) {
        clearIdleTimer();
        setUserBusy(false);
      }
    };

    window.addEventListener('keydown', markInteractive, { passive: true });
    window.addEventListener('pointerdown', markInteractive, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearIdleTimer();
      window.removeEventListener('keydown', markInteractive);
      window.removeEventListener('pointerdown', markInteractive);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Hold the cross-tab shared lock whenever this tab has a protected activity.
  useEffect(() => {
    if (!inProtectedActivity) return;
    const release = holdVoiceSessionLock();
    return release ?? undefined;
  }, [inProtectedActivity]);

  // Auto-apply / auto-reload once neither this tab nor any sibling tab is busy.
  useEffect(() => {
    if (manualReloadRequestedRef.current && (reloadPending || versionUpdateAvailable)) {
      performReload();
      return;
    }
    if (inProtectedActivity) return;
    const alreadyOnCurrentBuild = runningBuildState === 'current' && !reloadPending && !versionUpdateAvailable;
    if (userBusy && !alreadyOnCurrentBuild) return;
    if (reloadPending || versionUpdateAvailable) {
      performReload();
      return;
    }
    if (!needRefresh) return;
    const controller = new AbortController();
    let settled = false;
    // If the exclusive lock is not granted quickly, another tab is holding it;
    // surface the discreet pill so the user knows an update is queued (unless
    // this tab already loaded the latest bundle via F5).
    const waitHint = setTimeout(() => {
      if (!settled && !controller.signal.aborted && !alreadyOnCurrentBuild) setWaitingForOtherTab(true);
    }, 150);

    runWhenNoVoiceSession(
      // Re-read live stores: an activity can start after the lock was requested
      // but before React has run this effect's cleanup.
      async () => {
        if (hasProtectedActivity()) return;
        await updateServiceWorker();
      },
      controller.signal,
    )
      .catch((error: unknown) => {
        console.error('[SwAutoUpdate] Applying the waiting service worker failed', error);
      })
      .finally(() => {
        settled = true;
        clearTimeout(waitHint);
      });
    return () => {
      settled = true;
      clearTimeout(waitHint);
      controller.abort();
    };
  }, [inProtectedActivity, userBusy, runningBuildState, reloadPending, versionUpdateAvailable, needRefresh, updateServiceWorker, performReload]);

  const applyNow = useCallback(async () => {
    if (inProtectedActivity && !confirmingForceReload) {
      setConfirmingForceReload(true);
      return;
    }
    setConfirmingForceReload(false);
    setIsApplyingUpdate(true);
    manualReloadRequestedRef.current = true;

    // Purge cached HTML navigation entry on a best-effort basis so a hard reload
    // always fetches the freshest index.html and asset hashes.
    if (typeof window !== 'undefined' && 'caches' in window && typeof window.caches?.delete === 'function') {
      void window.caches.delete('axon-html-nav').catch(() => {});
    }

    if (reloadPending || versionUpdateAvailable || !needRefresh) {
      performReload();
      return;
    }

    // Guarantee a deterministic reload even if the waiting SW was already
    // promoted, became redundant, or fails to emit controllerchange.
    clearManualFallbackTimer();
    manualReloadFallbackTimerRef.current = setTimeout(() => {
      manualReloadFallbackTimerRef.current = null;
      performReload();
    }, MANUAL_RELOAD_FALLBACK_MS);

    try {
      await updateServiceWorker();

      let reg = swRegistration;
      if (
        !reg
        && typeof navigator !== 'undefined'
        && navigator.serviceWorker
        && typeof navigator.serviceWorker.getRegistration === 'function'
      ) {
        reg = (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ?? null;
      }

      if (reg?.waiting) {
        try {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        } catch {
          // Fallback timer above will reload cleanly.
        }
      } else if (reg && !reg.waiting && !reg.installing) {
        // Waiting worker already promoted or gone — reload onto the fresh bundle now.
        performReload();
      }
    } catch (error: unknown) {
      console.error('[SwAutoUpdate] Manual service worker update failed', error);
      performReload();
    }
  }, [
    inProtectedActivity,
    confirmingForceReload,
    reloadPending,
    versionUpdateAvailable,
    needRefresh,
    updateServiceWorker,
    swRegistration,
    performReload,
    clearManualFallbackTimer,
  ]);

  const suppressPillForCurrentBuild = !reloadPending && !versionUpdateAvailable
    && (runningBuildState === 'checking' || runningBuildState === 'current');
  const showPill = hasUpdate
    && !pillDismissed
    && !suppressPillForCurrentBuild
    && (inProtectedActivity || userBusy || waitingForOtherTab);
  if (!showPill) return null;

  const message = confirmingForceReload
    ? t('swUpdate.confirmSessionWarning')
    : inProtectedActivity || waitingForOtherTab
      ? t('swUpdate.waitingInSession')
      : t('swUpdate.ready');

  return createPortal(
    <div
      data-sw-update-pill="true"
      data-testid="sw-update-pill"
      role="status"
      aria-live="polite"
      style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
      className="pointer-events-auto fixed top-[calc(var(--titlebar-inset)+var(--safe-top)+0.75rem)] left-1/2 -translate-x-1/2 desktop:top-[calc(var(--titlebar-inset)+3.75rem)] desktop:right-5 desktop:left-auto desktop:bottom-auto desktop:translate-x-0 z-[290] max-w-[calc(100*var(--app-vw)-2rem)]"
    >
      <div className="glass-bubble inline-flex flex-wrap items-center gap-2.5 rounded-full pl-3.5 pr-2 py-1.5 text-xs text-txt-primary shadow-lg">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-accent-mint" />
        <span className="text-txt-secondary">{message}</span>
        <button
          type="button"
          disabled={isApplyingUpdate}
          onClick={() => void applyNow()}
          className="cursor-pointer disabled:opacity-60 disabled:cursor-wait rounded-full bg-accent-primary/20 px-2.5 py-1 text-xs font-medium text-txt-primary hover:bg-accent-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
        >
          {confirmingForceReload ? t('swUpdate.confirmReload') : t('swUpdate.reloadNow')}
        </button>
        {confirmingForceReload && (
          <button
            type="button"
            onClick={() => setConfirmingForceReload(false)}
            className="rounded-full px-2 py-1 text-xs text-txt-tertiary hover:text-txt-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
          >
            {t('actions.cancel')}
          </button>
        )}
        <button
          type="button"
          onClick={() => setPillDismissed(true)}
          aria-label={t('swUpdate.dismiss')}
          className="rounded-full p-1 text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
        >
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>,
    portalContainer,
  );
}
