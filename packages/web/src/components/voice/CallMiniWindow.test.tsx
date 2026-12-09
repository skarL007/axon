import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CallMiniWindow } from './CallMiniWindow';
import { useVoiceStore } from '../../stores/voiceStore';
import {
  useCallMiniWindowStore,
  openCallMiniWindow,
  closeCallMiniWindow,
  isCallMiniWindowSupported,
} from '../../utils/callMiniWindow';

// AudioManager loads an AudioWorklet module that jsdom cannot evaluate.
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

/**
 * Stands in for Chromium's documentPictureInPicture: requestWindow hands back
 * a fresh same-origin document (an iframe's), so the portal and the style
 * mirroring run against a real Document, as they would in the PiP window.
 */
function installFakeDocumentPip() {
  const frames: HTMLIFrameElement[] = [];
  const requestWindow = vi.fn(async () => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    frames.push(frame);
    const win = frame.contentWindow as Window;
    let closed = false;
    Object.defineProperty(win, 'closed', { get: () => closed });
    win.close = () => {
      closed = true;
      win.dispatchEvent(new Event('pagehide'));
    };
    return win;
  });
  Object.defineProperty(window, 'documentPictureInPicture', {
    configurable: true,
    value: { requestWindow, window: null, addEventListener: vi.fn(), removeEventListener: vi.fn() },
  });
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  return { requestWindow, frames };
}

function renderController() {
  return render(
    <MemoryRouter>
      <CallMiniWindow />
    </MemoryRouter>,
  );
}

let fake: ReturnType<typeof installFakeDocumentPip>;

beforeEach(() => {
  fake = installFakeDocumentPip();
  useVoiceStore.setState({
    currentVoiceChannelId: 'voice-1',
    activeDmCall: null,
    participants: [],
    focusedParticipantId: null,
    watchingStreams: new Set(),
    speakingParticipantIds: new Set(),
    miniWindowOnLeave: true,
  });
});

afterEach(() => {
  cleanup();
  closeCallMiniWindow();
  for (const frame of fake.frames) frame.remove();
  Reflect.deleteProperty(window, 'documentPictureInPicture');
  useVoiceStore.setState({ currentVoiceChannelId: null, activeDmCall: null, miniWindowOnLeave: true });
});

describe('call mini window', () => {
  it('is supported only where Document Picture-in-Picture exists', () => {
    expect(isCallMiniWindowSupported()).toBe(true);
    Reflect.deleteProperty(window, 'documentPictureInPicture');
    expect(isCallMiniWindowSupported()).toBe(false);
  });

  it('opens on the desktop app hidden signal during a call and renders the controls into it', async () => {
    renderController();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('backspace:window-hidden'));
    });
    expect(fake.requestWindow).toHaveBeenCalledTimes(1);
    const pipWindow = useCallMiniWindowStore.getState().pipWindow;
    expect(pipWindow).not.toBeNull();
    expect(useCallMiniWindowStore.getState().origin).toBe('auto');
    expect(pipWindow?.document.body.querySelector('.control-btn-leave')).not.toBeNull();
  });

  it('does not open on leave when the setting is off', async () => {
    useVoiceStore.setState({ miniWindowOnLeave: false });
    renderController();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('backspace:window-hidden'));
    });
    expect(fake.requestWindow).not.toHaveBeenCalled();
  });

  it('does not open on leave outside a call', async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null });
    renderController();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('backspace:window-hidden'));
    });
    expect(fake.requestWindow).not.toHaveBeenCalled();
  });

  it('folds an automatically opened window away on return but keeps a manual one', async () => {
    renderController();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('backspace:window-hidden'));
    });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('backspace:window-shown'));
    });
    expect(useCallMiniWindowStore.getState().pipWindow).toBeNull();

    await act(async () => {
      await openCallMiniWindow('manual');
    });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('backspace:window-shown'));
    });
    expect(useCallMiniWindowStore.getState().pipWindow).not.toBeNull();
  });

  it('closes when the call ends', async () => {
    renderController();
    await act(async () => {
      await openCallMiniWindow('manual');
    });
    const pipWindow = useCallMiniWindowStore.getState().pipWindow;
    act(() => {
      useVoiceStore.setState({ currentVoiceChannelId: null });
    });
    expect(useCallMiniWindowStore.getState().pipWindow).toBeNull();
    expect(pipWindow?.closed).toBe(true);
  });

  it('in the desktop app, uses its popup instead of Document PiP, and only when the build offers it', async () => {
    const popupFrame = document.createElement('iframe');
    document.body.appendChild(popupFrame);
    fake.frames.push(popupFrame);
    const open = vi.spyOn(window, 'open').mockReturnValue(popupFrame.contentWindow);
    const backspace = { supportsCallMiniWindow: true } as unknown as BackspaceElectronAPI;
    Object.defineProperty(window, 'backspace', { configurable: true, value: backspace });
    try {
      await act(async () => {
        await openCallMiniWindow('auto');
      });
      expect(open).toHaveBeenCalledWith('about:blank', 'backspace-call-mini', expect.stringContaining('popup'));
      expect(fake.requestWindow).not.toHaveBeenCalled();
      expect(useCallMiniWindowStore.getState().pipWindow).toBe(popupFrame.contentWindow);

      closeCallMiniWindow();
      Object.defineProperty(window, 'backspace', { configurable: true, value: {} as BackspaceElectronAPI });
      // An older desktop build: Electron's own Document PiP never shows, so
      // the feature is off rather than opening an invisible window.
      expect(isCallMiniWindowSupported()).toBe(false);
    } finally {
      open.mockRestore();
      Reflect.deleteProperty(window, 'backspace');
    }
  });

  it('copies the page stylesheets into the window', async () => {
    const style = document.createElement('style');
    style.textContent = '.mini-window-probe { color: red; }';
    document.head.appendChild(style);
    try {
      await act(async () => {
        await openCallMiniWindow('manual');
      });
      const pipDoc = useCallMiniWindowStore.getState().pipWindow?.document;
      const copied = Array.from(pipDoc?.head.querySelectorAll('style') ?? []).some(
        (s) => s.textContent?.includes('mini-window-probe'),
      );
      expect(copied).toBe(true);
    } finally {
      style.remove();
    }
  });
});
