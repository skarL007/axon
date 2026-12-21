import type { VideoCaptureOptions, TrackPublishOptions } from 'livekit-client';
import { useVoiceStore } from '../stores/voiceStore';
import { useUIStore } from '../stores/uiStore';
import { getActiveRoom } from '../hooks/useLiveKit';
import { wsSend } from '../hooks/useWebSocket';
import { getChannelOrigin } from '../stores/spaceStore';
import { broadcastVoiceStatus, broadcastDeafenViaLiveKit } from './voice';
import { CAMERA_PRESET, stopScreenShare } from './screenShare';
import { openScreenShareSetup } from '../stores/screenShareSetupStore';
import { isElectron } from '../platform/platform';
import { stopActiveCameraPreview } from './cameraPreviewCoordinator';
import { createCameraEffectProcessor } from './cameraEffects';
import i18n from '../i18n';

/**
 * One-shot flag used to distinguish user-initiated camera-off from unexpected
 * track-end events (hardware unplug, OS permission revoke). Set right before
 * `setCameraEnabled(false)` in any deliberate disable path; consumed-and-cleared
 * by the camera-track `ended` handler in useLiveKit. Module-level by design:
 * never persisted, never on the store, single producer + single consumer.
 */
let _intentionalCameraOff = false;

export function markIntentionalCameraOff(): void {
  _intentionalCameraOff = true;
}

export function consumeIntentionalCameraOff(): boolean {
  const v = _intentionalCameraOff;
  _intentionalCameraOff = false;
  return v;
}

/**
 * Toggle mute. Respects space-mute/deafen guards.
 * Extracted from VoiceControlBar so keybinds and buttons share the same logic.
 */
export function handleMuteAction(isSpaceMuted: boolean, isSpaceDeafened: boolean): void {
  if (isSpaceMuted || isSpaceDeafened) return;
  const wasDeafened = useVoiceStore.getState().isDeafened;
  useVoiceStore.getState().toggleMic();
  broadcastVoiceStatus();
  if (wasDeafened && !useVoiceStore.getState().isDeafened) {
    broadcastDeafenViaLiveKit();
  }
}

/**
 * Toggle deafen. Respects space-deafen guard.
 */
export function handleDeafenAction(isSpaceDeafened: boolean): void {
  if (isSpaceDeafened) return;
  useVoiceStore.getState().toggleDeafen();
  broadcastVoiceStatus();
  broadcastDeafenViaLiveKit();
}

/**
 * Toggle camera. Requires LiveKit room. Sole canonical camera-toggle path —
 * the voice-bar button, mobile button, and keybind all funnel through here.
 */
