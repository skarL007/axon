import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useRef } from 'react';
import { RecordingPopover } from './RecordingPopover';
import { useRecordingStore } from '../../stores/recordingStore';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

const availability = { supported: true, canPick: true, canUseShare: false };
const startRecording = vi.fn();
const stopRecording = vi.fn();

vi.mock('../../utils/recordingController', () => ({
  getRecordingAvailability: () => availability,
  startRecording: () => startRecording(),
  stopRecording: () => stopRecording(),
}));

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref}>anchor</button>
      <RecordingPopover open onClose={onClose} anchorRef={ref} />
    </>
  );
}

beforeEach(() => {
  startRecording.mockReset();
  stopRecording.mockReset();
  Object.assign(availability, { supported: true, canPick: true, canUseShare: false });
  useRecordingStore.setState({ source: 'screen', quality: 'medium', systemAudio: true, microphone: false, phase: 'idle', startedAt: null, bytes: 0 });
});

describe('RecordingPopover', () => {
  it('shows the three qualities with the light one selected and its size hint', () => {
    render(<Harness />);
    expect(screen.getByRole('radio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('recording-quality-detail')).toHaveTextContent('720p · 30 fps');
    fireEvent.click(screen.getByRole('radio', { name: 'High' }));
    expect(useRecordingStore.getState().quality).toBe('high');
    expect(screen.getByTestId('recording-quality-detail')).toHaveTextContent('1080p · 30 fps');
  });

  it('toggles system audio and microphone', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Microphone' }));
    fireEvent.click(screen.getByRole('switch', { name: 'System or tab audio' }));
    expect(useRecordingStore.getState()).toMatchObject({ microphone: true, systemAudio: false });
  });

  it('starts a take and closes', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /Start recording/ }));
    expect(startRecording).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('disables "my screen share" when nothing is being shared', () => {
    render(<Harness />);
    expect(screen.getByRole('radio', { name: 'My screen share' })).toBeDisabled();
  });

  it('falls back to the share when the browser cannot pick a screen (desktop app)', () => {
    Object.assign(availability, { canPick: false, canUseShare: true });
    render(<Harness />);
    expect(screen.getByRole('radio', { name: 'My screen share' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Pick a screen' })).toBeDisabled();
  });

  it('blocks start when the desktop app has no share to record', () => {
    Object.assign(availability, { canPick: false, canUseShare: false });
    render(<Harness />);
    expect(screen.getByRole('button', { name: /Start recording/ })).toBeDisabled();
  });

  it('says so when the browser cannot record', () => {
    Object.assign(availability, { supported: false, canPick: false });
    render(<Harness />);
    expect(screen.getByText("This browser can't record the screen.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start recording/ })).toBeNull();
  });

  it('shows the timer and a stop action while recording', () => {
    useRecordingStore.setState({ phase: 'recording', startedAt: Date.now() - 5000, bytes: 2048 });
    render(<Harness />);
    expect(screen.getByTestId('recording-elapsed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Stop and save/ }));
    expect(stopRecording).toHaveBeenCalledTimes(1);
  });
});
