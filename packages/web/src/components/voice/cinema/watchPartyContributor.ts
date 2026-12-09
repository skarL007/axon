import { useMemo } from 'react';
import type { User, WatchPartySource } from '@backspace/shared';
import {
  youtubeThumbnailUrl,
  type ParsedWatchPartyMultiLinkValid,
} from '@backspace/shared/src/watchParty';
import { useAuthStore } from '../../../stores/authStore';
import { useVoiceStore } from '../../../stores/voiceStore';
import { channelShownUser, useChannelUser, useSelfIdInChannel } from '../../../utils/channelUser';
import { userDisplayName } from '../../../utils/identity';

export interface WatchPartyContributor {
  userId: string;
  name: string | null;
  avatar: string | null;
  avatarColor: string | null;
  nameColor: string | null;
  user?: User;
  isSelf: boolean;
}

export interface DraftWatchPartyLink {
  id: string;
  rawUrl: string;
  kind: 'youtube' | 'youtube_playlist' | 'url';
  thumbnailUrl: string | null;
  label: string;
  subLabel: string;
}

/**
 * Resolves the participant who added a watch-party queue item using:
 * 1. Channel roster (`useChannelUser` + `channelShownUser`, including per-space nick/avatar/color)
 * 2. Active voice room participants (`useVoiceStore.participants`)
 * 3. Signed-in user (`useAuthStore.user`) when `isSelf`
 * 4. Server-provided `fallbackName` (`item.addedByName`)
 */
export function useWatchPartyContributor(
  channelId: string | null,
  userId: string | null | undefined,
  fallbackName?: string | null,
): WatchPartyContributor | null {
  const channelUser = useChannelUser(channelId, userId ?? null);
  const selfId = useSelfIdInChannel(channelId);
  const authUser = useAuthStore((s) => s.user);
  const voiceParticipants = useVoiceStore((s) => s.participants);

  return useMemo(() => {
    if (!userId) return null;
    const isSelf = Boolean(
      (selfId && selfId === userId)
      || (authUser && (authUser.id === userId || authUser.homeUserId === userId)),
    );

    if (channelUser) {
      const shown = channelShownUser(channelUser);
      return {
        userId,
        name: userDisplayName(shown) || fallbackName?.trim() || null,
        avatar: shown.avatar ?? null,
        avatarColor: shown.avatarColor ?? null,
        nameColor: channelUser.nameColor,
        user: shown,
        isSelf,
      };
    }

    const voiceMatch = voiceParticipants.find(
      (p) => p.userId === userId || p.identity === userId || p.homeUserId === userId,
    );
    if (voiceMatch) {
      const cached = voiceMatch.cachedUser;
      return {
        userId,
        name: (cached ? userDisplayName(cached) : null) || voiceMatch.username || fallbackName?.trim() || null,
        avatar: cached?.avatar ?? null,
        avatarColor: cached?.avatarColor ?? null,
        nameColor: null,
        user: cached ?? undefined,
        isSelf: isSelf || voiceMatch.isLocal,
      };
    }

    if (isSelf && authUser) {
      return {
        userId,
        name: userDisplayName(authUser) || fallbackName?.trim() || null,
        avatar: authUser.avatar ?? null,
        avatarColor: authUser.avatarColor ?? null,
        nameColor: null,
        user: authUser,
        isSelf: true,
      };
    }

    return {
      userId,
      name: fallbackName?.trim() || null,
      avatar: null,
      avatarColor: null,
      nameColor: null,
      isSelf,
    };
  }, [userId, selfId, authUser, channelUser, voiceParticipants, fallbackName]);
}

/** Human-readable fallback label for a watch-party source without a title yet. */
export function watchPartyItemLabel(source: WatchPartySource, fallback: string): string {
  if (source.title) return source.title;
  try {
    const url = new URL(source.url);
    if (source.kind === 'url') {
      const last = url.pathname.split('/').filter(Boolean).pop();
      if (last && last.includes('.')) return decodeURIComponent(last);
      return url.hostname;
    }
    const v = url.searchParams.get('v');
    return v ? `${fallback} (${v})` : fallback;
  } catch {
    return fallback;
  }
}

/** Builds a staged pre-send preview card from a parsed valid multi-link entry. */
export function toDraftWatchPartyLink(
  entry: ParsedWatchPartyMultiLinkValid,
  id: string,
  youtubeFallback: string,
  playlistFallback: string,
  directFallback: string,
): DraftWatchPartyLink {
  if (entry.kind === 'youtube_playlist') {
    const shortId = entry.value.playlistId.length > 14
      ? `${entry.value.playlistId.slice(0, 14)}…`
      : entry.value.playlistId;
    return {
      id,
      rawUrl: entry.raw,
      kind: 'youtube_playlist',
      thumbnailUrl: null,
      label: `${playlistFallback} (${shortId})`,
      subLabel: 'youtube.com/playlist',
    };
  }

  const { source } = entry.value;
  if (source.kind === 'youtube') {
    let subLabel = source.url;
    try {
      const parsed = new URL(source.url);
      const vid = parsed.searchParams.get('v');
      subLabel = vid ? `youtube.com/watch?v=${vid}` : parsed.hostname;
    } catch {
      // keep raw
    }
    return {
      id,
      rawUrl: entry.raw,
      kind: 'youtube',
      thumbnailUrl: youtubeThumbnailUrl(source),
      label: watchPartyItemLabel(source, youtubeFallback),
      subLabel,
    };
  }

  let host = directFallback;
  try {
    host = new URL(source.url).hostname;
  } catch {
    // keep fallback
  }
  return {
    id,
    rawUrl: entry.raw,
    kind: 'url',
    thumbnailUrl: null,
    label: watchPartyItemLabel(source, directFallback),
    subLabel: host,
  };
}
