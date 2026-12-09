import { beforeEach, describe, expect, it } from 'vitest';
import { isRecordingActive, useRecordingStore } from './recordingStore';

beforeEach(() => {
  localStorage.clear();
  useRecordingStore.setState({ source: 'screen', quality: 'medium', systemAudio: true, microphone: false, phase: 'idle', startedAt: null, bytes: 0 });
});

describe('recordingStore', () => {
  it('defaults to a light take: medium quality, system audio on, microphone off', () => {
    const s = useRecordingStore.getState();
    expect(s.quality).toBe('medium');
    expect(s.systemAudio).toBe(true);
    expect(s.microphone).toBe(false);
  });

  it('marks a started take and resets it', () => {
    useRecordingStore.getState().setPhase('starting');
    expect(isRecordingActive()).toBe(true);
    useRecordingStore.getState().markStarted(1234);
    expect(useRecordingStore.getState()).toMatchObject({ phase: 'recording', startedAt: 1234, bytes: 0 });
    useRecordingStore.getState().setBytes(42);
    useRecordingStore.getState().reset();
    expect(useRecordingStore.getState()).toMatchObject({ phase: 'idle', startedAt: null, bytes: 0 });
    expect(isRecordingActive()).toBe(false);
  });

  it('persists only the choices, never the running state', () => {
    useRecordingStore.getState().setSettings({ quality: 'high', microphone: true });
    useRecordingStore.getState().markStarted(99);
    const saved = JSON.parse(localStorage.getItem('axon-recording') ?? '{}').state;
    expect(saved).toEqual({ source: 'screen', quality: 'high', systemAudio: true, microphone: true });
  });

  it('ignores an invalid saved quality', async () => {
    localStorage.setItem('axon-recording', JSON.stringify({ state: { quality: '8k', source: 'x', systemAudio: 'yes' }, version: 1 }));
    await useRecordingStore.persist.rehydrate();
    expect(useRecordingStore.getState()).toMatchObject({ quality: 'medium', source: 'screen', systemAudio: true });
  });
});
