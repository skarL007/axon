import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Reaction, User } from '@backspace/shared';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

const playSuperReactionBurst = vi.fn();
vi.mock('./superReactionBurst', () => ({
  playSuperReactionBurst: (...args: unknown[]) => playSuperReactionBurst(...args),
}));

import { ReactionPill } from './ReactionPill';
import { useAuthStore } from '../../stores/authStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { announceSuperReaction, resetSuperReactionBursts } from '../../utils/superReactionBursts';

function user(id: string, displayName: string): User {
  return { id, username: id, displayName, avatar: null, createdAt: 1, homeInstance: null, homeUserId: null } as unknown as User;
}

const ME = user('me', 'Jannis');
const MIRA = user('mira', 'Mira');

function reaction(reactor: User, burst: boolean): Reaction {
  return { id: `r-${reactor.id}`, messageId: 'm1', userId: reactor.id, emoji: '🎉', createdAt: 1, burst, user: reactor };
}

/** Lets the pill's lazy `import('./superReactionBurst')` resolve. */
async function flushImports(): Promise<void> {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

beforeEach(() => {
  useAuthStore.setState({ user: ME });
  useUIStore.setState({ isMobile: false });
  useSpaceStore.setState({ userViews: new Map() });
  playSuperReactionBurst.mockReset();
  resetSuperReactionBursts();
  delete document.documentElement.dataset.motion;
});

afterEach(() => {
  delete document.documentElement.dataset.motion;
  vi.useRealTimers();
});

describe('super reaction pill', () => {
  it('looks distinct from a normal pill and says it is a super reaction', () => {
    render(
      <>
        <ReactionPill emoji="🎉" reactions={[reaction(MIRA, false)]} onToggle={vi.fn()} messageId="m1" />
        <ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />
      </>,
    );
    const [normal, superPill] = screen.getAllByRole('button');
    expect(normal).not.toHaveClass('reaction-pill-super');
    expect(normal).not.toHaveAttribute('data-super-reaction');
    expect(superPill).toHaveClass('reaction-pill-super');
    expect(superPill).toHaveAttribute('data-super-reaction', 'true');
    expect(superPill!.querySelector('svg')).not.toBeNull();
    expect(normal!.querySelector('svg')).toBeNull();
    expect(screen.getByText('Super reaction. Mira reacted')).toBeInTheDocument();
  });

  it('names the super reaction in the tooltip', () => {
    vi.useFakeTimers();
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    fireEvent.mouseEnter(screen.getByRole('button'));
    act(() => { vi.advanceTimersByTime(400); });
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent('Super reaction');
    expect(tooltip).toHaveTextContent('Mira reacted');
  });

  it('plays a burst for a super reaction announced in real time', async () => {
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    act(() => announceSuperReaction('m1', '🎉'));
    await flushImports();
    expect(playSuperReactionBurst).toHaveBeenCalledTimes(1);
    expect(playSuperReactionBurst).toHaveBeenCalledWith(screen.getByRole('button'), 'full');
  });

  it('plays the burst when the announcement created the pill (first super reaction or an upgrade)', async () => {
    announceSuperReaction('m1', '🎉');
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    await flushImports();
    expect(playSuperReactionBurst).toHaveBeenCalledTimes(1);
  });

  it('never plays for super reactions loaded with the message', async () => {
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    await flushImports();
    expect(playSuperReactionBurst).not.toHaveBeenCalled();
  });

  it('ignores announcements for another message or emoji, and for normal pills', async () => {
    render(
      <>
        <ReactionPill emoji="🎉" reactions={[reaction(MIRA, false)]} onToggle={vi.fn()} messageId="m1" />
        <ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />
      </>,
    );
    act(() => {
      announceSuperReaction('m2', '🎉');
      announceSuperReaction('m1', '👍');
    });
    await flushImports();
    expect(playSuperReactionBurst).not.toHaveBeenCalled();
  });

  it('skips the burst under the app\'s reduced motion setting', async () => {
    document.documentElement.dataset.motion = 'reduced';
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    act(() => announceSuperReaction('m1', '🎉'));
    fireEvent.mouseEnter(screen.getByRole('button'));
    await flushImports();
    expect(playSuperReactionBurst).not.toHaveBeenCalled();
    expect(screen.getByRole('button')).toHaveClass('reaction-pill-super');
  });

  it('plays a gentle burst on hover, once per hover and throttled', async () => {
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    const pill = screen.getByRole('button');
    fireEvent.mouseEnter(pill);
    fireEvent.mouseLeave(pill);
    fireEvent.mouseEnter(pill);
    await flushImports();
    expect(playSuperReactionBurst).toHaveBeenCalledTimes(1);
    expect(playSuperReactionBurst).toHaveBeenCalledWith(pill, 'gentle');
  });

  it('does not burst on hover for a normal pill', async () => {
    render(<ReactionPill emoji="🎉" reactions={[reaction(MIRA, false)]} onToggle={vi.fn()} messageId="m1" />);
    fireEvent.mouseEnter(screen.getByRole('button'));
    await flushImports();
    expect(playSuperReactionBurst).not.toHaveBeenCalled();
  });

  it('marks your own super reaction as pressed', () => {
    render(<ReactionPill emoji="🎉" reactions={[reaction(ME, true)]} onToggle={vi.fn()} messageId="m1" burst />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  });
});
