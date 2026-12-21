import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLoadRnnoise, mockRnnoiseCtor } = vi.hoisted(() => ({
  mockLoadRnnoise: vi.fn(),
  mockRnnoiseCtor: vi.fn(),
}));

vi.mock('@sapphi-red/web-noise-suppressor', () => ({
  loadRnnoise: mockLoadRnnoise,
  RnnoiseWorkletNode: class FakeRnnoiseWorkletNode {
    connect = vi.fn();
    disconnect = vi.fn();
    constructor(...args: unknown[]) {
      mockRnnoiseCtor(...args);
    }
  },
}));

vi.mock('@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url', () => ({ default: '/rnnoiseWorklet.js' }));
vi.mock('@sapphi-red/web-noise-suppressor/rnnoise.wasm?url', () => ({ default: '/rnnoise.wasm' }));
vi.mock('@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url', () => ({ default: '/rnnoise_simd.wasm' }));

import { AudioManager } from './AudioManager';

describe('AudioManager.setRnnoiseEnabled concurrency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (AudioManager as unknown as { instance: AudioManager | null }).instance = null;

    const fakeNode = () => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
      gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 1 },
      attack: { value: 0 },
      release: { value: 0 },
      frequency: { value: 0 },
      start: vi.fn(),
      stop: vi.fn(),
      fftSize: 256,
      stream: { getAudioTracks: () => [] },
    });

    (window as unknown as { AudioContext: unknown }).AudioContext = class FakeAudioContext {
      currentTime = 0;
      state = 'running';
      destination = fakeNode();
      audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
      createGain = vi.fn(fakeNode);
      createMediaStreamDestination = vi.fn(fakeNode);
      createAnalyser = vi.fn(fakeNode);
      createDynamicsCompressor = vi.fn(fakeNode);
      createOscillator = vi.fn(fakeNode);
      createChannelMerger = vi.fn(fakeNode);
    };
  });

  it('deduplicates concurrent setRnnoiseEnabled(true) calls so only one RnnoiseWorkletNode is created', async () => {
    let resolveWasm!: (buf: ArrayBuffer) => void;
    mockLoadRnnoise.mockImplementation(
      () => new Promise<ArrayBuffer>((resolve) => { resolveWasm = resolve; }),
    );

    const mgr = AudioManager.getInstance();
    const p1 = mgr.setRnnoiseEnabled(true);
    const p2 = mgr.setRnnoiseEnabled(true);

    // Wait a tick for addModule to settle and loadRnnoise to be called once.
    await Promise.resolve();
    await Promise.resolve();
    resolveWasm(new ArrayBuffer(8));
    await Promise.all([p1, p2]);

    expect(mockLoadRnnoise).toHaveBeenCalledTimes(1);
    expect(mockRnnoiseCtor).toHaveBeenCalledTimes(1);
    expect(mgr.isRnnoiseEnabled()).toBe(true);
  });
});
