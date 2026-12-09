import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemberWithUser, User } from '@backspace/shared';
// The store graph reaches the audio engine, which needs Web Audio at import.
vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

import { useSpaceStore, type TaggedSpace } from '../stores/spaceStore';
import type { BackspaceApiClient } from '../api/client';
import { setApiForOriginResolver } from './crossStoreResolvers';
import { effectiveSpaceUser, memberProfileForOrigin } from './spaceProfile';
import { channelShownUser, filterMentionCandidates, getChannelMentionCandidates, resolveChannelUser } from './channelUser';

const ORBIT = 'https://orbit.example';

function makeUser(id: string, username: string, displayName: string | null): User {
  return {
    id,
    username,
    displayName,
    avatar: 'global.png',
    banner: null,
    accentColor: null,
    avatarColor: null,
    bio: 'global bio',
    status: 'online',
    customStatus: null,
    isAdmin: false,
    createdAt: 1,
    homeInstance: null,
    homeUserId: null,
    replicatedInstances: [],
  };
}

function member(spaceId: string, user: User, profile: Partial<Pick<MemberWithUser, 'nickname' | 'avatar' | 'bio'>> = {}): MemberWithUser {
  return { spaceId, userId: user.id, nickname: null, avatar: null, bio: null, joinedAt: 1, user, roles: [], ...profile };
}

const kai = makeUser('kai', 'kai', 'Kai');

afterEach(() => {
  useSpaceStore.setState({
    dmChannels: [],
    dmAlternatives: new Map(),
    members: [],
    spaces: [],
    currentSpaceId: null,
    channelOriginMap: new Map(),
    channelToSpaceMap: new Map(),
    userViews: new Map(),
  });
});

describe('effectiveSpaceUser', () => {
  it('overrides name, avatar and bio inside the space', () => {
    const shown = effectiveSpaceUser(kai, member('s1', kai, { nickname: 'Captain', avatar: 'space.png', bio: 'space bio' }), '');
    expect(shown.displayName).toBe('Captain');
    expect(shown.avatar).toBe('space.png');
    expect(shown.bio).toBe('space bio');
    // Everything else stays the global profile.
    expect(shown.username).toBe('kai');
    expect(shown.avatarColor).toBeNull();
  });

  it('falls back field by field to the global profile', () => {
    const shown = effectiveSpaceUser(kai, member('s1', kai, { nickname: 'Captain' }), '');
    expect(shown.displayName).toBe('Captain');
    expect(shown.avatar).toBe('global.png');
    expect(shown.bio).toBe('global bio');
  });

  it('returns the very same user when there is no override (DMs pass no member)', () => {
    expect(effectiveSpaceUser(kai, null, '')).toBe(kai);
    expect(effectiveSpaceUser(kai, undefined, ORBIT)).toBe(kai);
    expect(effectiveSpaceUser(kai, member('s1', kai), '')).toBe(kai);
  });

  it('reads a row from an older instance (no profile fields) as no override', () => {
    const legacy = { spaceId: 's1', userId: kai.id, nickname: null, joinedAt: 1, user: kai, roles: [] } as MemberWithUser;
    expect(effectiveSpaceUser(kai, legacy, ORBIT)).toBe(kai);
  });

  it("resolves a remote space's avatar against the space origin, not the home instance", () => {
    // Stand in for the instance store's per-origin clients (this file only).
    setApiForOriginResolver((origin) => ({
      uploads: { url: (filename: string) => `${origin}/api/uploads/${filename}` },
    }) as unknown as BackspaceApiClient);
    const profile = memberProfileForOrigin(member('s1', kai, { avatar: 'space.png' }), ORBIT);
    expect(profile?.avatar).toBe(`${ORBIT}/api/uploads/space.png`);
    expect(memberProfileForOrigin(member('s1', kai, { avatar: 'space.png' }), '')?.avatar).toBe('space.png');
  });
});

describe('channel users and per-space profiles', () => {
  const kaiRow = member('space-1', kai, { nickname: 'Captain' });

  it('shows the nickname in a space channel and the global name in a DM', () => {
    useSpaceStore.setState({
      channelToSpaceMap: new Map([['chan-1', 'space-1']]),
      spaces: [{ id: 'space-1', ownerId: 'nobody', _instanceOrigin: '' } as unknown as TaggedSpace],
      members: [kaiRow],
      dmChannels: [{ id: 'dm-1', ownerId: null, createdAt: 1, members: [kai], lastMessage: null } as never],
    });
    const inSpace = resolveChannelUser('chan-1', kai.id);
    expect(inSpace && channelShownUser(inSpace).displayName).toBe('Captain');
    const inDm = resolveChannelUser('dm-1', kai.id);
    expect(inDm && channelShownUser(inDm).displayName).toBe('Kai');
  });

  it('finds a member in the mention picker by their per-space nickname', () => {
    useSpaceStore.setState({
      channelToSpaceMap: new Map([['chan-1', 'space-1']]),
      spaces: [{ id: 'space-1', ownerId: 'nobody', _instanceOrigin: '' } as unknown as TaggedSpace],
      members: [kaiRow, member('space-1', makeUser('zed', 'zed', 'Zed'))],
    });
    const candidates = getChannelMentionCandidates('chan-1');
    expect(filterMentionCandidates(candidates, 'capt').map((c) => c.userId)).toEqual(['kai']);
    // The global name still finds them.
    expect(filterMentionCandidates(candidates, 'kai').map((c) => c.userId)).toEqual(['kai']);
  });
});

describe('spaceStore.updateMember', () => {
  it("replaces only the member's profile fields and ignores members not in the roster", () => {
    const zed = makeUser('zed', 'zed', 'Zed');
    const zedRow = member('space-1', zed);
    useSpaceStore.setState({ members: [member('space-1', kai), zedRow] });
    useSpaceStore.getState().updateMember('space-1', member('space-1', kai, { nickname: 'Captain', avatar: 'a.png', bio: 'b' }));
    const [k, z] = useSpaceStore.getState().members;
    expect(k).toMatchObject({ nickname: 'Captain', avatar: 'a.png', bio: 'b' });
    expect(z).toBe(zedRow);

    useSpaceStore.getState().updateMember('space-1', member('space-1', makeUser('ghost', 'ghost', null), { nickname: 'Boo' }));
    expect(useSpaceStore.getState().members.map((m) => m.userId)).toEqual(['kai', 'zed']);
  });
});
