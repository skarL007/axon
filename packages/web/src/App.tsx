import React, { lazy, Suspense, useEffect } from 'react';
import { Routes, Route, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { LoginPage } from './components/auth/LoginPage';
import { RegisterPage } from './components/auth/RegisterPage';
import { AppLayout } from './components/layout/AppLayout';
import { JoinPage } from './components/JoinPage';
import { SwAutoUpdate } from './components/ui/SwUpdatePrompt';
import { TelemetryAsk } from './components/telemetry/TelemetryAsk';
import { ScreenShareSetup } from './components/voice/ScreenShareSetup';
import { RecordingIndicator } from './components/voice/RecordingIndicator';
import { AxonLoadingScreen } from './components/ui/AxonLoadingScreen';
import { ResourceMonitorWidget } from './components/ui/ResourceMonitorWidget';
import { useAuthStore } from './stores/authStore';
import { isElectron } from './platform/platform';

// Only visitors who open /download need it, so it stays out of the main chunk.
const DownloadPage = lazy(() => import('./components/download/DownloadPage').then(m => ({ default: m.DownloadPage })));

const COLD_BOOT_WITH_TOKEN = Boolean(useAuthStore.getState().token);

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  // i18n-check: allow-literal — the `; return` between the two elements is code, not text.
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function AuthRedirect({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  const [searchParams] = useSearchParams();
  const redirect = searchParams.get('redirect');
  if (token) {
    if (redirect && redirect.startsWith('/') && !redirect.startsWith('//')) {
      return <Navigate to={redirect} replace />;
    }
    return <Navigate to="/channels/@me" replace />;
  }
  return <>{children}</>;
}

export function App() {
  const location = useLocation();
  const token = useAuthStore((s) => s.token);
  const isAuthRoute = location.pathname === '/login' || location.pathname === '/register';
  const willRedirectToAuth =
    !token &&
    (location.pathname === '/' ||
      location.pathname.startsWith('/channels') ||
      location.pathname === '/explore' ||
      location.pathname === '/study' ||
      location.pathname === '/backspace');
  const isAuthWindowMode = isAuthRoute || willRedirectToAuth;
  const usesLauncherAuthShell =
    isAuthRoute || location.pathname === '/download' || location.pathname.startsWith('/join/');

  // Sync window mode BEFORE firing rendererReady so Electron resizes/centers the
  // hidden window to its exact auth/app dimensions before reveal (zero resize jump).
  useEffect(() => {
    if (!isElectron()) return;
    window.backspace?.setWindowMode?.(isAuthWindowMode ? 'auth' : 'app');
  }, [isAuthWindowMode]);

  // Boot-completion ping — disarms the main-process boot timer and reveals the
  // main window from behind the native launcher splash. Single fire on first commit.
  // When cold-booting an authenticated session inside Electron, hold the native
  // splash briefly while AppLayout hydrates the user/spaces so the user sees ONE
  // unified loading animation instead of two back-to-back loading screens.
  // Gated on VITE_FORCE_BOOT_STALL for the recovery smoke harness.
  useEffect(() => {
    if (import.meta.env.VITE_FORCE_BOOT_STALL) return;
    if (typeof window.backspace?.rendererReady === 'function') {
      const waitForHydration =
        isElectron() && COLD_BOOT_WITH_TOKEN && !isAuthWindowMode && !usesLauncherAuthShell;
      window.backspace.rendererReady(waitForHydration ? { waitForHydration: true } : undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- single fire on initial app commit
  }, []);

  const showTitleBar = isElectron();
  const isMacDesktop = showTitleBar && window.backspace?.platform === 'darwin';

  return (
    <div className={`flex flex-col ${showTitleBar ? 'h-screen' : 'contents'}`}>
      {showTitleBar && !usesLauncherAuthShell && (
        <div
          className={`flex-shrink-0 bg-surface-base border-b border-border-hard titlebar-drag flex items-center justify-between select-none ${
            isMacDesktop ? 'pl-[76px] pr-4' : 'pl-3.5 pr-[148px]'
          }`}
          style={{ height: 'var(--titlebar-inset)', borderBottomWidth: 'calc(1px / var(--interface-scale))' }}
        >
          <div className="pointer-events-none flex items-center gap-1.5 opacity-65">
            <img
              src="/brand/axon-emblem.webp?v=1"
              alt=""
              aria-hidden="true"
              className="w-3.5 h-3.5 object-contain"
            />
            <span className="font-display text-[10px] font-bold tracking-[0.22em] uppercase text-txt-tertiary leading-none">
              Axon
            </span>
          </div>
          {Boolean(token) && <ResourceMonitorWidget variant="titlebar" />}
        </div>
      )}
      <div className={showTitleBar ? 'flex-1 min-h-0' : 'contents'}>
        <SwAutoUpdate />
        <TelemetryAsk />
        <ScreenShareSetup />
        <RecordingIndicator />
        <Routes>
          <Route
            path="/login"
            element={
              <AuthRedirect>
                <LoginPage />
              </AuthRedirect>
            }
          />
          <Route
            path="/register"
            element={
              <AuthRedirect>
                <RegisterPage />
              </AuthRedirect>
            }
          />
          <Route
            path="/channels/:spaceId/:channelId?"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          />
          <Route
            path="/join/:inviteCode"
            element={<JoinPage />}
          />
          <Route
            path="/download"
            element={(
              <Suspense fallback={<AxonLoadingScreen authReady serversReady />}>
                <DownloadPage />
              </Suspense>
            )}
          />
          <Route
            path="/explore"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          />
          <Route
            path="/study"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          />
          <Route
            path="/backspace"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          />
          <Route path="/" element={<Navigate to="/channels/@me" replace />} />
          <Route path="*" element={<Navigate to="/channels/@me" replace />} />
        </Routes>
      </div>
    </div>
  );
}
