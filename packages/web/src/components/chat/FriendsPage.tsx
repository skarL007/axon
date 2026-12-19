import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import type { User } from '@backspace/shared';
import { useSocialStore, type TaggedFriend, type TaggedFriendRequest, type TaggedUser } from '../../stores/socialStore';
import { useAuthStore } from '../../stores/authStore';
import { useDiscoverStore, type TaggedDiscoverUser } from '../../stores/discoverStore';
import { useTranslation, Trans } from 'react-i18next';
import type { TFunction } from 'i18next';
import { describeError } from '../../i18n/errors';
import { useSpaceStore } from '../../stores/spaceStore';
import { useInstanceStore } from '../../stores/instanceStore';
import { useUIStore } from '../../stores/uiStore';
import { useFederationStore } from '../../stores/federationStore';
import { Avatar } from '../ui/Avatar';
import { MemberListToggleButton } from '../layout/MemberListToggleButton';
import { CompactSidebarToggleButton } from '../layout/CompactSidebarToggleButton';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { useDelayedLoading } from '../../hooks/useDelayedLoading';
import { getAvatarGradient } from '../../utils/gradients';
import { api } from '../../api/client';
import { FirstSpace } from '../layout/FirstSpace';
import { Mascot } from '../ui/Mascot';
import { emitAxonEnvEvent, type AxonAccentKey } from '../ui/axonEnvironmentBus';
import { CyberpunkBackdrop } from '../auth/CyberpunkBackdrop';
import { useActivityStore, activitiesFor } from '../../stores/activityStore';
import { ActivityCard, hasRichActivity, getActivityAccentClass } from '../ui/ActivityCard';
import { getPrimaryActivity } from '@backspace/shared/src/activities.js';
import { parseFederatedUsername, isFederationGlobeApplicable, userDisplayName } from '../../utils/identity';
import { useCanonicalUserView } from '../../utils/userViewLookup';
import { friendRequestTarget } from '../../utils/friendRequestTarget';
import { replaceEmojiShortcodes } from '../../utils/emojiShortcodes';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { presenceLabel } from '../../i18n/presence';

type SocialT = TFunction<['social', 'common']>;

function ActivityFriendItem({
  friend,
  isOffline,
  activities,
  isRichActivity,
  accentClass,
  mobile,
  onMobileClick,
  onDmClick,
}: {
  friend: TaggedFriend;
  isOffline: boolean;
  activities: import('@backspace/shared').Activity[];
  isRichActivity: boolean;
  accentClass: string;
  mobile?: boolean;
  onMobileClick: (userId: string) => void;
  onDmClick: (id: string, homeUserId?: string, homeInstance?: string | null) => void;
}) {
  const canonical = useCanonicalUserView(friend as unknown as User);
  const friendDisplayName = userDisplayName(canonical);

  const rowClass = isRichActivity
    ? `flex items-center gap-3 px-4 py-2.5 rounded-[10px] mb-1 cursor-pointer transition-colors glass-pill border-l-2 ${accentClass}`
    : 'flex items-center gap-3 px-4 py-2.5 rounded-[4px] hover:bg-interactive-hover cursor-pointer transition-colors active:bg-interactive-hover';

  return (
    <div
      onClick={() => {
        if (mobile) {
          onMobileClick(friend.id);
        } else {
          onDmClick(friend.id, friend.homeUserId ?? undefined, friend.homeInstance);
        }
      }}
      className={rowClass}
    >
      <Avatar
        src={canonical.avatar}
        name={friendDisplayName}
        size={36}
        status={isOffline ? 'offline' : canonical.status}
        className={isOffline ? 'opacity-60' : undefined}
        userId={canonical.homeUserId ?? canonical.id}
        avatarColor={canonical.avatarColor}
      />
      <div className="flex-1 min-w-0">
        <span className={`text-sm leading-[1.2] font-medium truncate ${isOffline ? 'text-txt-tertiary' : 'text-txt-primary'}`}>{friendDisplayName}</span>
        {!isOffline && isFederationGlobeApplicable(canonical) && (
          <div className="text-[10px] leading-[1.3] text-txt-tertiary truncate opacity-60">@{parseFederatedUsername(canonical.username).domain}</div>
        )}
        {!isOffline && (
          <ActivityCard
            activities={activities}
            fallbackCustomStatus={canonical.customStatus}
          />
        )}
      </div>
    </div>
  );
}

type Tab = 'online' | 'all' | 'pending' | 'add' | 'activity';

function tabLabel(t: SocialT, tab: Tab): string {
  switch (tab) {
    case 'online': return t('common:states.online');
    case 'all': return t('social:tabs.all');
    case 'pending': return t('social:tabs.pending');
    case 'add': return t('social:tabs.add');
    case 'activity': return t('social:tabs.activity');
  }
}

interface FriendsPageProps {
  mobile?: boolean;
}

