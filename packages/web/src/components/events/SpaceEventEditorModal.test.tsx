import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Channel, SpaceEvent } from '@backspace/shared';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

const mockCreate = vi.fn();
const mockUpdate = vi.fn();
vi.mock('../../utils/crossStoreResolvers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/crossStoreResolvers')>()),
  getApiForOrigin: () => ({
    events: {
      create: (...args: unknown[]) => mockCreate(...args),
      update: (...args: unknown[]) => mockUpdate(...args),
    },
  }),
}));

import { SpaceEventEditorModal } from './SpaceEventEditorModal';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { useEventStore } from '../../stores/eventStore';
import { HttpError } from '../../api/client';
import { PermissionBits, permissionsToString } from '../../utils/permissions';
import { toDateTimeLocalValue } from '../../utils/spaceEventActions';

const space: TaggedSpace = {
  id: 'space-1', name: 'Cinema', icon: null, banner: null, avatarColor: null, ownerId: 'o',
  inviteCode: null, visibility: 'private', directoryListed: false, description: '', createdAt: 1, _instanceOrigin: '',
};

const voice = (id: string, name: string): Channel => ({
  id, spaceId: 'space-1', name, type: 'voice', topic: null, position: 0, categoryId: null, createdAt: 1,
});

const manage = permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.MANAGE_EVENTS);
const viewOnly = permissionsToString(PermissionBits.VIEW_CHANNEL);
const HOUR = 60 * 60 * 1000;

function stored(extra: Partial<SpaceEvent> = {}): SpaceEvent {
  return {
    id: 'ev-1', spaceId: 'space-1', channelId: 'voice-a', title: 'Noite de filme', description: 'Pipoca',
    // A start with seconds, which a datetime-local field cannot show.
    startsAt: Date.now() - 30 * 60 * 1000 + 17_000, endsAt: null, createdBy: 'me', creator: null,
    createdAt: 1, updatedAt: 1, cancelledAt: null, rsvpCounts: { going: 1, maybe: 0, declined: 0 },
    myRsvp: 'going', canManage: true, ...extra,
  };
}

beforeEach(() => {
  mockCreate.mockReset();
  mockUpdate.mockReset();
  useEventStore.getState().reset();
  useSpaceStore.setState({
    spaces: [space],
    currentSpaceId: 'space-1',
    channels: [voice('voice-a', 'sala-a'), voice('voice-b', 'sala-b'), voice('voice-c', 'sala-c')],
    channelPermissions: new Map([['voice-a', manage], ['voice-b', manage], ['voice-c', viewOnly]]),
  });
});

describe('SpaceEventEditorModal', () => {
  it('offers only channels with MANAGE_EVENTS and creates on the space instance', async () => {
    useUIStore.setState({ activeModal: 'spaceEventEditor', modalData: { spaceId: 'space-1' } });
    mockCreate.mockImplementation(async (_spaceId: string, data: { title: string; startsAt: number }) => stored({ id: 'new', title: data.title, startsAt: data.startsAt, channelId: 'voice-b' }));
    render(<SpaceEventEditorModal />);

    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['sala-a', 'sala-b']);

    await userEvent.type(screen.getByLabelText('Title'), '  Noite de filme ');
    await userEvent.selectOptions(screen.getByLabelText('Voice channel'), 'voice-b');
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const [spaceId, body] = mockCreate.mock.calls[0] as [string, Record<string, unknown>];
    expect(spaceId).toBe('space-1');
    expect(body).toMatchObject({ channelId: 'voice-b', title: 'Noite de filme', description: '', endsAt: null });
    expect(body.startsAt as number).toBeGreaterThan(Date.now());
    // Back to the Agenda after saving.
    expect(useUIStore.getState().activeModal).toBe('spaceEvents');
  });

  it('refuses an empty title and an end before the start without calling the server', async () => {
    useUIStore.setState({ activeModal: 'spaceEventEditor', modalData: { spaceId: 'space-1' } });
    render(<SpaceEventEditorModal />);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Give the session a title.');

    await userEvent.type(screen.getByLabelText('Title'), 'x');
    const start = (screen.getByLabelText('Starts') as HTMLInputElement).value;
    const end = screen.getByLabelText('Ends');
    await userEvent.clear(end);
    await userEvent.type(end, start);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The end must come after the start.');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('editing a live session sends only the changed fields, never its past start', async () => {
    const event = stored();
    useEventStore.getState().applyEventUpsert('', 'space-1', event);
    useUIStore.setState({ activeModal: 'spaceEventEditor', modalData: { spaceId: 'space-1', eventId: 'ev-1' } });
    mockUpdate.mockResolvedValue(stored({ title: 'Sessão dupla' }));
    render(<SpaceEventEditorModal />);

    expect((screen.getByLabelText('Starts') as HTMLInputElement).value).toBe(toDateTimeLocalValue(event.startsAt));
    const title = screen.getByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Sessão dupla');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('ev-1', { title: 'Sessão dupla' }));
  });

  it('shows the server refusal in the user language', async () => {
    useUIStore.setState({ activeModal: 'spaceEventEditor', modalData: { spaceId: 'space-1' } });
    mockCreate.mockRejectedValue(HttpError.fromBody(403, { error: 'Missing MANAGE_EVENTS permission', code: 'missing_permission', statusCode: 403, details: { permission: 'MANAGE_EVENTS' } }));
    render(<SpaceEventEditorModal />);
    await userEvent.type(screen.getByLabelText('Title'), 'Noite');
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You need the MANAGE_EVENTS permission to do that.');
    expect(useUIStore.getState().activeModal).toBe('spaceEventEditor');
  });

  it('a start in the future is required when creating', async () => {
    useUIStore.setState({ activeModal: 'spaceEventEditor', modalData: { spaceId: 'space-1' } });
    render(<SpaceEventEditorModal />);
    await userEvent.type(screen.getByLabelText('Title'), 'Noite');
    const start = screen.getByLabelText('Starts');
    await userEvent.clear(start);
    await userEvent.type(start, toDateTimeLocalValue(Date.now() - 2 * HOUR));
    await userEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a start time in the future.');
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
