import { describe, it, expect, beforeEach, vi } from 'vitest';

// Stub heavy / side-effectful imports pulled in transitively by utils/voice.
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));
vi.mock('../hooks/useWebSocket', () => ({
  wsSend: vi.fn(),
}));
vi.mock('../stores/instanceStore', async () => {
  const { create } = await import('zustand');
  const store = create<{ instances: unknown[] }>()(() => ({ instances: [] }));
  return { useInstanceStore: store };
});
const setCameraEnabled = vi.fn<(enabled: boolean, ...rest: unknown[]) => Promise<void>>(async () => {});
const room = { localParticipant: { setCameraEnabled } };
vi.mock('../hooks/useLiveKit', () => ({
  getActiveRoom: vi.fn(() => room),
}));
vi.mock('./voice', () => ({
  broadcastVoiceStatus: vi.fn(),
  broadcastDeafenViaLiveKit: vi.fn(),
}));
vi.mock('./screenShare', () => ({
  CAMERA_PRESET: { resolution: { width: 1280, height: 720 }, encoding: { maxBitrate: 1, maxFramerate: 30 }, codec: 'h264' },
  stopScreenShare: vi.fn(async () => {}),
}));
const electron = vi.hoisted(() => ({ value: false }));
vi.mock('../platform/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../platform/platform')>();
  return { ...actual, isElectron: () => electron.value };
});

import { handleCameraAction, describeCameraStartError } from './voiceActions';
import { useVoiceStore } from '../stores/voiceStore';
import { useUIStore } from '../stores/uiStore';
import i18n from '../i18n';

function domError(name: string): Error {
  const err = new Error(`${name} from getUserMedia`);
  err.name = name;
  return err;
}

function lastToast(): { message: string; type: string } | undefined {
  const toasts = useUIStore.getState().toasts;
  return toasts[toasts.length - 1];
}

describe('handleCameraAction when the camera does not start', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setCameraEnabled.mockReset();
    setCameraEnabled.mockImplementation(async () => {});
    electron.value = false;
    useVoiceStore.setState({ isCameraOn: false, cameraDeviceId: null });
    useUIStore.setState({ toasts: [] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('says no camera was found on a PC without a webcam', async () => {
    setCameraEnabled.mockRejectedValueOnce(domError('NotFoundError'));
    await handleCameraAction();
    expect(lastToast()).toMatchObject({ message: 'No camera found. Plug one in or pick another in Voice & Video settings.', type: 'warning' });
    expect(useVoiceStore.getState().isCameraOn).toBe(false);
  });

  it('treats a selected camera that is gone (OverconstrainedError) as no camera found when all attempts fail', async () => {
    setCameraEnabled.mockRejectedValue(domError('OverconstrainedError'));
    await handleCameraAction();
    expect(lastToast()?.message).toMatch(/^No camera found/);
  });

  it('falls back to default camera when selected cameraDeviceId fails with OverconstrainedError', async () => {
    useVoiceStore.setState({ isCameraOn: false, cameraDeviceId: 'missing-cam-id' });
    setCameraEnabled.mockRejectedValueOnce(domError('OverconstrainedError'));
    await handleCameraAction();
    expect(useVoiceStore.getState().cameraDeviceId).toBeNull();
    expect(useVoiceStore.getState().isCameraOn).toBe(true);
    expect(useUIStore.getState().toasts).toHaveLength(0);
    expect(setCameraEnabled).toHaveBeenCalledTimes(2);
    expect(setCameraEnabled).toHaveBeenLastCalledWith(
      true,
      { resolution: { width: 1280, height: 720 } },
      expect.anything()
    );
  });

  it('clears cameraDeviceId and toasts when both selected camera and fallback fail', async () => {
    useVoiceStore.setState({ isCameraOn: false, cameraDeviceId: 'missing-cam-id' });
    setCameraEnabled.mockRejectedValue(domError('OverconstrainedError'));
    await handleCameraAction();
    expect(useVoiceStore.getState().cameraDeviceId).toBeNull();
    expect(useVoiceStore.getState().isCameraOn).toBe(false);
    expect(lastToast()?.message).toMatch(/^No camera found/);
  });

  it('does not retry fallback on permission denied when cameraDeviceId is set', async () => {
    useVoiceStore.setState({ isCameraOn: false, cameraDeviceId: 'cam-id' });
    setCameraEnabled.mockRejectedValueOnce(domError('NotAllowedError'));
    await handleCameraAction();
    expect(setCameraEnabled).toHaveBeenCalledTimes(1);
    expect(lastToast()?.message).toMatch(/^The browser blocked the camera/);
  });

  it('explains a refused permission with the browser wording in a browser', async () => {
    setCameraEnabled.mockRejectedValueOnce(domError('NotAllowedError'));
    await handleCameraAction();
    expect(lastToast()?.message).toMatch(/^The browser blocked the camera/);
  });

  it('explains a refused permission with the system wording in the desktop app', async () => {
    electron.value = true;
    setCameraEnabled.mockRejectedValueOnce(domError('NotAllowedError'));
    await handleCameraAction();
    expect(lastToast()?.message).toMatch(/^Axon is not allowed to use the camera/);
  });

  it('recovers from a transient NotReadableError (e.g. UVC driver delay on Logitech C920) on retry', async () => {
    setCameraEnabled.mockRejectedValueOnce(domError('NotReadableError'));
    await handleCameraAction();
    expect(setCameraEnabled).toHaveBeenCalledTimes(2);
    expect(useVoiceStore.getState().isCameraOn).toBe(true);
    expect(useUIStore.getState().toasts).toHaveLength(0);
  });

  it('says the camera is busy when another app permanently holds it (all retries fail)', async () => {
    setCameraEnabled.mockRejectedValue(domError('NotReadableError'));
    await handleCameraAction();
    expect(lastToast()?.message).toBe('The camera is being used by another app. Close it and try again.');
  });

  it('falls back to a generic message for anything else', async () => {
    setCameraEnabled.mockRejectedValueOnce(new TypeError('boom'));
    await handleCameraAction();
    expect(lastToast()?.message).toBe('Could not turn the camera on.');
  });

  it('does not toast when the camera starts', async () => {
    await handleCameraAction();
    expect(useUIStore.getState().toasts).toHaveLength(0);
    expect(useVoiceStore.getState().isCameraOn).toBe(true);
  });

  it('does not toast when turning the camera off fails', async () => {
    useVoiceStore.setState({ isCameraOn: true });
    setCameraEnabled.mockRejectedValueOnce(domError('InvalidStateError'));
    await handleCameraAction();
    expect(useUIStore.getState().toasts).toHaveLength(0);
  });
});

describe('describeCameraStartError in Brazilian Portuguese', () => {
  it('uses the pt-BR catalog', async () => {
    const previous = i18n.language;
    await i18n.changeLanguage('pt-BR');
    try {
      expect(describeCameraStartError(domError('NotFoundError'))).toBe('Nenhuma câmera encontrada. Conecte uma ou escolha outra em Voz e vídeo.');
      expect(describeCameraStartError(domError('NotReadableError'))).toBe('A câmera está sendo usada por outro aplicativo. Feche-o e tente de novo.');
      expect(describeCameraStartError(null)).toBe('Não foi possível ligar a câmera.');
    } finally {
      await i18n.changeLanguage(previous);
    }
  });
});