export function FriendsPage({ mobile }: FriendsPageProps) {
  const { t } = useTranslation(['social', 'common']);
  const [activeTab, setActiveTab] = useState<Tab>('online');
  const [pendingUnfriend, setPendingUnfriend] = useState<{ id: string; name: string } | null>(null);
  const navigate = useNavigate();
  const upsertDmCopy = useSpaceStore((s) => s.upsertDmCopy);
  const addToast = useUIStore((s) => s.addToast);

  // If the user clicked "Retry your friend request" in the Connections panel
  // and we just navigated here, the federation store carries the original
  // target. Switching to the Add tab makes the AddFriendTab mount, which then
  // consumes the prefill into its query input. We only check on mount — the
  // store value is one-shot (cleared by AddFriendTab on consume).
  useEffect(() => {
    if (useFederationStore.getState().pendingFriendAddPrefill) {
      setActiveTab('add');
    }
  }, []);

  const {
    friends,
    requests,
    isLoading,
    loadFriends,
    loadRequests,
    updateFriendRequest,
    cancelFriendRequest,
    removeFriend
  } = useSocialStore();

  useEffect(() => {
    loadFriends();
    loadRequests();
  }, [loadFriends, loadRequests]);

  const userActivities = useActivityStore((s) => s.userActivities);
  const pushMobileScreen = useUIStore((s) => s.pushMobileScreen);

  const noSpaces = useSpaceStore(s => s.spaces.length === 0);
  const onlineFriends = friends.filter(f => f.status !== 'offline');
  const pendingIncoming = requests.filter(r => r.status === 'pending' && r.user?.id === r.fromId);
  const pendingOutgoing = requests.filter(r => r.status === 'pending' && r.user?.id === r.toId);

  const handleOpenDm = async (friendId: string, homeUserId?: string, homeInstance?: string | null) => {
    try {
      // Check if a DM already exists with this user (on any instance)
      const existing = useSpaceStore.getState().findExistingDmForUser({ id: friendId, homeUserId: homeUserId ?? undefined });
      if (existing) {
        useUIStore.getState().setShowDms(true);
        navigate(`/channels/@me/${existing.dm.id}`);
        return;
      }
      const dmChannel = await api.dm.create({
        userId: homeInstance ? undefined : friendId,
        homeUserId: homeUserId ?? undefined,
        homeInstance: homeInstance ?? undefined,
      });
      // The answer joins its conversation; open the conversation's row.
      const rowId = upsertDmCopy('', dmChannel, 'stated');
      navigate(`/channels/@me/${rowId}`);
    } catch (err) {
      addToast(t('social:sendMessage.failed', { reason: describeError(err) }), 'warning');
    }
  };

  const handleQuickVoiceOrSpace = useCallback(() => {
    const state = useSpaceStore.getState();
    const { spaces, channels, voiceChannelIds, channelToSpaceMap, lastSelectedSpaceId } = state;

    const preferredSpaceId =
      lastSelectedSpaceId && spaces.some((s) => s.id === lastSelectedSpaceId)
        ? lastSelectedSpaceId
        : spaces[0]?.id ?? null;

    // 1. Prefer a voice channel belonging to the last-selected (or first) space
    let targetSpaceId: string | null = null;
    let targetVoiceId: string | null = null;

    if (preferredSpaceId) {
      const loadedVoice = channels.find((c) => c.type === 'voice' && c.spaceId === preferredSpaceId);
      if (loadedVoice) {
        targetSpaceId = preferredSpaceId;
        targetVoiceId = loadedVoice.id;
      } else {
        for (const chId of voiceChannelIds) {
          if (channelToSpaceMap.get(chId) === preferredSpaceId) {
            targetSpaceId = preferredSpaceId;
            targetVoiceId = chId;
            break;
          }
        }
      }
    }

    // 2. Otherwise pick the first available voice channel across any joined space
    if (!targetVoiceId) {
      const anyLoadedVoice = channels.find((c) => c.type === 'voice');
      if (anyLoadedVoice) {
        targetSpaceId = anyLoadedVoice.spaceId;
        targetVoiceId = anyLoadedVoice.id;
      } else {
        for (const chId of voiceChannelIds) {
          const sId = channelToSpaceMap.get(chId);
          if (sId && spaces.some((s) => s.id === sId)) {
            targetSpaceId = sId;
            targetVoiceId = chId;
            break;
          }
        }
      }
    }

    if (targetSpaceId && targetVoiceId) {
      state.setCurrentSpace(targetSpaceId);
      useUIStore.getState().setShowDms(false);
      navigate(`/channels/${targetSpaceId}/${targetVoiceId}`);
      return;
    }

    if (preferredSpaceId) {
      state.setCurrentSpace(preferredSpaceId);
      useUIStore.getState().setShowDms(false);
      navigate(`/channels/${preferredSpaceId}`);
      return;
    }

    useUIStore.getState().openModal('createSpace');
  }, [navigate]);

  const emitLoungeIntent = useCallback((el: HTMLElement | null, accent: AxonAccentKey) => {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    emitAxonEnvEvent({
      type: 'ui-intent',
      targetX: rect.left + rect.width * 0.5,
      targetY: rect.top + rect.height * 0.5,
      accent,
      mood: accent === 'mint' ? 'excited' : 'curious',
    });
  }, []);

  const clearLoungeIntent = useCallback(() => {
    emitAxonEnvEvent({ type: 'ui-intent', mood: 'clear' });
  }, []);

  const showFriendsSpinner = useDelayedLoading(isLoading && friends.length === 0 && requests.length === 0, { threshold: 450 });

  const renderTabContent = () => {
    if (isLoading && friends.length === 0 && requests.length === 0) {
      return (
        <div className="lounge-stage-0812 flex-1 flex items-center justify-center">
          {showFriendsSpinner ? <LoadingSpinner /> : null}
        </div>
      );
    }

    switch (activeTab) {
      case 'online':
        if (!mobile && noSpaces && !friends.length && !requests.length) return <FirstSpace />;
        if (onlineFriends.length === 0) {
          return (
            <div
              data-lounge-stage="true"
              className="lounge-stage-0812 relative flex-1 overflow-hidden flex flex-col"
            >
              <CyberpunkBackdrop contained />

              <div className="relative z-10 flex-1 overflow-y-auto p-4 flex flex-col">
                <h2 className="text-xs font-bold text-txt-tertiary mb-2 tracking-wider px-2 flex-shrink-0">
                  {t('social:sections.online', { n: onlineFriends.length })}
                </h2>

                <div className="flex-1 flex flex-col items-center justify-center min-h-[380px] py-6 px-4 text-center">
                  <div className="flex flex-col items-center max-w-xl">
                    <div data-lounge-mascot-anchor="true" className="mb-3">
                      <Mascot
                        state="idle"
                        interactive
                        className={mobile ? 'w-56 h-56' : 'w-72 h-72'}
                      />
                    </div>

                    <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-surface-elevated/70 border border-sky-400/20 text-xs font-medium text-sky-200/90 mb-3.5 shadow-sm backdrop-blur-md">
                      <span className="w-1.5 h-1.5 rounded-full bg-status-online shadow-[0_0_8px_rgba(94,234,180,0.8)]" aria-hidden="true" />
                      <span>{t('social:empty.calmBadge')}</span>
                    </div>

                    <p className={`font-display ${mobile ? 'text-lg' : 'text-xl'} font-semibold text-txt-primary tracking-[-0.015em] text-balance`}>
                      {t('social:empty.online')}
                    </p>
                    <p className="text-txt-secondary text-sm mt-1.5 max-w-md text-balance">
                      {t('social:empty.onlineHint')}
                    </p>

                    <div className="flex flex-wrap items-center justify-center gap-2.5 mt-6">
                      <button
                        type="button"
                        onClick={() => setActiveTab('add')}
                        onPointerEnter={(e) => emitLoungeIntent(e.currentTarget, 'sky')}
                        onFocus={(e) => emitLoungeIntent(e.currentTarget, 'sky')}
                        onPointerLeave={clearLoungeIntent}
                        onBlur={clearLoungeIntent}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-semibold text-txt-primary bg-gradient-to-r from-sky-500/20 to-violet-500/20 border border-sky-400/35 hover:border-sky-300/60 hover:from-sky-500/30 hover:to-violet-500/30 transition-all shadow-[0_6px_20px_rgba(0,0,0,0.28)] backdrop-blur-md cursor-pointer"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" className="text-sky-300" aria-hidden="true">
                          <path d="M12 5v14M5 12h14" />
                        </svg>
                        <span>{t('social:empty.actions.addFriend')}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleQuickVoiceOrSpace}
                        onPointerEnter={(e) => emitLoungeIntent(e.currentTarget, 'mint')}
                        onFocus={(e) => emitLoungeIntent(e.currentTarget, 'mint')}
                        onPointerLeave={clearLoungeIntent}
                        onBlur={clearLoungeIntent}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-semibold text-txt-primary bg-surface-elevated/70 border border-white/[0.12] hover:border-emerald-400/40 hover:bg-surface-elevated transition-all shadow-[0_6px_20px_rgba(0,0,0,0.24)] backdrop-blur-md cursor-pointer"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-emerald-300" aria-hidden="true">
                          <path d="M12 2a3 3 0 00-3 3v7a3 3 0 006 0V5a3 3 0 00-3-3z" />
                          <path d="M19 10v2a7 7 0 01-14 0v-2M12 19v3M8 22h8" />
                        </svg>
                        <span>{t('social:empty.actions.joinVoice')}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleQuickVoiceOrSpace}
                        onPointerEnter={(e) => emitLoungeIntent(e.currentTarget, 'violet')}
                        onFocus={(e) => emitLoungeIntent(e.currentTarget, 'violet')}
                        onPointerLeave={clearLoungeIntent}
                        onBlur={clearLoungeIntent}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-semibold text-txt-primary bg-surface-elevated/70 border border-white/[0.12] hover:border-violet-400/45 hover:bg-surface-elevated transition-all shadow-[0_6px_20px_rgba(0,0,0,0.24)] backdrop-blur-md cursor-pointer"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-violet-300" aria-hidden="true">
                          <rect x="2" y="4" width="20" height="16" rx="3" />
                          <polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none" />
                        </svg>
                        <span>{t('social:empty.actions.watchTogether')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        }
        return (
          <div className="flex-1 overflow-y-auto p-4 flex flex-col">
            <h2 className="text-xs font-bold text-txt-tertiary mb-4 tracking-wider px-2 flex-shrink-0">
              {t('social:sections.online', { n: onlineFriends.length })}
            </h2>
            {onlineFriends.map(friend => (
              <FriendItem key={`${friend.id}:${friend._instanceOrigin}`} friend={friend} onRemove={() => setPendingUnfriend({ id: friend.id, name: userDisplayName(friend) })} onDm={() => handleOpenDm(friend.id, friend.homeUserId ?? undefined, friend.homeInstance)} />
            ))}
          </div>
        );
      case 'all':
        if (friends.length === 0) {
          return (
            <div
              data-lounge-stage="true"
              className="lounge-stage-0812 relative flex-1 overflow-hidden flex flex-col"
            >
              <CyberpunkBackdrop contained />
              <div className="relative z-10 flex-1 overflow-y-auto p-4 flex flex-col">
                <h2 className="text-xs font-bold text-txt-tertiary mb-2 tracking-wider px-2 flex-shrink-0">
                  {t('social:sections.all', { n: friends.length })}
                </h2>
                <div className="flex-1 flex flex-col items-center justify-center min-h-[340px] py-6 px-4 text-center">
                  <div className="flex flex-col items-center">
                    <div data-lounge-mascot-anchor="true" className="mb-3">
                      <Mascot
                        state="lonely"
                        interactive
                        className={mobile ? 'w-48 h-48' : 'w-60 h-60'}
                      />
                    </div>
                    <p className={`font-display ${mobile ? 'text-base' : 'text-lg'} font-semibold text-txt-primary text-balance max-w-md`}>
                      {t('social:empty.all')}
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('add')}
                      onPointerEnter={(e) => emitLoungeIntent(e.currentTarget, 'sky')}
                      onFocus={(e) => emitLoungeIntent(e.currentTarget, 'sky')}
                      onPointerLeave={clearLoungeIntent}
                      onBlur={clearLoungeIntent}
                      className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-semibold text-txt-primary bg-gradient-to-r from-sky-500/20 to-violet-500/20 border border-sky-400/35 hover:border-sky-300/60 transition-all backdrop-blur-md cursor-pointer"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" className="text-sky-300" aria-hidden="true">
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                      <span>{t('social:empty.actions.addFriend')}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        }
        return (
          <div className="flex-1 overflow-y-auto p-4 flex flex-col">
            <h2 className="text-xs font-bold text-txt-tertiary mb-4 tracking-wider px-2 flex-shrink-0">
              {t('social:sections.all', { n: friends.length })}
            </h2>
            {friends.map(friend => (
              <FriendItem key={`${friend.id}:${friend._instanceOrigin}`} friend={friend} onRemove={() => setPendingUnfriend({ id: friend.id, name: userDisplayName(friend) })} onDm={() => handleOpenDm(friend.id, friend.homeUserId ?? undefined, friend.homeInstance)} />
            ))}
          </div>
        );
      case 'pending':
        if ([...pendingIncoming, ...pendingOutgoing].length === 0) {
          return (
            <div
              data-lounge-stage="true"
              className="lounge-stage-0812 relative flex-1 overflow-hidden flex flex-col"
            >
              <CyberpunkBackdrop contained />
              <div className="relative z-10 flex-1 overflow-y-auto p-4 flex flex-col">
                <h2 className="text-xs font-bold text-txt-tertiary mb-2 tracking-wider px-2 flex-shrink-0">
                  {t('social:sections.pending', { n: pendingIncoming.length + pendingOutgoing.length })}
                </h2>
                <div className="flex-1 flex flex-col items-center justify-center min-h-[340px] py-6 px-4 text-center">
                  <div className="flex flex-col items-center">
                    <div data-lounge-mascot-anchor="true" className="mb-3">
                      <Mascot
                        state="sleeping"
                        interactive
                        className={mobile ? 'w-48 h-48' : 'w-60 h-60'}
                      />
                    </div>
                    <p className="text-txt-secondary text-sm text-balance max-w-md">{t('social:empty.pending')}</p>
                  </div>
                </div>
              </div>
            </div>
          );
        }
        return (
          <div className="flex-1 overflow-y-auto p-4 flex flex-col">
            <h2 className="text-xs font-bold text-txt-tertiary mb-4 tracking-wider px-2 flex-shrink-0">
              {t('social:sections.pending', { n: pendingIncoming.length + pendingOutgoing.length })}
            </h2>
            {pendingIncoming.map(req => (
              <RequestItem
                key={`${req.id}:${req._instanceOrigin}`}
                request={req}
                type="incoming"
                onAccept={() => updateFriendRequest(req.id, 'accepted')}
                onDecline={() => updateFriendRequest(req.id, 'declined')}
              />
            ))}
            {pendingOutgoing.map(req => (
              <RequestItem
                key={`${req.id}:${req._instanceOrigin}`}
                request={req}
                type="outgoing"
                onCancel={() => cancelFriendRequest(req.id)}
              />
            ))}
          </div>
        );
      case 'add':
        return (
          <AddFriendTab
            onOpenDm={handleOpenDm}
          />
        );
      case 'activity': {
        const activeFriends: TaggedFriend[] = [];
        const idleFriends: TaggedFriend[] = [];
        const offlineActivityFriends: TaggedFriend[] = [];
        for (const f of friends) {
          if (f.status === 'offline') {
            offlineActivityFriends.push(f);
            continue;
          }
          const acts = activitiesFor(userActivities, f, f._instanceOrigin);
          const primary = getPrimaryActivity(acts);
          if (primary && primary.type !== 'custom') {
            activeFriends.push(f);
          } else {
            idleFriends.push(f);
          }
        }

        const renderActivityFriend = (friend: TaggedFriend, isOffline = false) => {
          const activities = activitiesFor(userActivities, friend, friend._instanceOrigin);
          const isRichActivity = !isOffline && hasRichActivity(activities);
          const primary = getPrimaryActivity(activities);
          const accentClass = primary ? getActivityAccentClass(primary.type) : '';
          return (
            <ActivityFriendItem
              key={friend.id}
              friend={friend}
              isOffline={isOffline}
              activities={activities}
              isRichActivity={isRichActivity}
              accentClass={accentClass}
              mobile={mobile}
              onMobileClick={(userId) => pushMobileScreen('user-profile', { userId })}
              onDmClick={handleOpenDm}
            />
          );
        };

        return (
          <div className="flex-1 overflow-y-auto p-4">
            {activeFriends.length === 0 && idleFriends.length === 0 && offlineActivityFriends.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <Mascot state="sleeping" className="w-[100px] h-[100px]" />
                <div className="text-sm text-txt-tertiary mt-4 max-w-[240px]">
                  {t('social:empty.activity')}
                </div>
              </div>
            ) : (
              <>
                {activeFriends.length > 0 && (
                  <div className="mb-4">
                    <h2 className="text-xs font-bold text-txt-tertiary mb-2 tracking-wider px-2">
                      {t('social:sections.active', { n: activeFriends.length })}
                    </h2>
                    {activeFriends.map(f => renderActivityFriend(f))}
                  </div>
                )}
                {idleFriends.length > 0 && (
                  <div className="mb-4">
                    <h2 className="text-xs font-bold text-txt-tertiary mb-2 tracking-wider px-2">
                      {t('social:sections.online', { n: idleFriends.length })}
                    </h2>
                    {idleFriends.map(f => renderActivityFriend(f))}
                  </div>
                )}
                {offlineActivityFriends.length > 0 && (
                  <div>
                    <h2 className="text-xs font-bold text-txt-tertiary mb-2 tracking-wider px-2">
                      {t('social:sections.offline', { n: offlineActivityFriends.length })}
                    </h2>
                    {offlineActivityFriends.map(f => renderActivityFriend(f, true))}
                  </div>
                )}
              </>
            )}
          </div>
        );
      }
    }
  };

  const popMobileScreen = useUIStore((s) => s.popMobileScreen);

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-surface-chat h-full">
      {/* Header */}
      {mobile ? (
        <div className="min-h-12 px-2 flex items-center gap-2 border-b border-border-soft flex-shrink-0 z-10 bg-surface-base">
          <button
            type="button"
            onClick={popMobileScreen}
            aria-label={t('common:actions.back')}
            className="w-10 h-10 flex items-center justify-center rounded-md text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover transition-colors shrink-0"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
          </button>
          <span className="font-semibold text-sm text-txt-primary">{t('common:labels.friends')}</span>
        </div>
      ) : (
        <div className="h-12 px-2.5 wide:px-4 flex items-center gap-1.5 wide:gap-2 border-b border-border-hard flex-shrink-0 z-10 bg-surface-chat">
          <div className="flex items-center gap-1.5 wide:gap-2 shrink-0">
            <CompactSidebarToggleButton />
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" className="hidden wide:block text-txt-tertiary shrink-0" aria-hidden="true">
              <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
            </svg>
            <span className="hidden wide:inline font-bold text-sm wide:text-base text-txt-primary">{t('common:labels.friends')}</span>
          </div>
          <div className="hidden wide:block w-[1px] h-6 bg-surface-elevated mx-1 shrink-0" />
          <div className="flex items-center gap-1.5 wide:gap-4 flex-1 min-w-0 overflow-x-auto no-scrollbar">
            <TabButton active={activeTab === 'online'} onClick={() => setActiveTab('online')}>{t('common:states.online')}</TabButton>
            <TabButton active={activeTab === 'all'} onClick={() => setActiveTab('all')}>{t('social:tabs.all')}</TabButton>
            <TabButton active={activeTab === 'pending'} onClick={() => setActiveTab('pending')}>
              {t('social:tabs.pending')}
              {(pendingIncoming.length > 0) && (
                <span className="ml-2 px-1.5 py-0.5 bg-notification text-white text-[10px] rounded-full leading-none">
                  {pendingIncoming.length}
                </span>
              )}
            </TabButton>
          </div>
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('add')}
              className={`shrink-0 whitespace-nowrap min-h-[36px] wide:min-h-0 px-2.5 py-1 rounded text-[14px] font-medium transition-all ${
                activeTab === 'add' ? 'text-status-online bg-transparent' : 'bg-surface-elevated text-txt-link hover:bg-interactive-hover'
              }`}
            >
              {t('social:tabs.add')}
            </button>
          </div>
          <div className="ml-auto flex items-center gap-1 shrink-0">
            {friends.length > 0 && <MemberListToggleButton />}
          </div>
        </div>
      )}

      {/* Mobile tab bar */}
      {mobile && (
        <div className="flex border-b border-border-soft overflow-x-auto no-scrollbar">
          {(['online', 'all', 'pending', 'add', 'activity'] as Tab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`flex-1 shrink-0 whitespace-nowrap min-h-[44px] px-3 py-2.5 text-sm font-medium text-center border-b-2 transition-colors ${
                activeTab === tab
                  ? 'border-accent-primary text-txt-primary'
                  : 'border-transparent text-txt-secondary hover:text-txt-primary'
              }`}
            >
              {tabLabel(t, tab)}
              {tab === 'pending' && pendingIncoming.length > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 text-xs bg-notification text-white rounded-full">
                  {pendingIncoming.length}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {renderTabContent()}

      <ConfirmDialog
        isOpen={pendingUnfriend !== null}
        onClose={() => setPendingUnfriend(null)}
        onConfirm={async () => {
          if (pendingUnfriend) {
            await removeFriend(pendingUnfriend.id);
            setPendingUnfriend(null);
          }
        }}
        title={t('social:removeFriend.title')}
        description={t('social:removeFriend.description', { name: pendingUnfriend?.name ?? t('social:removeFriend.fallbackName') })}
        confirmLabel={t('common:actions.remove')}
        variant="danger"
      />
    </div>
  );
}

// ─── Add Friend Tab ─────────────────────────────────────────────────────────

function AddFriendTab({
  onOpenDm,
}: {
  onOpenDm: (userId: string, homeUserId?: string, homeInstance?: string | null) => void;
}) {
  const { t } = useTranslation(['social', 'common']);
  const searchUsers = useSocialStore((s) => s.searchUsers);
  const sendFriendRequest = useSocialStore((s) => s.sendFriendRequest);
  const friends = useSocialStore((s) => s.friends);
  const requests = useSocialStore((s) => s.requests);
  const currentUser = useAuthStore((s) => s.user);
  const instances = useInstanceStore((s) => s.instances);
  const addToast = useUIStore((s) => s.addToast);

  const discoverUsers = useDiscoverStore((s) => s.users);
  const discoverLoading = useDiscoverStore((s) => s.isLoading);
  const fetchDiscoverUsers = useDiscoverStore((s) => s.fetchUsers);
  const updateRelationship = useDiscoverStore((s) => s.updateRelationship);

  const [query, setQuery] = useState(() => {
    // Consume the federation store's pending friend-add prefill at mount so
    // a Retry click in the Connections panel lands here with the original
    // target already in the input. The consume call clears the store value
    // so subsequent mounts (e.g. tab switching) start empty.
    return useFederationStore.getState().consumePendingFriendAddPrefill() ?? '';
  });
  const [rawSearchResults, setRawSearchResults] = useState<TaggedUser[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [directAddLoading, setDirectAddLoading] = useState(false);

  // Fetch discover on mount
  useEffect(() => {
    fetchDiscoverUsers();
  }, [fetchDiscoverUsers]);

  // Debounced search with race condition guard
  useEffect(() => {
    if (!query.trim()) {
      setRawSearchResults([]);
      setSearchLoading(false);
      return;
    }
    let isActive = true;
    setSearchLoading(true);
    const timer = setTimeout(async () => {
      const results = await searchUsers(query.trim());
      if (isActive) {
        setRawSearchResults(results);
        setSearchLoading(false);
      }
    }, 300);
    return () => { isActive = false; clearTimeout(timer); };
  }, [query, searchUsers]);

  // Self-exclusion set
  const selfIds = useMemo(() => {
    const ids = new Set<string>();
    if (currentUser?.id) ids.add(`${currentUser.id}:`);
    for (const inst of instances) {
      if (inst.user?.id) ids.add(`${inst.user.id}:${inst.origin}`);
    }
    return ids;
  }, [currentUser?.id, instances]);

  const isSearchMode = query.trim().length > 0;

  // Enrich search results with friend/request status at render time
  const enrichedSearchResults: TaggedDiscoverUser[] = useMemo(() => {
    if (!isSearchMode) return [];
    return rawSearchResults
      .filter(u => !selfIds.has(`${u.id}:${u._instanceOrigin}`))
      .map(user => {
        const isFriend = friends.some(f => f.id === user.id && f._instanceOrigin === user._instanceOrigin);
        if (isFriend) {
          return { ...user, relationship: 'friends' as const, mutualFriendCount: 0, mutualSpaceCount: 0 };
        }
        const outbound = requests.find(r => r.status === 'pending' && r.user?.id === r.toId && r.user?.id === user.id && r._instanceOrigin === user._instanceOrigin);
        if (outbound) {
          return { ...user, relationship: 'outbound_pending' as const, requestId: outbound.id, mutualFriendCount: 0, mutualSpaceCount: 0 };
        }
        const inbound = requests.find(r => r.status === 'pending' && r.user?.id === r.fromId && r.user?.id === user.id && r._instanceOrigin === user._instanceOrigin);
        if (inbound) {
          return { ...user, relationship: 'inbound_pending' as const, requestId: inbound.id, mutualFriendCount: 0, mutualSpaceCount: 0 };
        }
        return { ...user, relationship: 'none' as const, mutualFriendCount: 0, mutualSpaceCount: 0 };
      });
  }, [rawSearchResults, friends, requests, selfIds, isSearchMode]);

  const trimmedQuery = query.trim();
  const directAt = trimmedQuery.lastIndexOf('@');
  // Allow bare handle (no @) or @ at non-edge position; hide @, @bob, bob@.
  const showDirectAdd = trimmedQuery.length > 0
    && (directAt === -1 || (directAt > 0 && directAt < trimmedQuery.length - 1));
  // Bare handle gets the home host appended for display only — submission
  // still uses the raw trimmed query.
  const directAddDisplay = directAt === -1
    ? `${trimmedQuery}@${window.location.host}`
    : trimmedQuery;

  // Direct Add handler
  const handleDirectAdd = async () => {
    setDirectAddLoading(true);
    try {
      await sendFriendRequest({ username: query.trim() });
      addToast(t('social:request.sent'), 'success');
      setQuery('');
    } catch (err) {
      addToast(describeError(err), 'warning');
    } finally {
      setDirectAddLoading(false);
    }
  };

  // No-op relationship change for search mode cards (useMemo re-derives from store)
  const noopRelationshipChange = useCallback(() => {}, []);

  // Determine which list to display
  const displayUsers = isSearchMode ? enrichedSearchResults : discoverUsers;
  const displayLoading = isSearchMode ? searchLoading : discoverLoading;
  const emptyLabel = isSearchMode
    ? t('social:add.noSearchResults')
    : t('social:add.noDiscoverable');

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="p-6 pb-4">
        {/* Header */}
        <div className="flex items-center gap-2 mb-2">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary">
            <path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
          </svg>
          <h2 className="text-base font-bold text-txt-primary">{t('social:add.title')}</h2>
        </div>
        <p className="text-sm text-txt-tertiary mb-4">
          <Trans
            t={t}
            i18nKey="social:add.hint"
            components={{ handle: <span className="font-medium text-txt-secondary" /> }}
          />
        </p>

        {/* Unified search input */}
        <div className="relative mb-4">
          <input
            type="text"
            placeholder={t('social:add.placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="input-search w-full px-4 py-3 rounded-lg"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-txt-tertiary hover:text-txt-secondary"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
              </svg>
            </button>
          )}
        </div>

        {/* Direct Add action row */}
        {showDirectAdd && (
          <div className="bg-surface-input rounded-lg p-3 mb-4 flex items-center gap-3">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary flex-shrink-0">
              <path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
            </svg>
            <div className="flex-1 min-w-0 text-sm text-txt-secondary">
              <Trans
                t={t}
                i18nKey="social:add.direct"
                values={{ handle: directAddDisplay }}
                components={{ handle: <span className="font-semibold text-txt-primary" /> }}
              />
            </div>
            <button
              onClick={handleDirectAdd}
              disabled={directAddLoading}
              className="btn-primary px-3 py-1.5 rounded-md text-sm flex-shrink-0"
            >
              {directAddLoading ? t('social:request.sending') : t('social:add.sendRequest')}
            </button>
          </div>
        )}
      </div>

      {/* Results grid */}
      <div className="px-6 pb-6">
        {!isSearchMode && (
          <div className="flex items-center gap-2 mb-4">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary">
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm-5.5-2.5l7.51-3.49L17.5 6.5 9.99 9.99 6.5 17.5zm5.5-6.6c.61 0 1.1.49 1.1 1.1s-.49 1.1-1.1 1.1-1.1-.49-1.1-1.1.49-1.1 1.1-1.1z" />
            </svg>
            <span className="text-xs font-semibold tracking-wider text-txt-tertiary">{t('social:add.discover')}</span>
          </div>
        )}

        {displayLoading && displayUsers.length === 0 ? (
          <div className="flex items-center justify-center h-32">
            <LoadingSpinner />
          </div>
        ) : displayUsers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-32 opacity-60">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary mb-2">
              <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
            </svg>
            <p className="text-txt-tertiary text-sm">{emptyLabel}</p>
          </div>
        ) : (
          <div className="card-grid">
            {isSearchMode
              ? enrichedSearchResults.map((user) => (
                  <UserDiscoverCard
                    key={`${user.id}:${user._instanceOrigin}`}
                    user={user}
                    onOpenDm={onOpenDm}
                    onRelationshipChange={noopRelationshipChange}
                  />
                ))
              : discoverUsers.map((user) => (
                  <UserDiscoverCard
                    key={`${user.id}:${user._instanceOrigin}`}
                    user={user}
                    onOpenDm={onOpenDm}
                    onRelationshipChange={updateRelationship}
                  />
                ))
            }
          </div>
        )}
      </div>

    </div>
  );
}

// ─── User Discover Card ─────────────────────────────────────────────────────

function UserDiscoverCard({
  user,
  onOpenDm,
  onRelationshipChange,
}: {
  user: TaggedDiscoverUser;
  onOpenDm: (userId: string, homeUserId?: string, homeInstance?: string | null) => void;
  onRelationshipChange: (userId: string, origin: string, relationship: TaggedDiscoverUser['relationship'], requestId?: string) => void;
}) {
  const { t } = useTranslation(['social', 'common']);
  const sendFriendRequest = useSocialStore((s) => s.sendFriendRequest);
  const updateFriendRequest = useSocialStore((s) => s.updateFriendRequest);
  const openModal = useUIStore((s) => s.openModal);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState('');

  const displayName = userDisplayName(user);
  const gradient = getAvatarGradient(user.homeUserId ?? user.id, displayName, user.avatarColor);
  const originLabel = user._instanceOrigin
    ? (() => { try { return new URL(user._instanceOrigin).host; } catch { return user._instanceOrigin; } })()
    : null;

  const avatarUrl = user.avatar
    ? (user.avatar.startsWith('http') || user.avatar.startsWith('/') ? user.avatar : `/api/uploads/${user.avatar}`)
    : null;
  const bannerUrl = user.banner
    ? (user.banner.startsWith('http') || user.banner.startsWith('/') ? user.banner : `/api/uploads/${user.banner}`)
    : null;

  const handleSendRequest = async () => {
    setActionLoading(true);
    setError('');
    try {
      const requestId = await sendFriendRequest(friendRequestTarget(user, user._instanceOrigin));
      onRelationshipChange(user.id, user._instanceOrigin, 'outbound_pending', requestId);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setActionLoading(false);
    }
  };

  const handleAccept = async () => {
    if (!user.requestId) return;
    setActionLoading(true);
    setError('');
    try {
      await updateFriendRequest(user.requestId, 'accepted');
      onRelationshipChange(user.id, user._instanceOrigin, 'friends');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setActionLoading(false);
    }
  };

  const handleDecline = async () => {
    if (!user.requestId) return;
    setActionLoading(true);
    setError('');
    try {
      await updateFriendRequest(user.requestId, 'declined');
      onRelationshipChange(user.id, user._instanceOrigin, 'none');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setActionLoading(false);
    }
  };

  const handleCancelRequest = async () => {
    if (!user.requestId) return;
    setActionLoading(true);
    setError('');
    try {
      const origin = user._instanceOrigin;
      const client = origin
        ? (useInstanceStore.getState().instances.find(i => i.origin === origin)?.api ?? api)
        : api;
      await client.social.cancelRequest(user.requestId);
      onRelationshipChange(user.id, user._instanceOrigin, 'none');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenProfile = () => {
    openModal('userProfile', { userId: user.id, user, origin: user._instanceOrigin });
  };

  const handleMessage = () => {
    onOpenDm(user.id, user.homeUserId ?? undefined, user.homeInstance);
  };

  return (
    <div className="bg-surface-channel rounded-lg border border-border-soft hover:border-border-hard overflow-hidden flex flex-col transition-colors">
      {/* Banner area */}
      <div className="h-24 relative overflow-hidden">
        {bannerUrl ? (
          <img src={bannerUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
        ) : (
          <div className="absolute inset-0" style={{ background: gradient.gradient }} />
        )}
        <div
          className="absolute bottom-0 inset-x-0 h-12"
          style={{ background: 'linear-gradient(to top, rgba(20,20,26,0.9), transparent)' }}
        />
        {originLabel && (
          <div className="absolute top-2 right-2 z-[2]">
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold backdrop-blur-sm bg-black/30 text-txt-secondary">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="opacity-60">
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z" />
              </svg>
              {originLabel}
            </span>
          </div>
        )}
      </div>

      {/* Overlapping avatar */}
      <div className="relative px-4 -mt-7 z-10">
        <button onClick={handleOpenProfile} className="block">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={displayName}
              className="w-12 h-12 rounded-full object-cover ring-[3px] ring-surface-channel shadow-lg"
            />
          ) : (
            <div
              className="w-12 h-12 rounded-full ring-[3px] ring-surface-channel shadow-lg flex items-center justify-center text-lg font-bold text-white/90"
              style={{ background: gradient.gradient }}
            >
              {displayName.charAt(0).toUpperCase()}
            </div>
          )}
        </button>
      </div>

      {/* Content */}
      <div className="px-4 pt-1.5 pb-3.5 flex flex-col flex-1">
        <button onClick={handleOpenProfile} className="text-left group">
          <h3 className="text-[14px] font-bold text-txt-primary truncate group-hover:underline">{displayName}</h3>
          <p className="text-[12px] text-txt-tertiary truncate">@{user.username}</p>
        </button>

        {user.bio && (
          <p className="text-[12px] text-txt-secondary line-clamp-2 mt-1.5 flex-1">{replaceEmojiShortcodes(user.bio)}</p>
        )}
        {!user.bio && <div className="flex-1" />}

        {/* Mutuals */}
        {(user.mutualFriendCount > 0 || user.mutualSpaceCount > 0) && (
          <div className="flex items-center gap-2.5 text-[11px] text-txt-tertiary mt-2 mb-2.5">
            {user.mutualFriendCount > 0 && (
              <span>{t('social:mutuals.friends', { count: user.mutualFriendCount })}</span>
            )}
            {user.mutualFriendCount > 0 && user.mutualSpaceCount > 0 && (
              <span className="text-txt-tertiary/40">·</span>
            )}
            {user.mutualSpaceCount > 0 && (
              <span>{t('social:mutuals.spaces', { count: user.mutualSpaceCount })}</span>
            )}
          </div>
        )}
        {user.mutualFriendCount === 0 && user.mutualSpaceCount === 0 && <div className="mt-2" />}

        {/* Error */}
        {error && (
          <div className="text-[11px] text-txt-danger mb-1.5 truncate">{error}</div>
        )}

        {/* Action button */}
        {user.relationship === 'none' && (
          <button
            onClick={handleSendRequest}
            disabled={actionLoading}
            className="btn-primary w-full py-1.5 text-[13px]"
          >
            {actionLoading ? t('social:request.sending') : t('social:request.send')}
          </button>
        )}
        {user.relationship === 'outbound_pending' && (
          <button
            onClick={handleCancelRequest}
            disabled={actionLoading || !user.requestId}
            className="w-full py-1.5 bg-accent-amber/15 hover:bg-accent-amber/25 text-accent-amber text-[13px] font-medium rounded transition-colors disabled:opacity-50"
          >
            {actionLoading ? t('social:request.cancelling') : t('social:request.pending')}
          </button>
        )}
        {user.relationship === 'inbound_pending' && (
          <div className="flex gap-2">
            <button
              onClick={handleAccept}
              disabled={actionLoading}
              className="flex-1 py-1.5 bg-status-online/20 hover:bg-status-online/30 text-status-online text-[13px] font-medium rounded transition-colors disabled:opacity-50"
            >
              {t('common:actions.accept')}
            </button>
            <button
              onClick={handleDecline}
              disabled={actionLoading}
              className="flex-1 py-1.5 bg-accent-rose/15 hover:bg-accent-rose/25 text-accent-rose text-[13px] font-medium rounded transition-colors disabled:opacity-50"
            >
              {t('common:actions.decline')}
            </button>
          </div>
        )}
        {user.relationship === 'friends' && (
          <button
            onClick={handleMessage}
            className="w-full py-1.5 bg-accent-mint/15 hover:bg-accent-mint/25 text-accent-mint text-[13px] font-medium rounded transition-colors"
          >
            {t('social:friend.message')}
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Shared Components ──────────────────────────────────────────────────────

function TabButton({ children, active, onClick }: { children: React.ReactNode, active: boolean, onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap min-h-[36px] wide:min-h-0 px-2.5 py-1 wide:px-2 wide:py-0.5 rounded-[4px] text-[15px] wide:text-[16px] font-medium transition-colors ${
        active ? 'bg-interactive-selected text-white' : 'text-txt-tertiary hover:bg-interactive-hover hover:text-txt-secondary'
      }`}
    >
      {children}
    </button>
  );
}

function FriendItem({ friend, onRemove, onDm }: { friend: TaggedFriend, onRemove: () => void, onDm: () => void }) {
  const { t } = useTranslation(['social', 'common']);
  const canonical = useCanonicalUserView(friend as unknown as User);
  const instanceLabel = friend._instanceOrigin ? (() => { try { return new URL(friend._instanceOrigin).host; } catch { return friend._instanceOrigin; } })() : '';
  const friendDisplayName = userDisplayName(canonical);
  return (
    <div className="flex items-center justify-between px-3 h-[62px] rounded-[8px] hover:bg-interactive-hover group transition-colors border-t border-interactive-muted mx-2">
      <div className="flex items-center gap-3">
        <Avatar src={canonical.avatar} name={friendDisplayName} size={32} status={canonical.status} userId={canonical.homeUserId ?? canonical.id} avatarColor={canonical.avatarColor} />
        <div className="flex flex-col leading-tight">
          <div className="flex items-center gap-1.5">
            <span className="text-txt-primary font-semibold text-[15px]">{friendDisplayName}</span>
            <span className="text-txt-tertiary text-[13px] opacity-60 group-hover:opacity-100 transition-opacity font-medium">@{friend.username}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[12px] text-txt-tertiary font-medium">{presenceLabel(t, friend.status)}</span>
            {instanceLabel && (
              <span className="text-[11px] text-txt-tertiary font-medium">{t('social:friend.viaInstance', { host: instanceLabel })}</span>
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 opacity-60 group-hover:opacity-100 transition-opacity pr-2">
        <button
          onClick={(e) => { e.stopPropagation(); onDm(); }}
          className="w-9 h-9 flex items-center justify-center bg-surface-base rounded-full text-txt-tertiary hover:text-txt-primary transition-colors"
          title={t('social:friend.message')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-5H6V7h12v2z" />
          </svg>
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          className="w-9 h-9 flex items-center justify-center bg-surface-base rounded-full text-txt-tertiary hover:text-txt-danger transition-colors"
          title={t('social:friend.remove')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
          </svg>
        </button>
      </div>
    </div>
  );
}

function RequestItem({ request, type, onAccept, onDecline, onCancel }: {
  request: TaggedFriendRequest;
  type: 'incoming' | 'outgoing';
  onAccept?: () => void;
  onDecline?: () => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation(['social', 'common']);
  const rawUser = request.user;
  const _FALLBACK_USER = { id: '', username: '', createdAt: 0, isAdmin: false, replicatedInstances: [] } as unknown as User;
  const canonicalUser = useCanonicalUserView((rawUser as unknown as User | null) ?? _FALLBACK_USER);
  const user = rawUser ? canonicalUser : null;
  if (!user) return null;
  const instanceLabel = request._instanceOrigin ? (() => { try { return new URL(request._instanceOrigin).host; } catch { return request._instanceOrigin; } })() : '';
  const reqDisplayName = userDisplayName(user);

  return (
    <div className="flex items-center justify-between px-3 py-2.5 rounded-lg hover:bg-interactive-hover group transition-colors border-t border-interactive-muted mx-2">
      <div className="flex items-center gap-3">
        <Avatar src={user.avatar} name={reqDisplayName} size={32} status={user.status as any} userId={user.homeUserId ?? user.id} avatarColor={user.avatarColor} />
        <div className="flex flex-col">
          <div className="flex items-center gap-1.5">
            <span className="text-txt-primary font-bold text-sm">{reqDisplayName}</span>
            <span className="text-txt-tertiary text-xs">@{user.username}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-txt-tertiary">{type === 'incoming' ? t('social:request.incoming') : t('social:request.outgoing')}</span>
            {instanceLabel && (
              <span className="text-[11px] text-txt-tertiary font-medium">{t('social:friend.viaInstance', { host: instanceLabel })}</span>
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {type === 'incoming' ? (
          <>
            <button
              onClick={() => onAccept?.()}
              className="p-2 bg-surface-base rounded-full text-status-online hover:bg-status-online hover:text-white transition-all"
              title={t('common:actions.accept')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
              </svg>
            </button>
            <button
              onClick={() => onDecline?.()}
              className="p-2 bg-surface-base rounded-full text-txt-danger hover:bg-accent-rose hover:text-white transition-all"
              title={t('common:actions.decline')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
              </svg>
            </button>
          </>
        ) : (
          <button
            onClick={() => onCancel?.()}
            className="p-2 bg-surface-base rounded-full text-txt-tertiary hover:text-txt-danger transition-all"
            title={t('social:request.cancel')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
