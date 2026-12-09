import React from 'react';
import { useTranslation } from 'react-i18next';
import { useUIStore } from '../../stores/uiStore';
import { channelShownUser, useChannelUser } from '../../utils/channelUser';
import { userDisplayName } from '../../utils/identity';

/** Resolved mention without a role colour (a DM, or a member with no role). */
const ACCENT_COLOR = 'rgb(var(--text-link))';
/** A mention this client cannot place in the channel. */
const UNRESOLVED_COLOR = 'rgb(var(--text-tertiary))';

interface MentionBadgeProps {
  userId: string;
  /**
   * The channel the mention was written in. A `<@id>` token carries an id on
   * that channel's origin and names one of that channel's people, so it is
   * resolved there (`utils/channelUser`). Null outside a channel: the badge
   * cannot resolve and shows the unknown-user label.
   */
  channelId: string | null;
  /**
   * False inside another control (a reply preview is a jump button): the badge
   * keeps its look but is plain text, so it neither opens a profile nor nests
   * interactive content in that control.
   */
  interactive?: boolean;
}

export const MentionBadge = React.memo(function MentionBadge({ userId, channelId, interactive = true }: MentionBadgeProps) {
  const { t } = useTranslation('chat');
  const openUserProfile = useUIStore((s) => s.openUserProfile);
  const resolved = useChannelUser(channelId, userId);

  // A mention in a space channel names the member by their per-space nickname.
  const displayName = resolved ? userDisplayName(channelShownUser(resolved)) : t('message.mention.unknownUser');
  // Role colour and the owner's amber exist only in space channels (nameColor is null in a DM).
  const color = resolved ? resolved.nameColor ?? ACCENT_COLOR : UNRESOLVED_COLOR;

  const handleClick = (e: React.MouseEvent) => {
    if (!resolved) return;
    e.stopPropagation();
    const memberContext = resolved.member
      ? { spaceId: resolved.member.spaceId, userId: resolved.member.userId }
      : undefined;
    openUserProfile(resolved.user, e.currentTarget.getBoundingClientRect(), undefined, memberContext);
  };

  // Role-coloured text on a 10% tint of the same colour. color-mix takes any
  // CSS colour, so a role's hex and a token's rgb(var(...)) tint alike.
  const bgColor = `color-mix(in srgb, ${color} 10%, transparent)`;
  const baseClass = 'inline-flex items-center rounded-[3px] px-[2px] font-medium';

  if (!interactive) {
    return (
      <span className={baseClass} style={{ color, backgroundColor: bgColor }}>
        @{displayName}
      </span>
    );
  }

  return (
    <span
      onClick={handleClick}
      className={`${baseClass} cursor-pointer transition-colors hover:brightness-125`}
      style={{ color, backgroundColor: bgColor }}
    >
      @{displayName}
    </span>
  );
});
