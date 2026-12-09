import { describe, it, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';

const sendChannelMessageMock = vi.fn();
const sendDmMessageMock = vi.fn();

vi.mock('./authStore', () => ({
  useAuthStore: {
    getState: () => ({ token: 'test-token', user: { id: 'u-1', username: 'tester' } }),
  },
}));

vi.mock('./spaceStore', () => ({
  getChannelOrigin: () => '',
  isDmChannel: (id: string) => id.startsWith('dm-'),
  getApiForOrigin: () => ({
    channels: { sendMessage: sendChannelMessageMock },
    dm: { sendMessage: sendDmMessageMock },
  }),
}));

import { HttpError } from '../api/client';
import { usePendingMessageStore, type PendingBubble } from './pendingMessageStore';
import { useTransferStore, type Transfer } from './transferStore';
import { startPendingMessageOrchestrator } from './pendingMessageRehydrate';

function makeCompletedTransfer(id: string, attachmentId: string): Transfer {
  return {
    id,
    type: 'upload',
    state: 'completed',
    file: { name: 'doc.pdf', size: 42, mimetype: 'application/pdf' },
    progress: { loaded: 42, total: 42 },
    attachmentId,
    attachmentFilename: `${attachmentId}.pdf`,
    tray: true,
  };
}

function makeBubble(over: Partial<PendingBubble> = {}): PendingBubble {
  return {
    clientId: over.clientId ?? 'client-1',
    channelId: 'ch-1',
    content: '',
    replyToId: null,
    transferIds: ['tx-1'],
    createdAtLocal: 1000,
    state: 'sending',
    tusExpiresAt: Date.now() + 60_000,
    retryCount: 0,
    ...over,
  };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20));
}

describe('pendingMessageRehydrate', () => {
  beforeEach(() => {
    usePendingMessageStore.setState({ bubbles: new Map() });
    useTransferStore.setState({ transfers: new Map(), hasInMemoryFile: new Set() });
    sendChannelMessageMock.mockReset();
    sendDmMessageMock.mockReset();
    startPendingMessageOrchestrator();
  });

  it('clears sentClientIds after failure so manual Retry actually re-dispatches the message', async () => {
    useTransferStore.setState({
      transfers: new Map([['tx-1', makeCompletedTransfer('tx-1', 'att-1')]]),
    });
    sendChannelMessageMock.mockRejectedValueOnce(new HttpError(400, 'temporary error'));

    usePendingMessageStore.getState().append(makeBubble({ clientId: 'retry-manual-1' }));
    await flushMicrotasks();

    expect(sendChannelMessageMock).toHaveBeenCalledTimes(1);
    expect(usePendingMessageStore.getState().listForChannel('ch-1')[0]?.state).toBe('failed');

    // User clicks Retry (Message.tsx flips bubble state back to 'sending').
    sendChannelMessageMock.mockResolvedValueOnce({ id: 'msg-1' });
    usePendingMessageStore.getState().markSending('retry-manual-1');
    await flushMicrotasks();

    expect(sendChannelMessageMock).toHaveBeenCalledTimes(2);
    expect(usePendingMessageStore.getState().listForChannel('ch-1')).toHaveLength(0);
  });

  it('dispatches exactly once on online auto-retry without duplicate send', async () => {
    useTransferStore.setState({
      transfers: new Map([['tx-2', makeCompletedTransfer('tx-2', 'att-2')]]),
    });
    sendChannelMessageMock.mockRejectedValueOnce(new HttpError(400, 'fail once'));

    usePendingMessageStore.getState().append(
      makeBubble({ clientId: 'retry-online-1', transferIds: ['tx-2'] }),
    );
    await flushMicrotasks();
    expect(sendChannelMessageMock).toHaveBeenCalledTimes(1);
    expect(usePendingMessageStore.getState().listForChannel('ch-1')[0]?.state).toBe('failed');

    sendChannelMessageMock.mockResolvedValueOnce({ id: 'msg-2' });
    window.dispatchEvent(new Event('online'));
    await flushMicrotasks();

    expect(sendChannelMessageMock).toHaveBeenCalledTimes(2);
    expect(usePendingMessageStore.getState().listForChannel('ch-1')).toHaveLength(0);
  });
});
