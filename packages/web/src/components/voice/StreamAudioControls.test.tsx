import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StreamAudioControls } from './StreamAudioControls';
import { useVoiceStore } from '../../stores/voiceStore';
import type { ParticipantInfo } from '../../hooks/useLiveKit';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setInputVolume: vi.fn() }) },
}));

function makeParticipant(overrides: Partial<ParticipantInfo> = {}): ParticipantInfo {
  return {
    identity: 'streamer-1@home',
    userId: 'streamer-1',
    username: 'streamer',
    homeUserId: null,
    isMuted: false,
    isDeafened: false,
    isCameraOn: false,
    isScreenSharing: true,
    isLocal: false,
    audioTrack: null,
    videoTrack: null,
    screenTrack: null,
    screenAudioTrack: null,
    hasScreenAudioPublication: true,
    lkVideoTrack: null,
    lkScreenTrack: null,
    cachedUser: null,
    ...overrides,
  };
}

beforeEach(() => {
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    watchingStreams: new Set(['streamer-1']),
    streamVolumes: new Map(),
    streamMutes: new Map(),
    localStreamVolume: 100,
    localStreamMuted: false,
    localStreamAudioMode: 'none',
    localStreamDuckingActive: false,
    streamAttenuationEnabled: true,
    streamAttenuationStrength: 60,
    streamAttenuationOnSelf: true,
  });
});

afterEach(cleanup);

describe('StreamAudioControls', () => {
  it('controls remote stream volume, mute, and attenuation settings live', () => {
    render(<StreamAudioControls participant={makeParticipant()} />);

    const slider = screen.getByTestId('stream-audio-volume-slider') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '45' } });
    expect(useVoiceStore.getState().streamVolumes.get('streamer-1')).toBe(45);

    fireEvent.click(screen.getByTestId('stream-audio-mute-btn'));
    expect(useVoiceStore.getState().streamMutes.get('streamer-1')).toBe(true);

    fireEvent.click(screen.getByTestId('stream-audio-attenuation-btn'));
    const attSlider = screen.getByTestId('stream-audio-attenuation-slider') as HTMLInputElement;
    fireEvent.change(attSlider, { target: { value: '85' } });
    expect(useVoiceStore.getState().streamAttenuationStrength).toBe(85);
  });

  it('controls sharer local stream volume and mute for browser-tab and desktop-native shares', () => {
    useVoiceStore.setState({ localStreamAudioMode: 'browser-tab' });
    render(<StreamAudioControls participant={makeParticipant({ isLocal: true })} />);

    const slider = screen.getByTestId('stream-audio-volume-slider') as HTMLInputElement;
    expect(slider.max).toBe('100');
    fireEvent.change(slider, { target: { value: '35' } });
    expect(useVoiceStore.getState().localStreamVolume).toBe(35);

    fireEvent.click(screen.getByTestId('stream-audio-mute-btn'));
    expect(useVoiceStore.getState().localStreamMuted).toBe(true);
  });

  it('shows browser limitation hint when local stream has no local control capability', () => {
    useVoiceStore.setState({ localStreamAudioMode: 'none' });
    render(<StreamAudioControls participant={makeParticipant({ isLocal: true })} />);
    expect(screen.getByTestId('stream-audio-controls-unavailable')).toBeInTheDocument();
  });
});
