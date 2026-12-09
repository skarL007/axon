import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCameraEffectsStore } from '../stores/cameraEffectsStore';
import { createCameraEffectProcessor } from './cameraEffects';

const processor = vi.hoisted(() => ({ make: vi.fn(), supported: vi.fn() }));
vi.mock('@livekit/track-processors', () => ({
  BackgroundProcessor: processor.make,
  supportsBackgroundProcessors: processor.supported,
}));

beforeEach(() => {
  vi.clearAllMocks();
  processor.supported.mockReturnValue(true);
  processor.make.mockReturnValue({ name: 'background-effect' });
  useCameraEffectsStore.setState({ effect: 'none' });
});

describe('camera effect initialization', () => {
  it('keeps the ordinary camera path free of effect initialization', async () => {
    expect(await createCameraEffectProcessor()).toBeUndefined();
    expect(processor.make).not.toHaveBeenCalled();
  });

  it('configures background segmentation for blur', async () => {
    useCameraEffectsStore.getState().setEffect('blur');
    await createCameraEffectProcessor();
    expect(processor.make).toHaveBeenCalledWith(expect.objectContaining({ mode: 'background-blur', blurRadius: 12 }));
  });

  it('uses an asset from this instance for a virtual background', async () => {
    useCameraEffectsStore.getState().setEffect('city');
    await createCameraEffectProcessor();
    expect(processor.make).toHaveBeenCalledWith(expect.objectContaining({ mode: 'virtual-background', imagePath: 'http://localhost:3000/backgrounds/city.svg' }));
  });

  it('fails before camera publication on an unsupported browser', async () => {
    processor.supported.mockReturnValue(false);
    useCameraEffectsStore.getState().setEffect('blur');
    await expect(createCameraEffectProcessor()).rejects.toMatchObject({ name: 'CameraEffectError' });
    expect(processor.make).not.toHaveBeenCalled();
  });
});
