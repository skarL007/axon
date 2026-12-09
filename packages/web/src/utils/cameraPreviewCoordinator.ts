/**
 * Global coordinator for pre-call camera preview streams (e.g. VideoSection, MobileVoiceJoinSheet).
 *
 * On Windows, USB webcams using UVC drivers (like Logitech C920) cannot be opened
 * by multiple streams concurrently. If a preview stream is open when an in-call camera
 * is enabled (or vice-versa), getUserMedia fails with NotReadableError ("Could not start video source").
 */

let activePreviewStopFn: (() => void) | null = null;

export function registerCameraPreview(stopFn: () => void): () => void {
  activePreviewStopFn = stopFn;
  return () => {
    if (activePreviewStopFn === stopFn) {
      activePreviewStopFn = null;
    }
  };
}

export function stopActiveCameraPreview(): boolean {
  if (activePreviewStopFn) {
    try {
      activePreviewStopFn();
    } catch (e) {
      console.warn('[CameraPreview] Error stopping active preview:', e);
    }
    activePreviewStopFn = null;
    return true;
  }
  return false;
}
