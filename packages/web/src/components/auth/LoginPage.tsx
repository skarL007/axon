import './loginLayout.css';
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
    <div className={`relative flex items-center justify-center ${compact ? 'mb-1.5' : 'mb-1'}`}>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-4 rounded-full bg-radial from-sky-400/20 via-violet-500/10 to-transparent blur-2xl"
      />
      <Mascot
        state={formMood === 'success' ? 'excited' : 'idle'}
        formMood={formMood}
        className="w-40 h-40 relative z-10"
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
            ? 'min-h-full flex-1 grid grid-cols-1 md:grid-cols-[1.16fr_1px_0.84fr] items-stretch'
            : 'login-web grid grid-cols-1 md:grid-cols-[1.35fr_auto_1fr] items-stretch'
        }
      >
        {/* Left column: Credentials form */}
        <div
          className={
            inLauncher
              ? 'px-10 pt-8 pb-4 flex flex-col justify-between'
              : 'p-6 sm:p-8 md:p-9 flex flex-col justify-center'
          }
        >
          <div className={inLauncher ? 'my-auto py-1 w-full max-w-[420px] mx-auto' : undefined}>
            {inLauncher && (
              <div className="flex items-center gap-3 mb-5">
                <div className="w-10 h-10 rounded-xl bg-white/[0.04] border border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_-10px_rgba(56,189,248,0.35)] flex items-center justify-center shrink-0">
                  <img
                    src="/brand/axon-emblem.webp?v=1"
                    alt=""
                    aria-hidden="true"
                    data-axon-emblem="true"
                    className="w-7 h-7 object-contain drop-shadow-[0_0_8px_rgba(56,189,248,0.45)]"
                  />
                </div>
                <div className="flex flex-col">
                  <span className="font-display text-sm font-bold tracking-[0.2em] uppercase text-txt-primary leading-none">
                    {t('common:appName')}
                  </span>
                  <span className="text-[10.5px] tracking-[0.12em] uppercase text-sky-300/75 mt-1.5">
                    {t('auth:brand.tagline')}
                  </span>
                </div>
              </div>
            )}

            <AuthHeading
              align="left"
              compact={inLauncher}
              title={t('auth:login.title')}
              subtitle={t('auth:login.subtitle')}
            />

            <form onSubmit={handleSubmit}>
              {retryAfter > 0 && (
                <div className="mb-4 p-2.5 bg-accent-amber/10 border border-accent-amber/30 rounded-xl text-sm">
                  <p className="font-medium text-accent-amber">{t('auth:login.rateLimited.title')}</p>
                  <p className="text-txt-secondary mt-0.5">{t('auth:login.rateLimited.retryIn', { seconds: retryAfter })}</p>
                </div>
              )}

              {error && (
                <div role="alert" className="mb-4 px-3 py-2.5 bg-accent-rose/10 border border-accent-rose/30 rounded-xl text-txt-danger text-sm">
                  {error}
                </div>
              )}

              <div className={inLauncher ? 'mb-3.5' : 'mb-4'}>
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
                  className="input-standard w-full h-11 px-3.5 rounded-xl bg-[#070a14]/90 border border-white/[0.10] focus:border-sky-400/60"
                  autoFocus
                  autoComplete="username"
                />
              </div>

              <div className={inLauncher ? 'mb-5' : 'mb-6'}>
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
                    className="input-standard w-full h-11 pl-3.5 pr-11 rounded-xl bg-[#070a14]/90 border border-white/[0.10] focus:border-sky-400/60"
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
                className="w-full h-11 px-4 rounded-xl font-semibold text-sm text-white bg-accent-primary hover:bg-accent-primary-hover active:brightness-95 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-[0_12px_28px_-10px_rgba(56,189,248,0.52)] cursor-pointer"
              >
                {retryAfter > 0
                  ? t('auth:login.rateLimited.retryIn', { seconds: retryAfter })
                  : isLoading
                    ? t('auth:login.submitting')
                    : t('common:actions.logIn')}
              </button>

              {!inLauncher && (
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

                  <Link
                    to="/download"
                    className="inline-flex items-center gap-1.5 text-xs text-txt-tertiary hover:text-txt-secondary transition-colors w-fit"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14" />
                    </svg>
                    <span>{t('auth:login.downloadDesktop')}</span>
                  </Link>
                </div>
              )}
            </form>
          </div>

          {inLauncher && (
            <div className="w-full max-w-[420px] mx-auto pt-3.5 mt-2 border-t border-white/[0.06] h-[54px] flex items-center justify-between gap-3 shrink-0">
              {showRegisterPrompt ? (
                <p className="text-xs text-txt-secondary">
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
              ) : (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-txt-tertiary/80 font-mono truncate max-w-[210px]">
                  <span className="w-1.5 h-1.5 rounded-full bg-sky-400/75 shrink-0" aria-hidden="true" />
                  <span className="truncate">{qrOrigin.replace(/^https?:\/\//i, '')}</span>
                </span>
              )}

              <button
                type="button"
                onClick={() => void window.backspace?.clearInstanceUrl?.()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] hover:border-white/[0.16] text-xs font-medium text-txt-secondary hover:text-txt-primary transition-all cursor-pointer shrink-0"
              >
                <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4" />
                </svg>
                <span>{t('auth:login.switchInstance')}</span>
              </button>
            </div>
          )}
        </div>

        {/* Vertical translucent divider (desktop) */}
        <div
          aria-hidden="true"
          className={`hidden md:block w-px ${inLauncher ? 'my-0' : 'my-7'} bg-gradient-to-b from-transparent via-white/[0.08] to-transparent`}
        />

        {/* Right column: Axo companion + Offline Mobile QR Code + Live status */}
        <div
          className={`flex flex-col items-center text-center ${
            inLauncher
              ? 'px-8 pt-8 pb-4 justify-between bg-[#050811]/55'
              : 'p-6 sm:p-8 justify-center bg-surface-base/40'
          } border-t md:border-t-0 border-white/[0.08]`}
        >
          <div className={inLauncher ? 'my-auto flex flex-col items-center' : 'flex flex-col items-center'}>
            <LoginAxoCompanion formMood={mascotFormMood} compact={inLauncher} />

            <div className={inLauncher ? 'flex flex-col items-center' : 'hidden md:flex flex-col items-center'}>
            {/* Crisp elevated QR card with quiet-zone padding for instant phone scan */}
            <div
              onPointerEnter={(e) => emitControlIntent(e.currentTarget, 'sky', 'curious')}
              onPointerLeave={clearControlIntent}
              className="bg-white/[0.97] p-2.5 rounded-2xl shadow-[0_18px_40px_-14px_rgba(0,0,0,0.72),0_0_26px_-10px_rgba(56,189,248,0.22)] ring-1 ring-sky-200/20 flex flex-col items-center"
            >
              <OfflineQrCode
                value={qrOrigin}
                size={inLauncher ? 120 : 144}
                quietZone={3}
                ariaLabel={t('auth:login.mobileQr.ariaLabel')}
              />
              <div className="mt-1.5 flex items-center gap-1 text-[10px] font-display font-bold tracking-wider uppercase text-slate-700">
                <AxonMark height={11} className="text-sky-600" />
                <span>{t('common:appName')}</span>
              </div>
            </div>

            <h2 className="font-display text-[15px] font-semibold text-txt-primary mt-3">
              {t('auth:login.mobileQr.title')}
            </h2>
            <p className="text-xs text-txt-secondary/90 leading-relaxed mt-1 max-w-[232px] text-balance">
              {t('auth:login.mobileQr.subtitle')}
            </p>

            </div>
            {/* Discreet live instance status pill anchored to the companion column */}
            <div className="mt-3 inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.09] text-[11px] font-medium text-txt-secondary">
              <span className="w-1.5 h-1.5 rounded-full bg-status-online shadow-[0_0_8px_rgba(94,234,180,0.85)]" aria-hidden="true" />
              <span>
                {instanceLabel} · {t('auth:login.instanceOnline')}
                {instanceVersion ? ` · ${instanceVersion}` : ''}
              </span>
            </div>
          </div>

          {inLauncher ? (
            <div className="w-full pt-3.5 mt-2 border-t border-white/[0.06] h-[54px] flex items-center justify-center shrink-0">
              {instanceInfo && (
                <SourceCodeLink
                  sourceCodeUrl={instanceInfo.sourceCodeUrl}
                  version={instanceInfo.version}
                  commit={instanceInfo.commit}
                  className="text-[11px] text-txt-tertiary/75 max-w-[280px]"
                />
              )}
            </div>
          ) : (
            instanceInfo && (
              <div className="mt-3.5 pt-3 w-full border-t border-beam/[0.08] flex justify-center">
                <SourceCodeLink
                  sourceCodeUrl={instanceInfo.sourceCodeUrl}
                  version={instanceInfo.version}
                  commit={instanceInfo.commit}
                />
              </div>
            )
          )}
        </div>
      </div>
    </AuthShell>
  );
}
