import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Channel, SpaceEvent } from '@backspace/shared';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

const mockList = vi.fn();
const mockSetRsvp = vi.fn();
const mockClearRsvp = vi.fn();
const calledOrigins: string[] = [];
vi.mock('../../utils/crossStoreResolvers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/crossStoreResolvers')>()),
  getApiForOrigin: (origin: string) => {
    calledOrigins.push(origin);
    return {
      events: {
        list: (...args: unknown[]) => mockList(...args),
        setRsvp: (...args: unknown[]) => mockSetRsvp(...args),
        clearRsvp: (...args: unknown[]) => mockClearRsvp(...args),
      },
    };
  },
}));

import { SpaceEventsModal } from './SpaceEventsModal';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { useEventStore } from '../../stores/eventStore';
import { PermissionBits, permissionsToString } from '../../utils/permissions';

const REMOTE = 'https://cinema.example';

const space: TaggedSpace = {
  id: 'space-1', name: 'Cinema', icon: null, banner: null, avatarColor: 'lavender', ownerId: 'other',
  inviteCode: null, visibility: 'public', directoryListed: false, description: '', createdAt: 1,
  _instanceOrigin: REMOTE,
};

const voice: Channel = {
  id: 'voice-1', spaceId: 'space-1', name: 'sala-de-cinema', type: 'voice', topic: null,
  position: 0, categoryId: null, createdAt: 1,
};

const bits = (...b: bigint[]) => permissionsToString(b.reduce((acc, x) => acc | x, 0n));

function session(extra: Partial<SpaceEvent> = {}): SpaceEvent {
  return {
    id: 'ev-1', spaceId: 'space-1', channelId: 'voice-1', title: 'Noite de filme', description: 'Pipoca liberada',
    startsAt: Date.now() + 3 * 60 * 60 * 1000, endsAt: null, createdBy: 'stub-host',
    creator: { id: 'stub-host', username: 'ana@home.example', displayName: 'Ana', avatar: null, avatarColor: null, homeUserId: 'h1', homeInstance: 'https://home.example' },
    createdAt: 1, updatedAt: 1, cancelledAt: null,
    rsvpCounts: { going: 2, maybe: 1, declined: 0 }, myRsvp: null, canManage: false,
    ...extra,
  };
}

function seed(channelPerms: string): void {
  useSpaceStore.setState({
    spaces: [space],
    currentSpaceId: 'space-1',
    channels: [voice],
    channelPermissions: new Map([['voice-1', channelPerms]]),
  });
  useEventStore.getState().reset();
  useUIStore.setState({ activeModal: 'spaceEvents', modalData: { spaceId: 'space-1' } });
}

function renderModal() {
  return render(<MemoryRouter><SpaceEventsModal /></MemoryRouter>);
}

beforeEach(() => {
  mockList.mockReset();
  mockSetRsvp.mockReset();
  mockClearRsvp.mockReset();
  calledOrigins.length = 0;
});

describe('SpaceEventsModal (Agenda)', () => {
  it('lists sessions from the space instance with counts, place and host', async () => {
    seed(bits(PermissionBits.VIEW_CHANNEL, PermissionBits.CONNECT));
    mockList.mockResolvedValue([session()]);
    renderModal();

    const card = await screen.findByRole('article', { name: 'Noite de filme' });
    expect(calledOrigins).toContain(REMOTE);
    expect(within(card).getByText('Pipoca liberada')).toBeInTheDocument();
    expect(within(card).getByText('2 going')).toBeInTheDocument();
    expect(within(card).getByText('1 maybe')).toBeInTheDocument();
    expect(within(card).getByText(/In sala-de-cinema/)).toBeInTheDocument();
    expect(within(card).getByText(/Hosted by Ana/)).toBeInTheDocument();
    // No MANAGE_EVENTS on any voice channel: no create button, no manage actions.
    expect(screen.queryByRole('button', { name: /Schedule a session/ })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('offers scheduling only with MANAGE_EVENTS on a voice channel', async () => {
    seed(bits(PermissionBits.VIEW_CHANNEL, PermissionBits.MANAGE_EVENTS));
    mockList.mockResolvedValue([]);
    renderModal();
    expect(await screen.findByText('No screenings scheduled')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Schedule a session/ }));
    expect(useUIStore.getState().activeModal).toBe('spaceEventEditor');
    expect(useUIStore.getState().modalData).toEqual({ spaceId: 'space-1' });
  });

  it('answers, and a second click on the same answer withdraws it', async () => {
    seed(bits(PermissionBits.VIEW_CHANNEL));
    mockList.mockResolvedValue([session()]);
    mockSetRsvp.mockResolvedValue({ eventId: 'ev-1', myRsvp: 'going', rsvpCounts: { going: 3, maybe: 1, declined: 0 } });
    mockClearRsvp.mockResolvedValue({ eventId: 'ev-1', myRsvp: null, rsvpCounts: { going: 2, maybe: 1, declined: 0 } });
    renderModal();

    const card = await screen.findByRole('article', { name: 'Noite de filme' });
    await userEvent.click(within(card).getByRole('button', { name: 'Going' }));
    expect(mockSetRsvp).toHaveBeenCalledWith('ev-1', 'going');
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Going' })).toHaveAttribute('aria-pressed', 'true'));
    expect(within(card).getByText('3 going')).toBeInTheDocument();

    await userEvent.click(within(card).getByRole('button', { name: 'Going' }));
    expect(mockClearRsvp).toHaveBeenCalledWith('ev-1');
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Going' })).toHaveAttribute('aria-pressed', 'false'));
  });

  it('says so when the space instance has no events API', async () => {
    seed(bits(PermissionBits.VIEW_CHANNEL));
    const { HttpError } = await import('../../api/client');
    mockList.mockRejectedValue(HttpError.fromBody(404, { error: 'Not found', statusCode: 404 }));
    renderModal();
    expect(await screen.findByText(/does not support scheduled sessions/)).toBeInTheDocument();
  });

  it('shows a live session with a Join button when the viewer can connect', async () => {
    seed(bits(PermissionBits.VIEW_CHANNEL, PermissionBits.CONNECT));
    mockList.mockResolvedValue([session({ startsAt: Date.now() - 10 * 60 * 1000, canManage: true })]);
    renderModal();
    const card = await screen.findByRole('article', { name: 'Noite de filme' });
    expect(within(card).getByText('Live now')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Join' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Cancel session' })).toBeInTheDocument();
  });
});
