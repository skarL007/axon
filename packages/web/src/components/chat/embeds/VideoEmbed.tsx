import React, { useState } from 'react';
import type { Embed } from '@backspace/shared';
import { sanitizeEmbedIframeUrl, sanitizeHttpUrl } from '../../../utils/safeUrl';

interface VideoEmbedProps {
  embed: Embed;
}

export function VideoEmbed({ embed }: VideoEmbedProps) {
  const [isPlaying, setIsPlaying] = useState(false);

  // Direct video URL — no provider, no embedUrl
  if (!embed.provider && !embed.embedUrl) {
    const safeVideoUrl = sanitizeHttpUrl(embed.url, { allowRelative: true });
    if (!safeVideoUrl) return null;
    return (
      <div
        className="mt-2 max-w-[400px] rounded-lg overflow-hidden bg-surface-input"
        style={{ aspectRatio: '16/9' }}
      >
        <video
          src={safeVideoUrl}
          controls
          preload="none"
          className="w-full h-full rounded-lg"
        />
      </div>
    );
  }

  const safeEmbedUrl = sanitizeEmbedIframeUrl(embed.embedUrl);
  const safeLinkUrl = sanitizeHttpUrl(embed.url);
  const safeImageUrl = sanitizeHttpUrl(embed.image, { allowRelative: true });
  if (!safeEmbedUrl) return null;

  const iframeSrc = (() => {
    const u = new URL(safeEmbedUrl);
    u.searchParams.set('autoplay', '1');
    if (typeof window !== 'undefined' && window.location?.origin) {
      u.searchParams.set('origin', window.location.origin);
    }
    return u.href;
  })();

  // Provider iframe (YouTube / Vimeo)
  const providerLabel = embed.provider
    ? embed.provider.charAt(0).toUpperCase() + embed.provider.slice(1)
    : null;

  return (
    <div className="mt-2 max-w-[400px] rounded-lg overflow-hidden bg-surface-channel border border-white/[0.06]">
      {/* 16:9 video area */}
      <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
        {isPlaying ? (
          <iframe
            className="absolute inset-0 w-full h-full"
            src={iframeSrc}
            title={embed.title ?? 'Video'}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
            referrerPolicy="no-referrer"
            allowFullScreen
          />
        ) : (
          <button
            type="button"
            data-embed-thumbnail
            onClick={() => setIsPlaying(true)}
            className="absolute inset-0 w-full h-full flex items-center justify-center group focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-inset"
            aria-label={`Play ${embed.title ?? 'video'}`}
          >
            {safeImageUrl ? (
              <img
                src={safeImageUrl}
                alt=""
                className="absolute inset-0 w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="absolute inset-0 bg-black/60" />
            )}
            {/* Play button — glass-bubble style */}
            <span className="glass-bubble relative z-10 flex items-center justify-center w-14 h-14 rounded-full group-hover:scale-110 transition-transform duration-150">
              <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                className="w-6 h-6 text-white ml-1"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
          </button>
        )}
      </div>

      {/* Title / provider footer */}
      {(embed.title || providerLabel) && (
        <div className="px-3 py-2">
          {providerLabel && (
            <div className="text-[12px] text-txt-tertiary font-medium mb-0.5">
              {providerLabel}
            </div>
          )}
          {embed.title && (
            safeLinkUrl ? (
              <a
                href={safeLinkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[14px] text-sky-400 font-semibold hover:underline line-clamp-2"
              >
                {embed.title}
              </a>
            ) : (
              <span className="text-[14px] text-txt-primary font-semibold line-clamp-2">
                {embed.title}
              </span>
            )
          )}
        </div>
      )}
    </div>
  );
}
