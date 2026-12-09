import { describe, expect, it } from 'vitest';
import {
  IDLE_SIGNAL,
  SIGNAL_PEAK_THRESHOLD,
  SIGNAL_SILENCE_MS,
  observePeak,
  signalNote,
  signalState,
  silenceReason,
  startSignalClock,
  streamAudioHint,
} from './screenShareSignal';

describe('the signal clock', () => {
  it('is capturing until the first sound, for as long as the window lasts', () => {
    const clock = startSignalClock(1_000);
    expect(signalState(clock, 1_000)).toEqual({ state: 'capturing', silentSec: 0 });
    expect(signalState(clock, 1_000 + SIGNAL_SILENCE_MS - 1)).toEqual({ state: 'capturing', silentSec: 0 });
  });

  it('turns silent after 8 s with nothing at the threshold, and counts the seconds', () => {
    const clock = startSignalClock(0);
    expect(signalState(clock, SIGNAL_SILENCE_MS)).toEqual({ state: 'silent', silentSec: 8 });
    expect(signalState(clock, 12_400)).toEqual({ state: 'silent', silentSec: 12 });
  });

  it('a peak at the threshold is signal, and a peak just under it is not', () => {
    let clock = startSignalClock(0);
    clock = observePeak(clock, 500, SIGNAL_PEAK_THRESHOLD - 1e-6);
    expect(clock.lastSignalAt).toBeNull();
    clock = observePeak(clock, 600, SIGNAL_PEAK_THRESHOLD);
    expect(signalState(clock, 700)).toEqual({ state: 'signal', silentSec: 0 });
  });

  it('keeps the signal while sounds keep coming, and goes silent 8 s after the last one', () => {
    let clock = startSignalClock(0);
    clock = observePeak(clock, 5_000, 0.2);
    expect(signalState(clock, 5_000 + SIGNAL_SILENCE_MS - 1).state).toBe('signal');
    expect(signalState(clock, 5_000 + SIGNAL_SILENCE_MS)).toEqual({ state: 'silent', silentSec: 8 });
    clock = observePeak(clock, 14_000, 0.2);
    expect(signalState(clock, 14_100).state).toBe('signal');
  });
});

describe('why a track is silent', () => {
  it('a screen or window in a browser on a surround output is the loopback problem', () => {
    expect(silenceReason({ surface: 'monitor', outputChannels: 8, desktop: false })).toBe('surround');
    expect(silenceReason({ surface: 'window', outputChannels: 6, desktop: false })).toBe('surround');
  });

  it('a tab is never the loopback problem, whatever the output', () => {
    expect(silenceReason({ surface: 'browser', outputChannels: 8, desktop: false })).toBe('quiet');
  });

  it('a stereo or unknown output, an unknown surface and the desktop app read as nothing playing', () => {
    expect(silenceReason({ surface: 'monitor', outputChannels: 2, desktop: false })).toBe('quiet');
    expect(silenceReason({ surface: 'monitor', outputChannels: null, desktop: false })).toBe('quiet');
    expect(silenceReason({ surface: null, outputChannels: 8, desktop: false })).toBe('quiet');
    expect(silenceReason({ surface: 'monitor', outputChannels: 8, desktop: true })).toBe('quiet');
  });
});

describe('the note the streamer reads', () => {
  const facts = { outputChannels: 8, desktop: false };

  it('says nothing while no share audio is measured', () => {
    expect(signalNote(IDLE_SIGNAL, facts)).toBeNull();
  });

  it('names capturing and signal', () => {
    expect(signalNote({ state: 'capturing', silentSec: 0, surface: 'browser' }, facts)).toEqual({ key: 'capturing' });
    expect(signalNote({ state: 'signal', silentSec: 0, surface: 'browser' }, facts)).toEqual({ key: 'signal' });
  });

  it('silent on a tab: nothing playing or the tab muted', () => {
    expect(signalNote({ state: 'silent', silentSec: 9, surface: 'browser' }, facts)).toEqual({ key: 'silentQuiet', seconds: 9 });
  });

  it('silent on a whole screen with an 8-channel output: the surround explanation with the channel count', () => {
    expect(signalNote({ state: 'silent', silentSec: 10, surface: 'monitor' }, facts)).toEqual({
      key: 'silentSurround', seconds: 10, channels: 8,
    });
  });
});

describe('what a viewer is told about a stream with sound', () => {
  const base = { streamHasAudio: true, watching: true, volume: 100, muted: false };

  it('says nothing for a stream without sound', () => {
    expect(streamAudioHint({ ...base, streamHasAudio: false, watching: false })).toBeNull();
  });

  it('points at watching when the viewer is not watching yet', () => {
    expect(streamAudioHint({ ...base, watching: false })).toBe('watch');
  });

  it('points at the sound when watching with the stream muted or at volume 0', () => {
    expect(streamAudioHint({ ...base, muted: true })).toBe('soundOff');
    expect(streamAudioHint({ ...base, volume: 0 })).toBe('soundOff');
  });

  it('says nothing while the sound is on', () => {
    expect(streamAudioHint(base)).toBeNull();
  });
});
