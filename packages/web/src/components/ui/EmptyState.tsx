import React, { type JSX, type ReactNode } from 'react';

/**
 * An empty list or an empty room, said with a little warmth: a lamp-lit
 * icon, a short Fraunces title, one line of explanation and an optional
 * action. Use it wherever a surface has nothing to show yet (the agenda, a
 * call nobody has joined, the soundboard). `compact` fits it into popovers
 * and narrow panels.
 */
export function EmptyState(props: {
  icon: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}): JSX.Element {
  const { icon, title, body, action, compact = false, className = '' } = props;
  return (
    <div className={`flex flex-col items-center text-center ${compact ? 'gap-2 py-4' : 'gap-3 py-10'} ${className}`}>
      <div
        className={`flex items-center justify-center rounded-full bg-marquee/10 text-focus ring-1 ring-marquee/20 shadow-[0_0_28px_rgb(var(--marquee)/0.14)] ${
          compact ? 'w-10 h-10 mb-0.5' : 'w-14 h-14 mb-1'
        }`}
        aria-hidden="true"
      >
        {icon}
      </div>
      <h3 className={`font-display font-semibold text-txt-primary text-balance ${compact ? 'text-base' : 'text-heading'}`}>{title}</h3>
      {body && <p className={`text-txt-secondary max-w-sm text-balance ${compact ? 'text-xs' : 'text-sm'}`}>{body}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
