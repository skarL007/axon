import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ChannelSidebar } from './ChannelSidebar';
import { SpaceSidebar } from './SpaceSidebar';
import { MobileSpacesScreen } from './MobileSpacesScreen';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useChatStore } from '../../stores/chatStore';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { ALL_PERMISSIONS, permissionsToString } from '../../utils/permissions';
import { api } from '../../api/client';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ playSound: vi.fn(), resumeContext: vi.fn() }) },
}));

vi.mock('../../hooks/useWebSocket', () => ({
  wsSend: vi.fn(),
  getHomeWsConnected: () => true,
}));

vi.mock('../../utils/voice', () => ({
  joinVoiceChannel: vi.fn(),
  broadcastVoiceStatus: vi.fn(),
  broadcastDeafenViaLiveKit: vi.fn(),
}));

const ALL_PERMS = permissionsToString(ALL_PERMISSIONS);

const SPACE: TaggedSpace = {
  id: 'space-global',
  name: 'Global',
  icon: null,
  banner: null,
  avatarColor: null,
  ownerId: 'user-owner',
  inviteCode: 'abc123',
  visibility: 'private',
  directoryListed: false,
  description: null,
  createdAt: 1,
  _instanceOrigin: '',
};

const TEXT_CAT = { id: 'cat-text', spaceId: SPACE.id, name: 'canais-de-texto', position: 0, createdAt: 1 };
const VOICE_CAT = { id: 'cat-voice', spaceId: SPACE.id, name: 'canais-de-voz', position: 1, createdAt: 1 };

const TEXT_CH = {
  id: 'ch-geral',
  spaceId: SPACE.id,
  name: 'geral',
  type: 'text' as const,
  topic: null,
  position: 0,
  categoryId: TEXT_CAT.id,
  createdAt: 1,
  myPermissions: ALL_PERMS,
};

const VOICE_CH = {
  id: 'ch-sala',
  spaceId: SPACE.id,
  name: 'sala',
  type: 'voice' as const,
  topic: null,
  position: 0,
  categoryId: VOICE_CAT.id,
  createdAt: 1,
  myPermissions: ALL_PERMS,
};

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({
    user: {
      id: 'user-owner',
      username: 'skar',
      displayName: 'Skar',
      avatar: null,
      status: 'online',
      isAdmin: true,
      createdAt: 1,
    } as never,
    token: 'test-token',
    isLoading: false,
  });
  useSpaceStore.setState({
    spaces: [SPACE],
    currentSpaceId: SPACE.id,
    lastSelectedSpaceId: SPACE.id,
    channels: [TEXT_CH, VOICE_CH],
    categories: [TEXT_CAT, VOICE_CAT],
    members: [
      {
        spaceId: SPACE.id,
        userId: 'user-alex',
        joinedAt: 1,
        nickname: null,
        avatar: null,
        bio: null,
        roles: [],
        user: { id: 'user-alex', username: 'alex', displayName: 'Alex', avatar: null, status: 'online', createdAt: 1 } as never,
      },
    ],
    roles: [],
    folders: [],
    spaceLayout: null,
    channelToSpaceMap: new Map([[TEXT_CH.id, SPACE.id], [VOICE_CH.id, SPACE.id]]),
    channelOriginMap: new Map([[TEXT_CH.id, ''], [VOICE_CH.id, '']]),
    voiceChannelIds: new Set([VOICE_CH.id]),
    spacePermissions: new Map([[SPACE.id, ALL_PERMS]]),
    channelPermissions: new Map([[TEXT_CH.id, ALL_PERMS], [VOICE_CH.id, ALL_PERMS]]),
    loadingSpaceId: null,
    loadedSpaceIds: new Set([SPACE.id]),
  });
  useVoiceStore.setState({
    currentVoiceChannelId: null,
    activeDmCall: null,
    voiceUsers: new Map(),
    voiceChannelElapsedSeconds: new Map(),
    voiceUserStates: new Map(),
    participants: [],
    isLiveKitConnected: false,
  });
  useChatStore.setState({
    currentChannelId: TEXT_CH.id,
    unreadChannels: new Set(),
  });
  useUIStore.setState({
    showDms: false,
    floatingPanelHeight: 60,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ChannelSidebar voice & category visibility', () => {
  it('keeps an occupied voice channel visible with a live badge even when its category is collapsed', () => {
    localStorage.setItem(
      `backspace:collapsed-categories:${SPACE.id}`,
      JSON.stringify([VOICE_CAT.id]),
    );

    render(
      <MemoryRouter>
        <ChannelSidebar />
      </MemoryRouter>,
    );

    // When empty and collapsed, the voice channel stays tucked away.
    expect(screen.queryByText('sala')).not.toBeInTheDocument();
    expect(screen.queryByTestId('category-voice-badge')).not.toBeInTheDocument();

    // The moment someone enters the voice channel, it becomes visible under the
    // collapsed category and the category header displays the live occupant count.
    act(() => {
      useVoiceStore.getState().addVoiceUser(VOICE_CH.id, 'user-alex');
    });

    expect(screen.getByText('sala')).toBeInTheDocument();
    expect(screen.getByText('Alex')).toBeInTheDocument();
    expect(screen.getByTestId('category-voice-badge')).toHaveTextContent('1');
  });

  it('surfaces a channel whose categoryId is missing from categories instead of silently dropping it', () => {
    const orphanVoice = { ...VOICE_CH, id: 'ch-orphan', name: 'sala-orfa', categoryId: 'cat-deleted' };
    useSpaceStore.setState({
      channels: [TEXT_CH, orphanVoice],
      channelPermissions: new Map([[TEXT_CH.id, ALL_PERMS], [orphanVoice.id, ALL_PERMS]]),
    });

    render(
      <MemoryRouter>
        <ChannelSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByText('sala-orfa')).toBeInTheDocument();
  });

  it('reveals a channel immediately when upsertChannel updates permissions (e.g. channel_updated)', () => {
    useSpaceStore.setState({
      channels: [TEXT_CH],
      channelPermissions: new Map([[TEXT_CH.id, ALL_PERMS]]),
    });

    render(
      <MemoryRouter>
        <ChannelSidebar />
      </MemoryRouter>,
    );
    expect(screen.queryByText('sala')).not.toBeInTheDocument();

    act(() => {
      useSpaceStore.getState().upsertChannel(VOICE_CH, SPACE.id, '');
    });

    expect(screen.getByText('sala')).toBeInTheDocument();
  });
});

