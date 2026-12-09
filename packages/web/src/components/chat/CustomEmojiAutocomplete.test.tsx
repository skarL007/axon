import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DmChannel, Space, SpaceEmoji, User } from '@backspace/shared';
import { useAuthStore } from '../../stores/authStore';
import { useChatStore } from '../../stores/chatStore';
import { useComposerStore } from '../../stores/composerStore';
import { resetEmojiStoreForTests, useEmojiStore } from '../../stores/emojiStore';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { MessageInput } from './MessageInput';
import {
  detectEmojiAutocompleteTrigger,
  filterCustomEmojiCandidates,
} from './CustomEmojiAutocomplete';

vi.mock('../../hooks/useWebSocket', () => ({ wsSend: vi.fn() }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

const me: User = {
  id: 'u-1',
  username: 'alice',
  displayName: 'Alice',
  avatar: null,
  banner: null,
  accentColor: null,
  avatarColor: null,
  bio: null,
  status: 'online',
  customStatus: null,
  isAdmin: false,
  createdAt: 1,
  homeInstance: null,
  homeUserId: null,
  replicatedInstances: [],
};

function makeEmoji(overrides: Partial<SpaceEmoji> & Pick<SpaceEmoji, 'id' | 'name' | 'spaceId'>): SpaceEmoji {
  return {
    filename: `${overrides.id}.${overrides.animated ? 'gif' : 'webp'}`,
    animated: false,
    creatorId: 'u-1',
    createdAt: 1,
    ...overrides,
  };
}

function makeSpace(id: string, name: string, origin = ''): TaggedSpace {
  return {
    id,
    name,
    ownerId: 'u-1',
    icon: null,
    banner: null,
    avatarColor: null,
    visibility: 'private',
    description: null,
    directoryListed: false,
    createdAt: 1,
    ...(origin ? { _instanceOrigin: origin } : {}),
  } as Space as TaggedSpace;
}

function typeInComposer(value: string, selectionStart = value.length): HTMLTextAreaElement {
  const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(textbox, { target: { value, selectionStart } });
  textbox.selectionStart = selectionStart;
  textbox.selectionEnd = selectionStart;
  return textbox;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  useAuthStore.setState({ user: me });
  useUIStore.setState({ isMobile: false });
  useComposerStore.setState({ states: new Map() });
  resetEmojiStoreForTests();
});

afterEach(() => {
  useChatStore.getState().clearAllMessages();
  useComposerStore.setState({ states: new Map() });
  resetEmojiStoreForTests();
  useSpaceStore.setState({
    spaces: [],
    dmChannels: [],
    members: [],
    currentSpaceId: null,
    channelOriginMap: new Map(),
    channelToSpaceMap: new Map(),
    channelPermissions: new Map(),
  });
  useAuthStore.setState({ user: null });
});

describe('detectEmojiAutocompleteTrigger', () => {
  it('requires at least two valid characters after colon', () => {
    expect(detectEmojiAutocompleteTrigger(':', 1)).toBeNull();
    expect(detectEmojiAutocompleteTrigger(':p', 2)).toBeNull();
    expect(detectEmojiAutocompleteTrigger(':pa', 3)).toEqual({ query: 'pa', startIndex: 0 });
    expect(detectEmojiAutocompleteTrigger('oi :cat_2', 9)).toEqual({ query: 'cat_2', startIndex: 3 });
  });

  it('ignores spaces, URLs, times, glued text, escaped colons, existing tokens and code spans', () => {
    expect(detectEmojiAutocompleteTrigger(':par ty', 7)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('https://example', 15)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('12:30', 5)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('foo:bar', 7)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('\\:party', 7)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('<:party', 7)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('<a:party', 8)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('`:party', 7)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('```\n:party', 10)).toBeNull();
    expect(detectEmojiAutocompleteTrigger('`code` :party', 13)).toEqual({ query: 'party', startIndex: 7 });
  });
});

describe('filterCustomEmojiCandidates', () => {
  it('ranks exact > prefix > substring and prioritizes the current space within a tier', () => {
    const all = [
      { id: '1', name: 'super_cat', animated: false, spaceId: 's1', origin: '', url: '/api/uploads/1.webp' },
      { id: '2', name: 'cat_wave', animated: true, spaceId: 's2', origin: '', url: '/api/uploads/2.gif' },
      { id: '3', name: 'cat_wave', animated: false, spaceId: 's1', origin: '', url: '/api/uploads/3.webp' },
      { id: '4', name: 'cat', animated: false, spaceId: 's2', origin: '', url: '/api/uploads/4.webp' },
    ];
    const results = filterCustomEmojiCandidates(all, 'cat', 's1');
    expect(results.map((e) => e.id)).toEqual(['4', '3', '2', '1']);
  });
});

describe('MessageInput custom emoji autocomplete', () => {
  const space1 = makeSpace('space-1', 'Cinema Club');
  const space2 = makeSpace('space-2', 'Friends');

  const partyStatic = makeEmoji({ id: '101', name: 'party', spaceId: 'space-1', animated: false });
  const partyAnimated = makeEmoji({ id: '102', name: 'party_dance', spaceId: 'space-2', animated: true });
  const afterParty = makeEmoji({ id: '103', name: 'after_party', spaceId: 'space-1', animated: false });

  function seedSpaceChannel() {
    useSpaceStore.setState({
      spaces: [space1, space2],
      currentSpaceId: 'space-1',
      channelToSpaceMap: new Map([['chan-1', 'space-1']]),
      channelPermissions: new Map([['chan-1', '1024']]),
    });
    useEmojiStore.setState({
      byOrigin: {
        '': {
          status: 'loaded',
          spaceIds: ['space-1', 'space-2'],
          emojis: [partyStatic, partyAnimated, afterParty],
        },
      },
    });
  }

  it('opens listbox on :pa, exposes aria-activedescendant, navigates with arrows and inserts static/animated tokens', () => {
    seedSpaceChannel();
    render(<MessageInput channelId="chan-1" channelName="general" />);

    typeInComposer(':p');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    const textbox = typeInComposer('oi :pa');
    const listbox = screen.getByRole('listbox');
    const options = within(listbox).getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(textbox).toHaveAttribute('aria-activedescendant', options[0]!.id);
    expect(textbox).toHaveAttribute('aria-controls', listbox.id);

    // Move down to animated cross-space emoji and confirm with Tab
    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(textbox).toHaveAttribute('aria-activedescendant', options[1]!.id);

    fireEvent.keyDown(textbox, { key: 'Tab' });
    expect(useComposerStore.getState().get('chan-1').draftText).toBe('oi <a:party_dance:102> ');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('inserts static <:name:id> token on Enter and dismisses cleanly on Escape', () => {
    seedSpaceChannel();
    render(<MessageInput channelId="chan-1" channelName="general" />);

    const textbox = typeInComposer(':party');
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.keyDown(textbox, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    const textbox2 = typeInComposer('yay :par');
    fireEvent.keyDown(textbox2, { key: 'Enter' });
    expect(useComposerStore.getState().get('chan-1').draftText).toBe('yay <:party:101> ');
  });

  it('supports click selection and works across spaces in DM channels', () => {
    const dm = {
      id: 'dm-1',
      ownerId: null,
      createdAt: 1,
      members: [me],
      lastMessage: null,
    } as unknown as DmChannel;
    useSpaceStore.setState({
      spaces: [space1, space2],
      dmChannels: [dm],
      currentSpaceId: null,
    });
    useEmojiStore.setState({
      byOrigin: {
        '': {
          status: 'loaded',
          spaceIds: ['space-1', 'space-2'],
          emojis: [partyStatic, partyAnimated],
        },
      },
    });

    render(<MessageInput channelId="dm-1" channelName="@Alex" />);
    typeInComposer(':par');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    fireEvent.click(options[1]!);

    expect(useComposerStore.getState().get('dm-1').draftText).toBe('<a:party_dance:102> ');
  });

  it('renders mobile sheet variant and supports tap selection on mobile viewports', () => {
    useUIStore.setState({ isMobile: true });
    seedSpaceChannel();
    render(<MessageInput channelId="chan-1" channelName="general" />);

    typeInComposer(':par');
    const listbox = screen.getByRole('listbox');
    const options = within(listbox).getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    fireEvent.click(options[0]!);

    expect(useComposerStore.getState().get('chan-1').draftText).toBe('<:party:101> ');
  });
});
