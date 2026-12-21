import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useAuthStore } from '../stores/authStore';
import { useSpaceStore, NotConnectedError } from '../stores/spaceStore';
import { useInstanceStore, RemoteLoginRequiredError, type RemoteLoginReason } from '../stores/instanceStore';
import { api, createApiClient } from '../api/client';
import { parseInviteInput, buildInstanceJoinUrl } from '../utils/inviteParser';
import { Avatar } from './ui/Avatar';
import { SourceCodeLink } from './ui/SourceCodeLink';
import { AuthShell } from './auth/AuthShell';
import type { InstanceInfoResponse, InvitePreview } from '@backspace/shared';
import {
  GUEST_NICKNAME_MIN,
  GUEST_NICKNAME_MAX,
  sanitizeGuestNickname,
  isValidGuestNickname,
  generateRandomGuestNickname,
} from '@backspace/shared';
import { describeError } from '../i18n/errors';
import { isAlreadyMemberError } from '../utils/joinErrors';
import { FallbackNotice } from './modals/RemotePasswordStep';

type JoinPhase = 'preview' | 'connect' | 'fallback' | 'other-instance' | 'already-member';

export function JoinPage() {
  const { t } = useTranslation(['auth', 'common']);
  const { inviteCode: rawInviteCode } = useParams<{ inviteCode: string }>();
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const loadUser = useAuthStore((s) => s.loadUser);
  const isAuthLoading = useAuthStore((s) => s.isLoading);
  const initSession = useAuthStore((s) => s.initSession);
  const logout = useAuthStore((s) => s.logout);
  const joinByCode = useSpaceStore((s) => s.joinByCode);
  const connectToRemote = useInstanceStore((s) => s.connectToRemote);
  const loginToRemote = useInstanceStore((s) => s.loginToRemote);

  // Hydrate auth store when token exists — useAuth() can't be used here because
  // it hard-redirects to /login when there's no token, and JoinPage is a public route.
  useEffect(() => {
    if (token && !user && !isAuthLoading) {
      loadUser();
    }
  }, [token, user, isAuthLoading, loadUser]);

  // AGPL § 13: anonymous visitors must be able to reach the source of the running
  // version from the public invite landing page.
  const [instanceInfo, setInstanceInfo] = useState<InstanceInfoResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    Promise.resolve(api.instance.info())
      .then((info) => { if (!cancelled && info) setInstanceInfo(info); })
      .catch(() => { /* Non-critical — link is omitted if unreachable. */ });
    return () => { cancelled = true; };
  }, []);

  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [isLoadingPreview, setIsLoadingPreview] = useState(true);

  const [phase, setPhase] = useState<JoinPhase>('preview');
  const [error, setError] = useState('');
  const [isJoining, setIsJoining] = useState(false);

  // Guest join state (unauthenticated visitors when space allows guest join)
  const [guestNickname, setGuestNickname] = useState('');
  const [isGuestJoining, setIsGuestJoining] = useState(false);

  // Federation connect state
  const [password, setPassword] = useState('');
  const [fallbackUsername, setFallbackUsername] = useState('');
  const [fallbackReason, setFallbackReason] = useState<RemoteLoginReason>('credential-refused');
  const [fallbackPassword, setFallbackPassword] = useState('');

  // Other instance state
  const [otherDomain, setOtherDomain] = useState('');

  // Parse the invite code from the URL
  const parsed = useMemo(() => {
    if (!rawInviteCode) return null;
    try {
      return parseInviteInput(rawInviteCode);
    } catch {
      return null;
    }
  }, [rawInviteCode]);

  // Fetch preview on mount
  useEffect(() => {
    if (!rawInviteCode) {
      setPreviewError(t('auth:join.errors.noCode'));
      setIsLoadingPreview(false);
      return;
    }

    if (!parsed) {
      setPreviewError(t('auth:join.errors.invalidCode'));
      setIsLoadingPreview(false);
      return;
    }

    setIsLoadingPreview(true);
    setPreviewError('');

    const fetchPreview = async () => {
      try {
        let client;
        if (parsed.origin) {
          client = createApiClient(parsed.origin, () => null);
        } else {
          client = api;
        }
        const data = await client.spaces.invitePreview(parsed.code);
        setPreview(data);
      } catch (err) {
        setPreviewError(err instanceof Error ? describeError(err) : t('auth:join.errors.loadFailed'));
      } finally {
        setIsLoadingPreview(false);
      }
    };

    fetchPreview();
  }, [rawInviteCode, parsed]);

  // Join handler
  const handleJoin = async () => {
    if (!parsed) return;
    setError('');
    setIsJoining(true);
    try {
      const space = await joinByCode(parsed.code, parsed.origin || undefined);
      navigate(`/channels/${space.id}`);
    } catch (err) {
      if (err instanceof NotConnectedError) {
        setPhase('connect');
        setError('');
      } else {
        if (isAlreadyMemberError(err)) {
          setPhase('already-member');
          setError('');
        } else {
          setError(err instanceof Error ? describeError(err) : t('auth:join.errors.joinFailed'));
        }
      }
    } finally {
      setIsJoining(false);
    }
  };

  // Guest join handler (no account/password required when space allows it)
  const handleGuestJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed || parsed.origin || !preview) return;
    setError('');
    const cleaned = sanitizeGuestNickname(guestNickname);
    if (cleaned !== null && !isValidGuestNickname(cleaned)) {
      setError(t('auth:guest.nicknameInvalid', { min: GUEST_NICKNAME_MIN, max: GUEST_NICKNAME_MAX }));
      return;
    }
    setIsGuestJoining(true);
    try {
      const response = await api.auth.guest({
        spaceInviteCode: parsed.code,
        ...(cleaned ? { nickname: cleaned } : {}),
      });
      initSession(response.token, response.user);
      navigate(`/channels/${response.space?.id ?? preview.spaceId}`);
    } catch (err) {
      setError(err instanceof Error ? describeError(err) : t('auth:join.errors.joinFailed'));
      setIsGuestJoining(false);
    }
  };

  // Federation connect handler
  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed?.origin) return;
    setError('');
    setIsJoining(true);
    try {
      await connectToRemote(parsed.origin, password, user?.displayName || undefined);
      const space = await joinByCode(parsed.code, parsed.origin);
      navigate(`/channels/${space.id}`);
    } catch (err) {
      if (err instanceof RemoteLoginRequiredError) {
        setPhase('fallback');
        setFallbackUsername(err.remoteUsername);
        setFallbackReason(err.reason);
        setFallbackPassword('');
        setError('');
      } else {
        if (isAlreadyMemberError(err)) {
          setPhase('already-member');
          setError('');
        } else {
          setError(err instanceof Error ? describeError(err) : t('auth:join.errors.connectFailed'));
        }
      }
    } finally {
      setIsJoining(false);
    }
  };

  // Fallback login handler
  const handleFallbackLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed?.origin) return;
    setError('');
    setIsJoining(true);
    try {
      await loginToRemote(parsed.origin, fallbackUsername, fallbackPassword);
      const space = await joinByCode(parsed.code, parsed.origin);
      navigate(`/channels/${space.id}`);
    } catch (err) {
      if (isAlreadyMemberError(err)) {
        setPhase('already-member');
        setError('');
      } else {
        setError(err instanceof Error ? describeError(err) : t('auth:join.errors.loginFailed'));
      }
    } finally {
      setIsJoining(false);
    }
  };

  // Other instance redirect
  const handleOtherInstanceRedirect = (e: React.FormEvent) => {
    e.preventDefault();
    const domain = otherDomain.trim();
    if (!domain) return;

    // Build the qualified invite code: code@originHost
    // If the invite is already qualified (arrived via redirect), preserve the original origin
    const originHost = parsed?.origin ? new URL(parsed.origin).host : window.location.host;
    const code = parsed?.code || rawInviteCode || '';
    const qualifiedCode = `${code}@${originHost}`;

    // The domain is typed here, so it is checked before it becomes a URL:
    // a path, a query, a fragment or a userinfo section in that field would
    // send the browser somewhere other than the instance the user named.
    const targetUrl = buildInstanceJoinUrl(domain, qualifiedCode);
    if (!targetUrl) {
      setError(t('auth:join.errors.domainOnly'));
      return;
    }
    window.location.href = targetUrl;
  };

  let hostDisplay = '';
  try {
    if (parsed?.origin) hostDisplay = new URL(parsed.origin).host;
  } catch { /* ignore */ }

  const redirectParam = rawInviteCode ? `?redirect=/join/${encodeURIComponent(rawInviteCode)}` : '';
  const sourceCodeFooter = instanceInfo?.sourceCodeUrl ? (
    <div className="mt-7 pt-4 border-t border-beam/[0.06] flex justify-center">
      <SourceCodeLink
        sourceCodeUrl={instanceInfo.sourceCodeUrl}
        version={instanceInfo.version}
        commit={instanceInfo.commit}
      />
    </div>
  ) : null;

  // Loading state
  if (isLoadingPreview) {
    return (
      <AuthShell bare>
        <div className="text-center" role="status">
          <svg className="animate-spin motion-reduce:animate-none w-8 h-8 text-accent-amber mx-auto mb-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-80" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <p className="text-txt-secondary text-body">{t('auth:join.loading')}</p>
        </div>
      </AuthShell>
    );
  }

  // Error state — invalid/expired invite
  if (previewError || !preview) {
    return (
      <AuthShell cardClassName="text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-accent-rose/10 flex items-center justify-center">
            <svg className="w-8 h-8 text-accent-rose" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
          </div>
          <h1 className="font-display text-title font-semibold text-txt-primary mb-2">{t('auth:join.invalid.title')}</h1>
          <p className="text-txt-secondary text-sm mb-6">
            {previewError || t('auth:join.invalid.description')}
          </p>
          {token ? (
            <button
              onClick={() => navigate('/channels/@me')}
              className="btn-primary px-6 py-2.5"
            >
              {t('auth:join.invalid.backToApp')}
            </button>
          ) : (
            <Link
              to="/login"
              className="btn-primary inline-block px-6 py-2.5"
            >
              {t('common:actions.logIn')}
            </Link>
          )}
          {sourceCodeFooter}
      </AuthShell>
    );
  }

  // Main invite page
  return (
    <AuthShell>
        {/* Space preview */}
        <div className="text-center mb-6">
          <div className="flex justify-center mb-4">
            <Avatar
              src={preview.icon ? (parsed?.origin ? `${parsed.origin}/api/uploads/${preview.icon}` : preview.icon) : null}
              name={preview.spaceName}
              size={72}
              avatarColor={preview.avatarColor}
            />
          </div>
          <p className="label-caps text-txt-tertiary mb-1">{t('auth:join.invitedTo')}</p>
          <h1 className="font-display text-display font-semibold text-txt-primary">{preview.spaceName}</h1>
          {preview.description && (
            <p className="text-txt-secondary text-sm mt-2">{preview.description}</p>
          )}
          <div className="flex items-center justify-center gap-4 mt-3 text-xs text-txt-tertiary">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-txt-tertiary/60" />
              {t('auth:join.memberCount', { count: preview.memberCount })}
            </span>
            <span>{preview.instanceName}</span>
          </div>
        </div>

        {error && (
          <div role="alert" className="mb-4 p-3 bg-accent-rose/10 border border-accent-rose/30 rounded-lg text-txt-danger text-sm">
            {error}
          </div>
        )}

        {/* Phase: preview — main join UI */}
        {phase === 'preview' && (
          <>
            {token && user ? (
              /* Authenticated user — show identity card + join */
              <div className="space-y-3">
                <div className="flex items-center gap-3 bg-surface-input/70 border border-beam/[0.06] rounded-lg p-3">
                  <Avatar
                    src={user.avatar || null}
                    name={user.displayName || user.username}
                    size={40}
                    avatarColor={user.avatarColor}
                  />
                  <div className="min-w-0">
                    <p className="text-txt-primary font-medium text-sm truncate">{user.displayName || user.username}</p>
                    <p className="text-txt-tertiary text-xs truncate">@{user.username}</p>
                  </div>
                </div>
                <button
                  onClick={handleJoin}
                  disabled={isJoining}
                  className="btn-primary w-full py-2.5"
                >
                  {isJoining ? t('auth:join.joining') : t('auth:join.joinAs', { name: user.displayName || user.username })}
                </button>
                <p className="text-center text-xs text-txt-tertiary">
                  {t('auth:join.notYou')}{' '}
                  <button
                    type="button"
                    onClick={() => { logout(); navigate(`/login${redirectParam}`); }}
                    className="text-txt-link hover:underline"
                  >
                    {t('auth:join.switchAccount')}
                  </button>
                  {' · '}
                  <button
                    type="button"
                    onClick={() => { setPhase('other-instance'); setError(''); }}
                    className="text-txt-link hover:underline"
                  >
                    {t('auth:join.otherInstance')}
                  </button>
                </p>
              </div>
            ) : token ? (
              /* Token exists but user still loading */
              <button
                disabled
                className="btn-primary w-full py-2.5"
              >
                {t('common:states.loading')}
              </button>
            ) : (
              /* Unauthenticated user */
              <div className="space-y-3">
                {preview.allowGuestJoin && !parsed?.origin && (
                  <>
                    <form onSubmit={handleGuestJoin} className="space-y-3 rounded-xl bg-surface-input/50 border border-accent-mint/20 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-mint">
                          <span className="w-1.5 h-1.5 rounded-full bg-accent-mint" />
                          {t('auth:guest.quickEntryBadge')}
                        </span>
                      </div>
                      <div>
                        <label htmlFor="guest-join-nickname" className="label-caps block text-txt-secondary mb-1.5">
                          {t('auth:guest.nicknameLabel')}
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="guest-join-nickname"
                            type="text"
                            value={guestNickname}
                            onChange={(e) => setGuestNickname(e.target.value)}
                            maxLength={GUEST_NICKNAME_MAX}
                            placeholder={t('auth:guest.nicknamePlaceholder')}
                            className="input-standard flex-1 py-2.5 rounded-lg text-base desktop:text-sm"
                            disabled={isGuestJoining}
                            autoComplete="nickname"
                          />
                          <button
                            type="button"
                            onClick={() => setGuestNickname(generateRandomGuestNickname())}
                            disabled={isGuestJoining}
                            title={t('auth:guest.randomButton')}
                            aria-label={t('auth:guest.randomButton')}
                            className="shrink-0 h-[42px] px-3 rounded-lg bg-surface-input hover:bg-interactive-active border border-white/[0.08] text-txt-secondary hover:text-txt-primary transition-colors flex items-center gap-1.5 text-xs font-medium disabled:opacity-50"
                          >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <rect x="3" y="3" width="18" height="18" rx="3" />
                              <circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none" />
                              <circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none" />
                              <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
                              <circle cx="8.5" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
                              <circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
                            </svg>
                            <span className="hidden desktop:inline">{t('auth:guest.randomShort')}</span>
                          </button>
                        </div>
                        <p className="text-[11.5px] text-txt-tertiary mt-1.5">
                          {t('auth:guest.nicknameHint')}
                        </p>
                      </div>
                      <button
                        type="submit"
                        disabled={isGuestJoining}
                        className="btn-primary w-full py-2.5"
                      >
                        {isGuestJoining
                          ? t('auth:join.joining')
                          : guestNickname.trim()
                            ? t('auth:guest.joinWithNick')
                            : t('auth:guest.joinRandom')}
                      </button>
                    </form>

                    {/* Divider */}
                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-px bg-border-soft" />
                      <span className="text-xs text-txt-tertiary">{t('common:labels.or')}</span>
                      <div className="flex-1 h-px bg-border-soft" />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Link
                        to={`/login${redirectParam}`}
                        className="block py-2.5 bg-surface-input hover:bg-interactive-active text-txt-primary text-sm font-medium rounded-lg transition-colors text-center"
                      >
                        {t('auth:join.loginToJoin')}
                      </Link>
                      <Link
                        to={`/register${redirectParam}`}
                        className="block py-2.5 bg-surface-input hover:bg-interactive-active text-txt-primary text-sm font-medium rounded-lg transition-colors text-center"
                      >
                        {t('auth:join.createAccount')}
                      </Link>
                    </div>
                  </>
                )}

                {(!preview.allowGuestJoin || Boolean(parsed?.origin)) && (
                  <>
                    <Link
                      to={`/login${redirectParam}`}
                      className="btn-primary block w-full py-2.5 text-center"
                    >
                      {t('auth:join.loginToJoin')}
                    </Link>
                    <Link
                      to={`/register${redirectParam}`}
                      className="block w-full py-2.5 bg-surface-input hover:bg-interactive-active text-txt-primary font-medium rounded-lg transition-colors text-center"
                    >
                      {t('auth:join.createAccount')}
                    </Link>

                    {/* Divider */}
                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-px bg-border-soft" />
                      <span className="text-xs text-txt-tertiary">{t('common:labels.or')}</span>
                      <div className="flex-1 h-px bg-border-soft" />
                    </div>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => { setPhase('other-instance'); setError(''); }}
                  className="block w-full py-2.5 bg-surface-input hover:bg-interactive-active text-txt-primary font-medium rounded-lg transition-colors text-center"
                >
                  {t('auth:join.otherInstance')}
                </button>
              </div>
            )}
          </>
        )}

        {/* Phase: other-instance — domain input for federation redirect */}
        {phase === 'other-instance' && (
          <form onSubmit={handleOtherInstanceRedirect}>
            <label className="label-caps block text-txt-secondary mb-1.5">
              {t('auth:join.domain.label')}
            </label>
            <div className="flex gap-2 mb-1.5">
              <input
                type="text"
                value={otherDomain}
                onChange={(e) => setOtherDomain(e.target.value)}
                placeholder={t('auth:join.domain.placeholder')}
                className="input-standard flex-1 py-2.5 rounded-lg"
                autoFocus
              />
              <button
                type="submit"
                disabled={!otherDomain.trim()}
                className="btn-primary px-4 py-2 text-sm"
              >
                {t('auth:join.domain.go')}
              </button>
            </div>
            <p className="text-xs text-txt-tertiary mb-4">
              {t('auth:join.domain.redirectNote')}
            </p>
            <button
              type="button"
              onClick={() => { setPhase('preview'); setOtherDomain(''); setError(''); }}
              className="px-4 py-2.5 text-txt-tertiary hover:text-txt-secondary text-sm transition-colors"
            >
              {t('common:actions.back')}
            </button>
          </form>
        )}

        {/* Phase: connect — password prompt for federation */}
        {phase === 'connect' && (
          <form onSubmit={handleConnect}>
            <input type="text" autoComplete="username" value={user?.username || ''} readOnly tabIndex={-1} className="sr-only" />
            {/* Identity card */}
            <div className="flex items-center gap-3 bg-surface-input/70 border border-beam/[0.06] rounded-lg p-3 mb-3">
              <Avatar
                src={user?.avatar || null}
                name={user?.displayName || user?.username || '?'}
                size={40}
                avatarColor={user?.avatarColor}
              />
              <div className="min-w-0">
                <p className="text-txt-primary font-medium text-sm truncate">{user?.displayName || user?.username}</p>
                <p className="text-txt-tertiary text-xs truncate">@{user?.username}</p>
              </div>
            </div>
            <p className="text-txt-tertiary text-xs mb-4">
              <Trans
                t={t}
                i18nKey="auth:join.connect.connectingTo"
                values={{ host: hostDisplay }}
                components={{ host: <span className="text-txt-secondary font-medium" /> }}
              />
            </p>
            <div className="mb-4">
              <label className="label-caps block text-txt-secondary mb-1.5">
                {t('common:labels.password')}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('auth:join.connect.passwordPlaceholder')}
                className="input-standard w-full py-2.5 rounded-lg"
                disabled={isJoining}
                autoFocus
                autoComplete="current-password"
              />
              <p className="text-xs text-txt-tertiary mt-1">
                {t('auth:join.connect.passwordNote', { host: hostDisplay })}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => { setPhase('preview'); setPassword(''); setError(''); }}
                className="px-4 py-2.5 text-txt-tertiary hover:text-txt-secondary text-sm transition-colors"
              >
                {t('common:actions.back')}
              </button>
              <button
                type="submit"
                disabled={isJoining || !password}
                className="btn-primary flex-1 py-2.5"
              >
                {isJoining ? t('auth:join.connect.submitting') : t('auth:join.connect.submit')}
              </button>
            </div>
          </form>
        )}

        {/* Phase: already-member — green success with auto-redirect */}
        {phase === 'already-member' && preview && (
          <AlreadyMemberCard spaceName={preview.spaceName} spaceId={preview.spaceId} navigate={navigate} />
        )}

        {/* Phase: fallback — the account's own credentials on the remote */}
        {phase === 'fallback' && (
          <form onSubmit={handleFallbackLogin}>
            <FallbackNotice reason={fallbackReason} host={hostDisplay} className="mb-3" />
            <div className="mb-4 space-y-3">
              <div>
                <label className="label-caps block text-txt-secondary mb-1.5">{t('common:labels.username')}</label>
                <input
                  type="text"
                  value={fallbackUsername}
                  onChange={(e) => setFallbackUsername(e.target.value)}
                  placeholder={t('auth:join.fallback.usernamePlaceholder')}
                  className="input-standard w-full py-2.5 rounded-lg"
                  disabled={isJoining}
                  autoComplete="username"
                />
              </div>
              <div>
                <label className="label-caps block text-txt-secondary mb-1.5">{t('auth:join.fallback.passwordLabel')}</label>
                <input
                  type="password"
                  value={fallbackPassword}
                  onChange={(e) => setFallbackPassword(e.target.value)}
                  placeholder={t('auth:join.fallback.passwordPlaceholder')}
                  className="input-standard w-full py-2.5 rounded-lg"
                  disabled={isJoining}
                  autoFocus
                  autoComplete="current-password"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => { setPhase('connect'); setFallbackPassword(''); setError(''); }}
                className="px-4 py-2.5 text-txt-tertiary hover:text-txt-secondary text-sm transition-colors"
              >
                {t('common:actions.back')}
              </button>
              <button
                type="submit"
                disabled={isJoining || !fallbackUsername || !fallbackPassword}
                className="btn-primary flex-1 py-2.5"
              >
                {isJoining ? t('auth:join.fallback.submitting') : t('auth:join.fallback.submit')}
              </button>
            </div>
          </form>
        )}

        {/* AGPL § 13: source offer for anonymous visitors on /join/:inviteCode. */}
        {sourceCodeFooter}
    </AuthShell>
  );
}

function AlreadyMemberCard({ spaceName, spaceId, navigate }: { spaceName: string; spaceId: string; navigate: (path: string) => void }) {
  const { t } = useTranslation(['auth']);
  useEffect(() => {
    const timer = setTimeout(() => navigate(`/channels/${spaceId}`), 2000);
    return () => clearTimeout(timer);
  }, [spaceId, navigate]);

  return (
    <div className="text-center">
      <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-accent-mint/10 flex items-center justify-center">
        <svg className="w-6 h-6 text-accent-mint" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <p className="text-txt-primary font-medium mb-1">{t('auth:join.alreadyMember.title', { space: spaceName })}</p>
      <p className="text-txt-tertiary text-xs mb-4">{t('auth:join.alreadyMember.redirecting')}</p>
      <button
        onClick={() => navigate(`/channels/${spaceId}`)}
        className="btn-primary px-6 py-2.5"
      >
        {t('auth:join.alreadyMember.go', { space: spaceName })}
      </button>
    </div>
  );
}
