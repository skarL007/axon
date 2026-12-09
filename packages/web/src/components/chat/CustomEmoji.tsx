import React, { useState } from 'react';
import { useResolvedCustomEmoji } from '../../stores/emojiStore';

interface CustomEmojiProps {
  /** The emoji's id, from its token. */
  id: string;
  /** The name the token was written with; shown as `:name:` when the emoji is unknown here. */
  name: string;
  /** Extra classes for the image (size overrides). */
  className?: string;
}

/**
 * A custom emoji from a `<:name:id>` token, drawn inline at the size of the
 * text around it. An emoji this user does not have (a space they are not in,
 * a deleted emoji, an instance they are not connected to) and an image that
 * fails to load are shown as the `:name:` text the token was written with.
 * The image follows the emoji's current name, so a rename shows everywhere.
 */
export const CustomEmoji = React.memo(function CustomEmoji({ id, name, className }: CustomEmojiProps) {
  const emoji = useResolvedCustomEmoji(id);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!emoji || failedUrl === emoji.url) {
    return <span className="custom-emoji-fallback">{`:${name}:`}</span>;
  }

  const label = `:${emoji.name}:`;
  return (
    <img
      src={emoji.url}
      alt={label}
      title={label}
      draggable={false}
      loading="lazy"
      decoding="async"
      className={className ? `custom-emoji ${className}` : 'custom-emoji'}
      data-emoji-id={emoji.id}
      onError={() => setFailedUrl(emoji.url)}
    />
  );
});
