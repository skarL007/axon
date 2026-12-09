import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageWithUser, User } from '@backspace/shared';
import { useAuthStore } from '../../stores/authStore';
import { useChatStore } from '../../stores/chatStore';
import { useComposerStore } from '../../stores/composerStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useTransferStore } from '../../stores/transferStore';
import { Message } from './Message';
import { MessageInput } from './MessageInput';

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
  id: 'me',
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

const ownMessage: MessageWithUser = {
  id: 'message-1',
  channelId: 'dm-1',
  userId: me.id,
  replyToId: null,
  content: 'last message',
  editedAt: null,
  createdAt: 1,
  user: me,
  attachments: [],
  embeds: [],
  reactions: [],
};

beforeEach(() => {
  window.history.replaceState({}, '', '/channels/@me/dm-1');
  useAuthStore.setState({ user: me });
  useSpaceStore.setState({ dmChannels: [] });
  useComposerStore.setState({ states: new Map() });
  useTransferStore.setState({ transfers: new Map(), hasInMemoryFile: new Set() });
  useChatStore.setState({
    messages: new Map([['dm-1', [ownMessage]]]),
    replyTo: null,
    editingMessageId: null,
  });
});

afterEach(() => {
  useChatStore.getState().clearAllMessages();
  useComposerStore.setState({ states: new Map() });
  useTransferStore.setState({ transfers: new Map(), hasInMemoryFile: new Set() });
  useAuthStore.setState({ user: null });
  window.history.replaceState({}, '', '/');
});

describe('MessageInput edit shortcut', () => {
  it('opens the last own message when ArrowUp is pressed in an empty composer', async () => {
    render(
      <>
        <Message message={ownMessage} isCompact={false} isFirstInGroup previousMessageId={null} />
        <MessageInput channelId="dm-1" channelName="@Bob" />
      </>,
    );

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp' });

    expect(useChatStore.getState().editingMessageId).toBe('message-1');
    const editor = screen.getByDisplayValue('last message') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(editor).toHaveFocus();
      expect(editor.selectionStart).toBe('last message'.length);
      expect(editor.selectionEnd).toBe('last message'.length);
    });
  });

  it('preserves a non-empty draft instead of starting message editing', () => {
    useComposerStore.getState().setDraft('dm-1', 'unfinished draft');
    render(<MessageInput channelId="dm-1" channelName="@Bob" />);

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp' });

    expect(useChatStore.getState().editingMessageId).toBeNull();
    expect(useComposerStore.getState().get('dm-1').draftText).toBe('unfinished draft');
  });

  it('preserves an active reply instead of starting message editing', () => {
    useComposerStore.getState().setReplyTo('dm-1', {
      id: 'reply-target',
      userId: 'other',
      content: 'original message',
    });
    render(<MessageInput channelId="dm-1" channelName="@Bob" />);

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp' });

    expect(useChatStore.getState().editingMessageId).toBeNull();
    expect(useComposerStore.getState().get('dm-1').replyTo?.id).toBe('reply-target');
  });
});

describe('MessageInput file attachments', () => {
  it('enqueues non-image files pasted from clipboard', async () => {
    const startUploadSpy = vi
      .spyOn(useTransferStore.getState(), 'startUpload')
      .mockResolvedValue('tx-paste-1');
    try {
      render(<MessageInput channelId="dm-1" channelName="@Bob" />);
      const pdf = new File(['%PDF-1.4'], 'relatorio.pdf', { type: 'application/pdf' });

      fireEvent.paste(screen.getByRole('textbox'), {
        clipboardData: {
          items: [
            { kind: 'file', type: 'application/pdf', getAsFile: () => pdf },
          ],
        },
      });

      await waitFor(() => {
        expect(startUploadSpy).toHaveBeenCalledWith(
          pdf,
          expect.objectContaining({ channelId: 'dm-1', tray: true }),
        );
      });
    } finally {
      startUploadSpy.mockRestore();
    }
  });

  it('falls back to plain File when getAsFileSystemHandle rejects on drop', async () => {
    const startUploadSpy = vi
      .spyOn(useTransferStore.getState(), 'startUpload')
      .mockResolvedValue('tx-drop-1');
    const hadDataTransferItem = typeof globalThis.DataTransferItem !== 'undefined';
    const origDataTransferItem = globalThis.DataTransferItem;
    class FakeDataTransferItem {
      getAsFileSystemHandle() {
        return Promise.reject(new Error('handle denied'));
      }
    }
    (globalThis as unknown as { DataTransferItem: unknown }).DataTransferItem = FakeDataTransferItem;

    try {
      render(<MessageInput channelId="dm-1" channelName="@Bob" />);
      const doc = new File(['hello'], 'nota.txt', { type: 'text/plain' });
      const dropTarget = screen.getByRole('textbox').parentElement!.parentElement!;

      fireEvent.drop(dropTarget, {
        dataTransfer: {
          items: [
            {
              kind: 'file',
              type: 'text/plain',
              getAsFile: () => doc,
              getAsFileSystemHandle: () => Promise.reject(new Error('handle denied')),
            },
          ],
          files: [doc],
        },
      });

      await waitFor(() => {
        expect(startUploadSpy).toHaveBeenCalledWith(
          doc,
          expect.objectContaining({ channelId: 'dm-1', tray: true }),
        );
      });
    } finally {
      startUploadSpy.mockRestore();
      if (hadDataTransferItem) {
        globalThis.DataTransferItem = origDataTransferItem;
      } else {
        delete (globalThis as unknown as { DataTransferItem?: unknown }).DataTransferItem;
      }
    }
  });

  it('surfaces transfer error message as tooltip on failed staged attachment tile', () => {
    useTransferStore.setState({
      transfers: new Map([
        [
          'tx-fail-1',
          {
            id: 'tx-fail-1',
            type: 'upload',
            state: 'failed',
            file: { name: 'foto.png', size: 1234, mimetype: 'image/png' },
            progress: { loaded: 0, total: 1234 },
            error: { message: 'tus: unexpected response (415)', permanent: true },
            channelId: 'dm-1',
            tray: true,
          },
        ],
      ]),
    });
    useComposerStore.getState().attach('dm-1', 'tx-fail-1');

    render(<MessageInput channelId="dm-1" channelName="@Bob" />);

    expect(screen.getByTitle('tus: unexpected response (415)')).toBeInTheDocument();
  });
});
