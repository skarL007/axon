import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StreamAudioControls } from './StreamAudioControls';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';
import { useScreenShareSetupStore } from '../../stores/screenShareSetupStore';
import type { ParticipantInfo } from '../../hooks/useLiveKit';

const mockStopScreenShare = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockGetActiveRoom = vi.hoisted(() => vi.fn(() => ({ id: 'room-1' })));
const mockBrowserCanCaptureDisplayAudio = vi.hoisted(() => vi.fn(() => true));
const mockIsElectron = vi.hoisted(() => vi.fn(() => false));

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setInputVolume: vi.fn() }) },
}));

vi.mock('../../platform/platform', () => ({
  isElectron: () => mockIsElectron(),
}));

vi.mock('../../utils/screenShare', () => ({
  stopScreenShare: (...args: unknown[]) => mockStopScreenShare(...args),
}));

vi.mock('../../hooks/useLiveKit', () => ({
  getActiveRoom: () => mockGetActiveRoom(),
}));

vi.mock('../../utils/systemAudioLoopback', () => ({
  browserCanCaptureDisplayAudio: () => mockBrowserCanCaptureDisplayAudio(),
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
  mockStopScreenShare.mockClear();
  mockGetActiveRoom.mockClear();
  mockBrowserCanCaptureDisplayAudio.mockReturnValue(true);
  mockIsElectron.mockReturnValue(false);
  useScreenShareSetupStore.setState({ isOpen: false, intent: null });
  useUIStore.setState({ activeModal: null, modalData: {} });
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

  it('offers interactive guidance with 1-click switch to Tab share and Desktop download when browser sandbox blocks local audio', async () => {
    useVoiceStore.setState({ localStreamAudioMode: 'none' });
    render(<StreamAudioControls participant={makeParticipant({ isLocal: true })} />);

    const trigger = screen.getByTestId('stream-audio-controls-unavailable');
    expect(trigger).toBeInTheDocument();
    fireEvent.click(trigger);

    expect(screen.getByTestId('stream-audio-browser-limit-popover')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('stream-audio-switch-tab-btn'));
    await waitFor(() => {
      expect(mockStopScreenShare).toHaveBeenCalledTimes(1);
      expect(useScreenShareSetupStore.getState().isOpen).toBe(true);
      expect(useScreenShareSetupStore.getState().intent).toBe('tab-audio');
    });

    // Re-open and test Desktop download deep link
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('stream-audio-get-desktop-btn'));
    expect(useUIStore.getState().activeModal).toBe('userSettings');
    expect(useUIStore.getState().modalData).toEqual({ tab: 'desktop' });
  });

  it('also exposes the browser limitation guidance button in compact grid tiles via portal (escapes overflow-hidden)', () => {
    useVoiceStore.setState({ localStreamAudioMode: 'none' });
    const { container } = render(<StreamAudioControls participant={makeParticipant({ isLocal: true })} compact />);
    const trigger = screen.getByTestId('stream-audio-controls-unavailable');
    expect(trigger).toBeInTheDocument();
    fireEvent.click(trigger);
    const popover = screen.getByTestId('stream-audio-browser-limit-popover');
    expect(popover).toBeInTheDocument();
    // Portaled directly under document.body so StreamTile overflow-hidden never clips it
    expect(container.contains(popover)).toBe(false);
    expect(document.body.contains(popover)).toBe(true);
    // Escape closes it cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('stream-audio-browser-limit-popover')).not.toBeInTheDocument();
  });

  it('omits browser-only limitation UI when running inside Axon Desktop (Electron) with localAudioMode=none', () => {
    mockIsElectron.mockReturnValue(true);
    useVoiceStore.setState({ localStreamAudioMode: 'none' });
    const { container } = render(<StreamAudioControls participant={makeParticipant({ isLocal: true })} />);
    expect(container).toBeEmptyDOMElement();
  });
});
