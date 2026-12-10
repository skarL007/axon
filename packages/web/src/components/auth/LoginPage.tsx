import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { api, RateLimitError } from '../../api/client';
import type { InstanceInfoResponse } from '@backspace/shared';
import { SourceCodeLink } from '../ui/SourceCodeLink';
import { Mascot, type MascotFormMood } from '../ui/Mascot';
import { emitAxonEnvEvent, type AxonAccentKey, type AxonUiIntentMood } from '../ui/axonEnvironmentBus';
import { OfflineQrCode } from '../ui/OfflineQrCode';
import { AxonMark } from '../ui/AxonMark';
import { describeError } from '../../i18n/errors';
import { AuthHeading, AuthShell } from './AuthShell';
import { isElectron } from '../../platform/platform';

function LoginAxoCompanion({ formMood, compact = false }: { formMood: MascotFormMood; compact?: boolean }) {
  return (
    <div className={`flex items-center justify-center ${compact ? 'mb-0.5' : 'mb-1'}`}>
      <Mascot
        state={formMood === 'success' ? 'excited' : 'idle'}
        formMood={formMood}
        className={compact ? 'w-36 h-36 mb-0.5' : 'w-40 h-40 mb-1'}
        interactive
      />
    </div>
  );
}

export function LoginPage() {
  const { t } = useTranslation(['auth', 'common']);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [focusedField, setFocusedField] = useState<'username' | 'password' | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [retryAfter, setRetryAfter] = useState(0);
  const login = useAuthStore((s) => s.login);
  const isLoading = useAuthStore((s) => s.isLoading);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirect = searchParams.get('redirect');

  // AGPL § 13: anonymous users must be able to reach the source of the running
  // version. Fetched from the unauthenticated public info endpoint.
  const [instanceInfo, setInstanceInfo] = useState<InstanceInfoResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.instance.info()
      .then((info) => { if (!cancelled) setInstanceInfo(info); })
      .catch(() => { /* Non-critical — link is simply omitted if unreachable. */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = setInterval(() => {
      setRetryAfter((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAfter]);

  const qrOrigin = useMemo(() => {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      return window.location.origin;
    }
    return 'https://axon.local';
  }, []);

  const emitControlIntent = (el: HTMLElement | null, accent: AxonAccentKey, mood: AxonUiIntentMood) => {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    emitAxonEnvEvent({
      type: 'ui-intent',
      targetX: rect.left + rect.width * 0.5,
      targetY: rect.top + rect.height * 0.5,
      accent,
      mood,
    });
  };

  const clearControlIntent = () => {
    emitAxonEnvEvent({ type: 'ui-intent', mood: 'clear' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!username.trim()) {
      setError(t('auth:validation.usernameRequired'));
      emitAxonEnvEvent({ type: 'ui-intent', accent: 'rose', mood: 'alert' });
      return;
    }
    if (!password) {
      setError(t('auth:validation.passwordRequired'));
      emitAxonEnvEvent({ type: 'ui-intent', accent: 'rose', mood: 'alert' });
      return;
    }

    try {
      setIsSubmitting(true);
      await login(username.trim(), password);
      if (redirect && redirect.startsWith('/') && !redirect.startsWith('//')) {
        navigate(redirect);
      } else {
        navigate('/channels/@me');
      }
    } catch (err) {
      setIsSubmitting(false);
      emitAxonEnvEvent({ type: 'ui-intent', accent: 'rose', mood: 'alert' });
      if (err instanceof RateLimitError) {
        setRetryAfter(err.retryAfter);
        setError('');
      } else {
        setError(err instanceof Error ? describeError(err) : t('auth:login.failed'));
      }
    }
  };

  const isDisabled = isLoading || retryAfter > 0;
  const mascotFormMood: MascotFormMood =
    isSubmitting || isLoading
      ? 'success'
      : focusedField === 'password' && !showPassword
        ? 'privacy'
        : focusedField === 'username' || (focusedField === 'password' && showPassword)
          ? 'watching'
          : 'idle';
  const instanceLabel = instanceInfo?.name?.trim() || t('common:appName');
  const instanceVersion = instanceInfo?.version ? `v${instanceInfo.version}` : null;
  const inLauncher = isElectron();
  const showRegisterPrompt = instanceInfo?.registrationOpen !== false;

  return (
    <AuthShell wide cardClassName="p-0">
      <div
        className={
          inLauncher
            ? 'min-h-full flex-1 grid grid-cols-1 md:grid-cols-[1.28fr_auto_1fr] items-stretch'
            : 'grid grid-cols-1 md:grid-cols-[1.35fr_auto_1fr] items-stretch'
        }
      >
        {/* Left column: Credentials form */}
        <div
          className={
            inLauncher
              ? 'px-8 py-6 flex flex-col justify-center'
              : 'p-6 sm:p-8 md:p-9 flex flex-col justify-center'
          }
        >
          {inLauncher && (
            <div className="flex items-center gap-2.5 mb-3">
              <img
                src="/brand/axon-emblem.webp?v=1"
                alt=""
                aria-hidden="true"
                className="w-8 h-8 object-contain drop-shadow-[0_0_10px_rgba(56,189,248,0.45)]"
              />
              <div className="flex flex-col">
                <span className="font-display text-sm font-bold tracking-[0.16em] uppercase text-txt-primary leading-none">
                  {t('common:appName')}
                </span>
                <span className="text-[10px] tracking-[0.14em] uppercase text-sky-300/75 mt-1">
                  {t('auth:brand.tagline')}
                </span>
              </div>
            </div>
          )}

          <AuthHeading
            align="left"
            title={t('auth:login.title')}
            subtitle={t('auth:login.subtitle')}
          />

          <form onSubmit={handleSubmit}>
            {retryAfter > 0 && (
              <div className="mb-5 p-3 bg-accent-amber/10 border border-accent-amber/30 rounded-xl text-sm">
                <p className="font-medium text-accent-amber">{t('auth:login.rateLimited.title')}</p>
                <p className="text-txt-secondary mt-0.5">{t('auth:login.rateLimited.retryIn', { seconds: retryAfter })}</p>
              </div>
            )}

            {error && (
              <div role="alert" className="mb-5 p-3 bg-accent-rose/10 border border-accent-rose/30 rounded-xl text-txt-danger text-sm">
                {error}
              </div>
            )}

            <div className="mb-4">
              <label htmlFor="login-username" className="field-label">
                {t('common:labels.username')} <span className="text-txt-danger">*</span>
              </label>
              <input
                id="login-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                onFocus={() => setFocusedField('username')}
                onBlur={() => setFocusedField((cur) => (cur === 'username' ? null : cur))}
                className="input-standard w-full py-2.5 px-3.5 rounded-xl bg-surface-input/90 border border-white/[0.09] focus:border-sky-400/55"
                autoFocus
                autoComplete="username"
              />
            </div>

            <div className="mb-6">
              <label htmlFor="login-password" className="field-label">
                {t('common:labels.password')} <span className="text-txt-danger">*</span>
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onFocus={() => setFocusedField('password')}
                  onBlur={() => setFocusedField((cur) => (cur === 'password' ? null : cur))}
                  className="input-standard w-full py-2.5 pl-3.5 pr-11 rounded-xl bg-surface-input/90 border border-white/[0.09] focus:border-sky-400/55"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={(e) => {
                    setShowPassword((v) => !v);
                    const r = e.currentTarget.getBoundingClientRect();
                    emitAxonEnvEvent({
                      type: 'mascot-pulse',
                      x: r.left + r.width * 0.5,
                      y: r.top + r.height * 0.5,
                      accent: 'violet',
                      intensity: 0.65,
                      kind: 'wake',
                    });
                  }}
                  aria-label={showPassword ? t('auth:login.hidePassword') : t('auth:login.showPassword')}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-1.5 my-auto w-8 h-8 rounded-lg flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {showPassword ? (
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19" />
                      <path d="M14.12 14.12a3 3 0 11-4.24-4.24" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isDisabled}
              onPointerEnter={(e) => emitControlIntent(e.currentTarget, 'mint', 'excited')}
              onFocus={(e) => emitControlIntent(e.currentTarget, 'mint', 'excited')}
              onPointerLeave={clearControlIntent}
              onBlur={clearControlIntent}
              className="w-full py-3 px-4 rounded-xl font-semibold text-sm text-white bg-gradient-to-r from-sky-500 via-cyan-500 to-violet-500 hover:brightness-110 active:brightness-95 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-[0_10px_28px_-8px_rgba(56,189,248,0.5)] cursor-pointer"
            >
              {retryAfter > 0
                ? t('auth:login.rateLimited.retryIn', { seconds: retryAfter })
                : isLoading
                  ? t('auth:login.submitting')
                  : t('common:actions.logIn')}
            </button>

            <div className="mt-4 flex flex-col gap-2 text-sm">
              {showRegisterPrompt && (
                <p className="text-txt-secondary">
                  <Trans
                    t={t}
                    i18nKey="auth:login.registerPrompt"
                    components={{
                      actionLink: (
                        <Link
                          to={`/register${redirect ? `?redirect=${encodeURIComponent(redirect)}` : ''}`}
                          className="text-txt-link hover:underline font-medium"
                        />
                      ),
                    }}
                  />
                </p>
              )}

              {inLauncher ? (
                <button
                  type="button"
                  onClick={() => void window.backspace?.clearInstanceUrl?.()}
                  className="inline-flex items-center gap-1.5 text-xs text-txt-tertiary hover:text-txt-secondary transition-colors w-fit cursor-pointer"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
                  </svg>
                  <span>{t('auth:login.switchInstance')}</span>
                </button>
              ) : (
                <Link
                  to="/download"
                  className="inline-flex items-center gap-1.5 text-xs text-txt-tertiary hover:text-txt-secondary transition-colors w-fit"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14" />
                  </svg>
                  <span>{t('auth:login.downloadDesktop')}</span>
                </Link>
              )}
            </div>
          </form>
        </div>

        {/* Vertical translucent divider (desktop) */}
        <div
          aria-hidden="true"
          className={`hidden md:block w-px ${inLauncher ? 'my-5' : 'my-7'} bg-gradient-to-b from-transparent via-slate-400/20 to-transparent`}
        />

        {/* Right column (~42%): Axo companion + Offline Mobile QR Code + Live status */}
        <div
          className={`flex flex-col items-center justify-center text-center ${
            inLauncher ? 'p-6 bg-surface-base/30' : 'p-6 sm:p-8 bg-surface-base/40'
          } border-t md:border-t-0 border-white/[0.08]`}
        >
          <LoginAxoCompanion formMood={mascotFormMood} compact={inLauncher} />

          {/* Crisp white QR card with real quiet-zone padding for instant phone scan */}
          <div
            onPointerEnter={(e) => emitControlIntent(e.currentTarget, 'sky', 'curious')}
            onPointerLeave={clearControlIntent}
            className="bg-white p-2.5 rounded-2xl shadow-[0_14px_34px_rgba(0,0,0,0.42)] ring-1 ring-white/25 flex flex-col items-center"
          >
            <OfflineQrCode
              value={qrOrigin}
              size={inLauncher ? 128 : 144}
              quietZone={3}
              ariaLabel={t('auth:login.mobileQr.ariaLabel')}
            />
            <div className="mt-1.5 flex items-center gap-1 text-[10px] font-display font-bold tracking-wider uppercase text-slate-700">
              <AxonMark height={11} className="text-sky-600" />
              <span>{t('common:appName')}</span>
            </div>
          </div>

          <h2 className="font-display text-base font-semibold text-txt-primary mt-3">
            {t('auth:login.mobileQr.title')}
          </h2>
          <p className="text-xs text-txt-secondary leading-relaxed mt-1 max-w-[230px] text-balance">
            {t('auth:login.mobileQr.subtitle')}
          </p>

          {/* Discreet live instance status pill */}
          <div className="mt-3 inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surface-elevated/70 border border-white/[0.09] text-[11px] font-medium text-txt-secondary">
            <span className="w-1.5 h-1.5 rounded-full bg-status-online shadow-[0_0_8px_rgba(94,234,180,0.85)]" aria-hidden="true" />
            <span>
              {instanceLabel} · {t('auth:login.instanceOnline')}
              {instanceVersion ? ` · ${instanceVersion}` : ''}
            </span>
          </div>

          {instanceInfo && (
            <div className="mt-3 pt-3 w-full border-t border-beam/[0.08] flex justify-center">
              <SourceCodeLink
                sourceCodeUrl={instanceInfo.sourceCodeUrl}
                version={instanceInfo.version}
                commit={instanceInfo.commit}
              />
            </div>
          )}
        </div>
      </div>
    </AuthShell>
  );
}
