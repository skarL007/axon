import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StreamQualityControls } from './StreamQualityControls';
import { useVoiceStore } from '../../stores/voiceStore';
import { IDLE_SIGNAL } from '../../utils/screenShareSignal';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../utils/systemAudioLoopback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/systemAudioLoopback')>()),
  browserCanCaptureDisplayAudio: () => true,
}));

function sharing(signal: Parameters<typeof useVoiceStore.setState>[0], outputChannels: number | null) {
  useVoiceStore.setState({
    isScreenSharing: true,
    screenShareAudio: 'published',
    screenShareAudioOutputChannels: outputChannels,
    ...(signal as object),
  });
}

beforeEach(() => {
  useVoiceStore.setState({
    isScreenSharing: false,
    screenShareAudio: null,
    screenShareAudioOutputChannels: null,
    screenShareSignal: IDLE_SIGNAL,
  });
});

describe('the streamer sound indicator in StreamQualityControls', () => {
  it('shows nothing when no share audio is published', () => {
    render(<StreamQualityControls />);
    expect(screen.queryByTestId('screen-share-signal')).not.toBeInTheDocument();
  });

  it('says the sound is arriving while the track carries a signal', () => {
    sharing({ screenShareSignal: { state: 'signal', silentSec: 0, surface: 'monitor' } }, 8);
    render(<StreamQualityControls />);
    expect(screen.getByTestId('screen-share-signal')).toHaveTextContent('Stream sound: arriving');
  });

  it('silent on a shared tab: nothing playing or the tab muted, with no surround talk and no button', () => {
    sharing({ screenShareSignal: { state: 'silent', silentSec: 9, surface: 'browser' } }, 8);
    render(<StreamQualityControls />);
    const note = screen.getByTestId('screen-share-signal');
    expect(note).toHaveTextContent('No sound signal for 9 s. Nothing is playing, or the tab is muted.');
    expect(note).not.toHaveTextContent('channel');
    expect(screen.queryByRole('button', { name: 'Share a tab with sound' })).not.toBeInTheDocument();
  });

  it('silent on a whole screen with an 8-channel output: explains the surround limit and offers a tab', () => {
    sharing({ screenShareSignal: { state: 'silent', silentSec: 10, surface: 'monitor' } }, 8);
    render(<StreamQualityControls />);
    expect(screen.getByTestId('screen-share-signal')).toHaveTextContent(
      'No sound signal for 10 s. The browser cannot record system sound from a 8-channel output. Share a tab with sound, or use the desktop app.',
    );
    expect(screen.getByRole('button', { name: 'Share a tab with sound' })).toBeInTheDocument();
  });
});
