import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { Space, SpaceEmoji } from '@backspace/shared';

const capturedProps: Array<{ custom?: Array<{ id: string; name: string; icon?: { src: string } }> }> = [];

vi.mock('@emoji-mart/react', () => ({
  default: (props: { custom?: Array<{ id: string; name: string; icon?: { src: string } }> }) => {
    capturedProps.push(props);
    return <div data-testid="mock-emoji-mart" />;
  },
}));
vi.mock('@emoji-mart/data', () => ({ default: { emojis: {} } }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));

const getApiForOriginMock = vi.fn((origin: string) => ({
  uploads: {
    url: (filename: string) => `${origin ? origin.replace(/\/$/, '') : ''}/api/uploads/${filename}`,
  },
}));

vi.mock('../../utils/crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/crossStoreResolvers')>();
  return {
    ...actual,
    getApiForOrigin: (origin: string) => getApiForOriginMock(origin),
  };
});

import { useEmojiStore } from '../../stores/emojiStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { EmojiPicker, spaceIconUrl } from './EmojiPicker';

afterEach(() => {
  cleanup();
  capturedProps.length = 0;
  getApiForOriginMock.mockClear();
  useEmojiStore.setState({ byOrigin: {} });
  useSpaceStore.setState({ spaces: [], currentSpaceId: null });
});

describe('EmojiPicker federated space icon resolution', () => {
  it('resolves space icons through the hosting origin API client', () => {
    expect(spaceIconUrl('icon-123.png', 'https://peer.example')).toBe('https://peer.example/api/uploads/icon-123.png');
    expect(spaceIconUrl('local-icon.png', '')).toBe('/api/uploads/local-icon.png');
    expect(spaceIconUrl('/api/uploads/rel.png', 'https://peer.example/')).toBe('https://peer.example/api/uploads/rel.png');
    expect(spaceIconUrl('https://cdn.example/a.png', 'https://peer.example')).toBe('https://cdn.example/a.png');
    expect(spaceIconUrl(null, 'https://peer.example')).toBeUndefined();
  });

  it('uses the federated origin URL for custom emoji category icons in EmojiPicker', () => {
    const remoteOrigin = 'https://peer.example';
    const remoteEmoji: SpaceEmoji = {
      id: 'em-1',
      spaceId: 'sp-remote',
      name: 'party',
      attachmentId: 'att-1',
      filename: 'party.gif',
      mimeType: 'image/gif',
      animated: true,
      uploadedBy: 'u1',
      createdAt: 1,
    };
    useSpaceStore.setState({
      spaces: [
        {
          id: 'sp-remote',
          name: 'Remote Space',
          icon: 'remote-space.png',
          _instanceOrigin: remoteOrigin,
        } as unknown as Space,
      ],
      currentSpaceId: null,
    });
    useEmojiStore.setState({
      byOrigin: {
        [remoteOrigin]: {
          status: 'loaded',
          emojis: [remoteEmoji],
          spaceIds: ['sp-remote'],
        },
      },
    });

    render(<EmojiPicker includeCustom onEmojiSelect={vi.fn()} />);

    const last = capturedProps[capturedProps.length - 1];
    expect(last?.custom).toHaveLength(1);
    expect(last?.custom?.[0]?.name).toBe('Remote Space');
    expect(last?.custom?.[0]?.icon).toEqual({
      src: 'https://peer.example/api/uploads/remote-space.png',
    });
    expect(getApiForOriginMock).toHaveBeenCalledWith(remoteOrigin);
  });
});
