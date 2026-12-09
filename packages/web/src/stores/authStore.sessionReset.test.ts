import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DirectoryEntry, User } from '@backspace/shared';

// Stubbed for the same reason every store test stubs it: the fan-out below
// reaches the voice store, and jsdom has no AudioWorkletNode.
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));
vi.mock('../hooks/useWebSocket', () => ({
  connectInstance: vi.fn(),
  disconnectInstance: vi.fn(),
  disconnectAllRemote: vi.fn(),
  connectWebSocket: vi.fn(),
  disconnectWebSocket: vi.fn(),
}));

import { useAuthStore, clearPersistedSessionData } from './authStore';
import { useExploreStore } from './exploreStore';
import { useDirectoryStore } from './directoryStore';
import { useInstanceStore } from './instanceStore';
import { useComposerStore } from './composerStore';
import { usePendingMessageStore } from './pendingMessageStore';
import { useTransferStore } from './transferStore';

const user: User = {
  id: 'u1',
  username: 'jannis',
  displayName: 'Jannis',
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

function directoryEntry(id: string): DirectoryEntry {
  return {
    origin: 'https://orbit.example',
    id,
    name: `Space ${id}`,
    description: null,
    icon: null,
    banner: null,
    avatarColor: null,
    visibility: 'public',
    memberCount: 3,
    createdAt: 1,
    instanceName: 'Orbit',
    federatedRegistrationOpen: true,
  };
}

/** What one account leaves in the two Explore stores. */
function populate(): void {
  useExploreStore.setState({
    spaces: [{
      id: 's1', name: 'Design', icon: null, banner: null, avatarColor: null, description: null,
      visibility: 'public', memberCount: 2, createdAt: 1, joined: false, _instanceOrigin: '',
    }],
    myRequests: [{
      id: 'r1', spaceId: 's2', userId: 'u1', message: null, status: 'pending',
      decidedBy: null, createdAt: 1, decidedAt: null, _instanceOrigin: '',
    }],
    searchQuery: 'design',
    resultsQuery: 'design',
  });
  useDirectoryStore.setState({
    entries: [directoryEntry('d1')],
    status: 'ok',
    query: 'design',
    offset: 50,
    hasMore: true,
  });
}

function isEmpty(): boolean {
  const explore = useExploreStore.getState();
  const directory = useDirectoryStore.getState();
  return explore.spaces.length === 0
    && explore.myRequests.length === 0
    && explore.searchQuery === ''
    && explore.resultsQuery === ''
    && directory.entries.length === 0
    && directory.status === 'idle'
    && directory.query === ''
    && directory.offset === 0
    && directory.hasMore === false;
}

beforeEach(() => {
  localStorage.clear();
  useExploreStore.getState().reset();
  useDirectoryStore.getState().reset();
  useInstanceStore.getState().reset();
  useComposerStore.getState().reset();
  usePendingMessageStore.getState().reset();
  useTransferStore.getState().reset();
  useAuthStore.setState({ token: 'tok', user });
});

describe('the session reset fan-out', () => {
  it('clears the Explore stores on sign-out', () => {
    populate();
    expect(isEmpty()).toBe(false);

    useAuthStore.getState().logout();

    // `myRequests` is the one that matters: those rows are the signed-in
    // user's own pending join requests, and a card reads "Request Pending"
    // off them. Left behind, they are one account's rows under another
    // account's session until a fan-out replaces them.
    expect(useExploreStore.getState().myRequests).toEqual([]);
    expect(isEmpty()).toBe(true);
  });

  it('clears them when another account signs in without a reload', () => {
    populate();

    useAuthStore.getState().initSession('other-token', { ...user, id: 'u2', username: 'someone-else' });

    expect(isEmpty()).toBe(true);
    expect(useAuthStore.getState().user?.id).toBe('u2');
  });

  it('clears them when the account is deleted', async () => {
    populate();

    // The delete path ends the session the same way; only the two calls that
    // reach the network are stood in for.
    const { api } = await import('../api/client');
    vi.spyOn(api.users, 'deleteAccount').mockResolvedValue({ success: true });

    await useAuthStore.getState().deleteAccount('hunter2', 'jannis');

    expect(isEmpty()).toBe(true);
  });
});

function seedPersistedSessionData(): void {
  localStorage.setItem('backspace_token', 'home-jwt');
  localStorage.setItem(
    'backspace_instances_u1',
    JSON.stringify({ 'https://remote.example': { token: 'remote-jwt-1', label: 'Remote', username: 'jannis@home' } }),
  );
  localStorage.setItem(
    'backspace_instances',
    JSON.stringify({ 'https://legacy.example': { token: 'legacy-jwt', label: 'Legacy', username: 'jannis' } }),
  );
  localStorage.setItem('backspace_true_home_status:nova.example:u1', 'dnd');
  useComposerStore.getState().setDraft('ch-1', 'secret draft message');
  usePendingMessageStore.getState().append({
    clientId: 'c1',
    channelId: 'ch-1',
    content: 'queued secret message',
    replyToId: null,
    transferIds: [],
    createdAtLocal: 1,
    state: 'failed',
    tusExpiresAt: Date.now() + 60_000,
    retryCount: 0,
  });
  useTransferStore.getState().createTransfer({
    type: 'upload',
    file: { name: 'private.pdf', size: 1024, mimetype: 'application/pdf' },
    tray: true,
    channelId: 'ch-1',
  });
  useInstanceStore.setState({
    instances: [{
      origin: 'https://remote.example',
      label: 'Remote',
      token: 'remote-jwt-1',
      username: 'jannis@home',
      user,
      status: 'connected',
      api: {} as never,
    }],
  });
}

describe('federated JWT and persisted session cleanup', () => {
  it('clears federated JWTs and persisted drafts/pending messages/transfers on logout', () => {
    seedPersistedSessionData();

    useAuthStore.getState().logout();

    expect(localStorage.getItem('backspace_token')).toBeNull();
    expect(localStorage.getItem('backspace_instances_u1')).toBeNull();
    expect(localStorage.getItem('backspace_instances')).toBeNull();
    expect(localStorage.getItem('backspace_true_home_status:nova.example:u1')).toBeNull();
    expect(localStorage.getItem('composerStore@v1')).toBeNull();
    expect(localStorage.getItem('pendingMessageStore@v1')).toBeNull();
    expect(localStorage.getItem('transferStore@v1')).toBeNull();
    expect(useInstanceStore.getState().instances).toEqual([]);
    expect(useComposerStore.getState().states.size).toBe(0);
    expect(usePendingMessageStore.getState().bubbles.size).toBe(0);
    expect(useTransferStore.getState().transfers.size).toBe(0);
  });

  it('clears federated JWTs and persisted session data on account deletion', async () => {
    seedPersistedSessionData();
    const { api } = await import('../api/client');
    vi.spyOn(api.users, 'deleteAccount').mockResolvedValue({ success: true });

    await useAuthStore.getState().deleteAccount('hunter2', 'jannis');

    expect(localStorage.getItem('backspace_token')).toBeNull();
    expect(localStorage.getItem('backspace_instances_u1')).toBeNull();
    expect(localStorage.getItem('backspace_instances')).toBeNull();
    expect(localStorage.getItem('backspace_true_home_status:nova.example:u1')).toBeNull();
    expect(localStorage.getItem('composerStore@v1')).toBeNull();
    expect(localStorage.getItem('pendingMessageStore@v1')).toBeNull();
    expect(localStorage.getItem('transferStore@v1')).toBeNull();
    expect(useInstanceStore.getState().instances).toEqual([]);
  });

  it('clears federated JWTs when loadUser fails with an invalid session', async () => {
    seedPersistedSessionData();
    const { api } = await import('../api/client');
    vi.spyOn(api.users, 'me').mockRejectedValue(new Error('Unauthorized'));

    await useAuthStore.getState().loadUser();

    expect(localStorage.getItem('backspace_token')).toBeNull();
    expect(localStorage.getItem('backspace_instances_u1')).toBeNull();
    expect(localStorage.getItem('backspace_instances')).toBeNull();
    expect(useInstanceStore.getState().instances).toEqual([]);
  });

  it('clears previous account federated tokens and drafts when switching accounts via initSession', () => {
    seedPersistedSessionData();
    vi.spyOn(useInstanceStore.getState(), 'autoConnectAll').mockResolvedValue(undefined);

    useAuthStore.getState().initSession('other-token', { ...user, id: 'u2', username: 'someone-else' });

    expect(localStorage.getItem('backspace_instances_u1')).toBeNull();
    expect(localStorage.getItem('backspace_instances')).toBeNull();
    expect(useComposerStore.getState().states.size).toBe(0);
    expect(usePendingMessageStore.getState().bubbles.size).toBe(0);
    expect(useTransferStore.getState().transfers.size).toBe(0);
  });

  it('clearPersistedSessionData removes all stored JWTs and session caches immediately', () => {
    seedPersistedSessionData();

    clearPersistedSessionData();

    expect(localStorage.getItem('backspace_token')).toBeNull();
    expect(localStorage.getItem('backspace_instances_u1')).toBeNull();
    expect(localStorage.getItem('backspace_instances')).toBeNull();
    expect(localStorage.getItem('backspace_true_home_status:nova.example:u1')).toBeNull();
    expect(localStorage.getItem('composerStore@v1')).toBeNull();
    expect(localStorage.getItem('pendingMessageStore@v1')).toBeNull();
    expect(localStorage.getItem('transferStore@v1')).toBeNull();
  });
});