describe('SpaceSidebar active voice indicator', () => {
  it('shows a live voice badge on the space icon when someone is in voice while browsing DMs', () => {
    useSpaceStore.setState({ currentSpaceId: null });
    useUIStore.setState({ showDms: true });

    render(
      <MemoryRouter initialEntries={['/channels/@me']}>
        <SpaceSidebar />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('space-active-voice-badge')).not.toBeInTheDocument();

    act(() => {
      useVoiceStore.getState().addVoiceUser(VOICE_CH.id, 'user-alex');
    });

    expect(screen.getByTestId('space-active-voice-badge')).toBeInTheDocument();

    act(() => {
      useVoiceStore.getState().removeVoiceUser(VOICE_CH.id, 'user-alex');
    });

    expect(screen.queryByTestId('space-active-voice-badge')).not.toBeInTheDocument();
  });
});

describe('MobileSpacesScreen & loadSpaceDetail hydration', () => {
  it('populates channelToSpaceMap in loadSpaceDetail and keeps occupied voice visible when collapsed on mobile', async () => {
    // Simulate freshly joining a space mid-session: channelToSpaceMap starts empty!
    useSpaceStore.setState({
      channels: [],
      categories: [],
      channelToSpaceMap: new Map(),
      channelOriginMap: new Map(),
      voiceChannelIds: new Set(),
      channelPermissions: new Map(),
      loadedSpaceIds: new Set(),
    });

    vi.spyOn(api.spaces, 'get').mockResolvedValue({
      ...SPACE,
      channels: [TEXT_CH, VOICE_CH],
      categories: [TEXT_CAT, VOICE_CAT],
      members: [],
      roles: [],
      myPermissions: ALL_PERMS,
    } as never);

    await act(async () => {
      await useSpaceStore.getState().loadSpaceDetail(SPACE.id);
    });

    // Lookup maps MUST be populated immediately without waiting for WS ready.
    expect(useSpaceStore.getState().channelToSpaceMap.get(VOICE_CH.id)).toBe(SPACE.id);
    expect(useSpaceStore.getState().voiceChannelIds.has(VOICE_CH.id)).toBe(true);

    render(
      <MemoryRouter>
        <MobileSpacesScreen />
      </MemoryRouter>,
    );

    expect(screen.getByText('geral')).toBeInTheDocument();
    expect(screen.getByText('sala')).toBeInTheDocument();

    // Collapse the voice category on mobile while someone is in the call.
    act(() => {
      useVoiceStore.getState().addVoiceUser(VOICE_CH.id, 'user-alex');
    });
    fireEvent.click(screen.getByText('canais-de-voz'));

    expect(screen.getByText('sala')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-category-voice-badge')).toHaveTextContent('1');
    expect(screen.getByTestId('mobile-space-active-voice-badge')).toBeInTheDocument();
  });
});