export async function handleCameraAction(): Promise<void> {
  const room = getActiveRoom();
  if (!room) return;
  const isCameraOn = useVoiceStore.getState().isCameraOn;
  const willEnable = !isCameraOn;
  try {
    if (willEnable) {
      // If a local settings preview was running, shut it down before in-call
      // camera capture starts. Windows UVC drivers (Logitech C920) cannot share
      // handles and fail with NotReadableError if two captures overlap.
      if (stopActiveCameraPreview()) {
        await new Promise((r) => setTimeout(r, 150));
      }

      const cameraDeviceId = useVoiceStore.getState().cameraDeviceId;
      const captureOpts: VideoCaptureOptions = {
        resolution: CAMERA_PRESET.resolution,
        frameRate: CAMERA_PRESET.encoding.maxFramerate,
      };
      if (cameraDeviceId) captureOpts.deviceId = cameraDeviceId;

      const attemptEnable = async (opts: VideoCaptureOptions, pubOpts?: TrackPublishOptions) => {
        const processor = await createCameraEffectProcessor();
        try {
          return await room.localParticipant.setCameraEnabled(
            true,
            processor ? { ...opts, processor } : opts,
            pubOpts ?? {
              videoCodec: CAMERA_PRESET.codec,
              videoEncoding: CAMERA_PRESET.encoding,
              simulcast: true,
            }
          );
        } catch (err) {
          if (processor) {
            try {
              await processor.destroy?.();
            } catch {
              // Best-effort cleanup of processor created for the failed attempt.
            }
          }
          throw err;
        }
      };

      try {
        await attemptEnable(captureOpts);
      } catch (firstErr) {
        const name = errorName(firstErr);
        const isNotReadable = name === 'NotReadableError' || name === 'TrackStartError';
        const isDeviceUnavailable =
          name === 'OverconstrainedError' ||
          name === 'ConstraintNotSatisfiedError' ||
          name === 'NotFoundError' ||
          name === 'DevicesNotFoundError';

        // Transient handle lock (Logitech C920 / Windows UVC driver releasing previous stream):
        // Wait ~200ms and retry with the requested options before falling back.
        if (isNotReadable) {
          console.warn(`[voiceActions] Camera reported in-use/busy (${name}). Waiting 200ms before retry:`, firstErr);
          await new Promise((r) => setTimeout(r, 200));
          try {
            await attemptEnable(captureOpts);
            useVoiceStore.getState().toggleCamera();
            broadcastVoiceStatus();
            return;
          } catch (retryErr) {
            console.warn('[voiceActions] Second attempt with same options failed, trying fallback:', retryErr);
          }
        }

        // When to attempt fallback:
        // 1. If cameraDeviceId was specified, and device is unavailable or unreadable:
        //    clear cameraDeviceId to null and retry with default camera.
        // 2. If cameraDeviceId was null, and constraints were overconstrained or unreadable:
        //    retry with relaxed / unconstrained options.
        // (If cameraDeviceId was null and error was NotFoundError, no camera exists on the PC; do not fallback).
        const canFallback =
          (cameraDeviceId && (isDeviceUnavailable || isNotReadable)) ||
          (!cameraDeviceId && (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || isNotReadable));

        if (canFallback) {
          if (cameraDeviceId) {
            console.warn('[voiceActions] Resetting cameraDeviceId to null and attempting fallback');
            useVoiceStore.getState().setCameraDeviceId(null);
          }
          await new Promise((r) => setTimeout(r, 150));
          try {
            // Relaxed constraints: standard resolution without deviceId constraint or strict frameRate,
            // and relaxed publish options (allowing LiveKit to negotiate default VP8/auto codec if H264 fails).
            const fallbackOpts: VideoCaptureOptions = {
              resolution: CAMERA_PRESET.resolution,
            };
            await attemptEnable(fallbackOpts, {
              videoEncoding: CAMERA_PRESET.encoding,
              simulcast: true,
            });
          } catch (fallbackErr) {
            console.warn('[voiceActions] Fallback with resolution failed, attempting minimal unconstrained options:', fallbackErr);
            await new Promise((r) => setTimeout(r, 150));
            // Final fallback: completely unconstrained capture and default publish
            await attemptEnable({}, { simulcast: false });
          }
        } else {
          throw firstErr;
        }
      }
    } else {
      // Mark this disable as intentional so the track-`ended` handler skips
      // its unplug/permission-revoke probe + toast.
      markIntentionalCameraOff();
      try {
        await room.localParticipant.setCameraEnabled(false);
      } catch (err) {
        // Disable rejected — consume the flag so it doesn't poison the
        // next genuine unplug. Re-throw to the outer catch for logging.
        consumeIntentionalCameraOff();
        throw err;
      }
    }
    useVoiceStore.getState().toggleCamera();
    broadcastVoiceStatus();
  } catch (err) {
    console.error('[voiceActions] Failed to toggle camera:', err);
    // A camera that will not start must say why: without this the button
    // simply does nothing (no webcam, permission refused, device busy).
    // A failed turn-off has nothing the user could act on, so it stays a log.
    if (willEnable) useUIStore.getState().addToast(errorName(err) === 'CameraEffectError' ? i18n.t('settings:cameraEffects.failed') : describeCameraStartError(err), 'warning', 8000);
  }
}

function errorName(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string') return err.name;
  return '';
}

/**
 * The toast for a camera that could not be turned on, chosen by the name of
 * the error the capture failed with (`getUserMedia`'s DOMException, which
 * livekit-client rethrows unchanged; the legacy Chrome names map the same).
 */
export function describeCameraStartError(err: unknown): string {
  switch (errorName(err)) {
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return i18n.t('voice:camera.error.notFound');
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return isElectron()
        ? i18n.t('voice:camera.error.permissionDeniedDesktop')
        : i18n.t('voice:camera.error.permissionDeniedBrowser');
    case 'NotReadableError':
    case 'TrackStartError':
      return i18n.t('voice:camera.error.inUse');
    default:
      return i18n.t('voice:camera.error.failed');
  }
}

/**
 * Screen-share button/keybind action. Idle → opens the setup screen (source +
 * quality, then "Start stream"); live → stops the share. Starting never happens
 * here: every share is staged and published from ScreenShareSetup.
 * Note: stopScreenShare manages voiceStore.isScreenSharing and broadcasts the
 * new voice status itself, so neither is repeated here.
 */
export async function handleScreenShareAction(): Promise<void> {
  const room = getActiveRoom();
  if (!room) return;
  if (!useVoiceStore.getState().isScreenSharing) {
    openScreenShareSetup();
    return;
  }
  try {
    await stopScreenShare(room);
  } catch (err) {
    console.error('[voiceActions] Failed to stop screen share:', err);
  }
}

/**
 * Disconnect from voice. Handles DM call teardown and fullscreen exit.
 */
export function handleDisconnectAction(): void {
  const voice = useVoiceStore.getState();
  const { activeDmCall, currentVoiceChannelId, disconnectFn } = voice;

  if (activeDmCall) {
    const origin = voice.callOrigin || getChannelOrigin(activeDmCall.dmChannelId);
    wsSend(
      { type: 'dm_call_end', dmChannelId: activeDmCall.dmChannelId, federatedCallId: voice.federatedCallId },
      origin
    );
    voice.setActiveDmCall(null);
  } else if (currentVoiceChannelId) {
    const origin = getChannelOrigin(currentVoiceChannelId);
    wsSend({ type: 'voice_leave' }, origin);
    voice.leaveVoice();
  }

  // Tear down the LiveKit connection
  if (disconnectFn) disconnectFn();

  // Exit fullscreen if active
  const voiceFullscreen = useUIStore.getState().voiceFullscreen;
  if (voiceFullscreen) {
    useUIStore.getState().setVoiceFullscreen(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }
}
