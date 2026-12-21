import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { SpaceEmoji } from '@backspace/shared';

// MentionBadge and the reaction pill read app stores; only the parts these
// renders touch are stubbed.
vi.mock('../../stores/spaceStore', () => ({
  useSpaceStore: Object.assign(
    (selector: (s: unknown) => unknown) => selector({
      members: [], spaces: [], currentSpaceId: null, userViews: new Map(), dmChannels: [],
      dmAlternatives: new Map(), channelToSpaceMap: new Map(), channelOriginMap: new Map(),
    }),
    { getState: () => ({ members: [] }) },
  ),
  getApiForOrigin: vi.fn(),
  getMyUserIdForOrigin: vi.fn(),
  resolveUserOrigin: vi.fn(),
}));
vi.mock('../../stores/authStore', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) => selector({ user: null }),
}));
vi.mock('../../stores/uiStore', () => ({
  useUIStore: (selector: (s: unknown) => unknown) => selector({ openUserProfile: vi.fn(), isMobile: false }),
}));
vi.mock('../../api/client', () => ({ api: {}, createApiClient: vi.fn() }));
vi.mock('../../utils/crossStoreResolvers', () => ({
  getApiForOrigin: (origin: string) => ({ uploads: { url: (filename: string) => `${origin}/api/uploads/${filename}` } }),
}));

import { MarkdownRenderer } from './MarkdownRenderer';
import { InlineMessageText } from './InlineMessageText';
import { ReactionPill } from './ReactionPill';
import { useEmojiStore, resetEmojiStoreForTests } from '../../stores/emojiStore';

const BLOB: SpaceEmoji = {
  id: '123456789012345678', spaceId: 'sp', name: 'party_blob', animated: false,
  filename: 'emoji-123456789012345678.webp', createdBy: null, createdAt: 1, updatedAt: 1,
};

beforeEach(() => {
  resetEmojiStoreForTests();
  useEmojiStore.setState({ byOrigin: { '': { status: 'loaded', emojis: [BLOB], spaceIds: ['sp'] } } });
});

describe('custom emoji in rendered messages', () => {
  it('draws a known token as an inline image', () => {
    const { container } = render(<MarkdownRenderer content="hi <:party_blob:123456789012345678>!" />);
    const img = screen.getByRole('img', { name: ':party_blob:' });
    expect(img).toHaveAttribute('src', '/api/uploads/emoji-123456789012345678.webp');
    expect(img).toHaveAttribute('title', ':party_blob:');
    expect(img).toHaveAttribute('draggable', 'false');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveClass('custom-emoji');
    expect(container.textContent).toBe('hi !');
  });

  it('shows an unknown token as its :name: text', () => {
    const { container } = render(<MarkdownRenderer content="<a:missing:999>" />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.textContent).toBe(':missing:');
  });

  it('keeps tokens in code literal', () => {
    const { container } = render(<MarkdownRenderer content={'`<:party_blob:123456789012345678>`'} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.querySelector('code')?.textContent).toBe('<:party_blob:123456789012345678>');
  });

  it('follows a rename and an emoji appearing later', () => {
    render(<MarkdownRenderer content="<:old:77>" />);
    expect(screen.queryByRole('img')).toBeNull();
    act(() => {
      useEmojiStore.getState().upsertEmoji('', { ...BLOB, id: '77', name: 'renamed', filename: 'emoji-77.webp' });
    });
    expect(screen.getByRole('img', { name: ':renamed:' })).toBeInTheDocument();
  });

  it('draws tokens in reply previews too', () => {
    render(<InlineMessageText content="re: <:party_blob:123456789012345678>" channelId={null} />);
    expect(screen.getByRole('img', { name: ':party_blob:' })).toBeInTheDocument();
  });

  it('draws a token reaction as its image', () => {
    render(<ReactionPill emoji="<:party_blob:123456789012345678>" reactions={[]} onToggle={() => {}} />);
    expect(screen.getByRole('img', { name: ':party_blob:' })).toBeInTheDocument();
  });

  it('renders malformed customemoji:// links as plain text instead of an anchor', () => {
    const { container } = render(<MarkdownRenderer content="[spoof](customemoji://not-a-valid-emoji)" />);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe('spoof');
  });
});
