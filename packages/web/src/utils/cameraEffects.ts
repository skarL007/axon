import { useCameraEffectsStore } from '../stores/cameraEffectsStore';

/** Build before publishing so a failed effect never exposes the raw camera. */
export async function createCameraEffectProcessor() {
  const { effect } = useCameraEffectsStore.getState();
  if (effect === 'none') return undefined;
  try {
    const { BackgroundProcessor, supportsBackgroundProcessors } = await import('@livekit/track-processors');
    if (!supportsBackgroundProcessors()) throw new Error('Background processing is unsupported');
    const assetPaths = {
      tasksVisionFileSet: new URL('/camera-effects', window.location.origin).href,
      modelAssetPath: new URL('/camera-effects/selfie_segmenter.tflite', window.location.origin).href,
    };
    return effect === 'blur'
      ? BackgroundProcessor({ mode: 'background-blur', blurRadius: 12, assetPaths })
      : BackgroundProcessor({ mode: 'virtual-background', imagePath: new URL(`/backgrounds/${effect}.svg`, window.location.origin).href, assetPaths });
  } catch (cause) {
    const error = new Error('Camera effect could not start', { cause });
    error.name = 'CameraEffectError';
    throw error;
  }
}
