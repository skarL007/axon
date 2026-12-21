import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Track } from 'livekit-client';
import { VoiceGrid } from './VoiceGrid';
import { VoiceUser } from './VoiceUser';
import { StreamTile } from './StreamTile';
import { CallMiniWindow } from './CallMiniWindow';
import type { ParticipantInfo, StreamTile as StreamTileType, UserTile } from '../../hooks/useLiveKit';
import { useVoiceStore } from '../../stores/voiceStore';
import { useContextMenuStore } from '../../stores/contextMenuStore';
import {
  closeCallMiniWindow,
  useCallMiniWindowStore,
} from '../../utils/callMiniWindow';
import {
  closeCameraPip,
  openDedicatedCameraWindow,
  resetCameraPipHostForTests,
  useCameraPipStore,
} from '../../utils/cameraPip';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ playSound: vi.fn() }) },
}));

vi.mock('../../hooks/useLiveKit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useLiveKit')>();
  return {
    ...actual,
    getActiveRoom: () => null,
    setCameraSubscription: vi.fn(),
    setStreamSubscription: vi.fn(),
  };
});

function createMockLkTrack() {
  return {
    attach: vi.fn((el: HTMLVideoElement) => {
      Object.defineProperty(el, 'readyState', { configurable: true, value: 2 });
      return el;
    }),
    detach: vi.fn((el?: HTMLVideoElement) => (el ? [el] : [])),
  } as unknown as Track & { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> };
}

function createMediaTrack(): MediaStreamTrack {
  return {
    readyState: 'live',
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaStreamTrack;
}

function createParticipant(
  identity: string,
  opts: {
    isLocal?: boolean;
    withCamera?: boolean;
    withScreen?: boolean;
  } = {},
): ParticipantInfo & {
  lkVideoTrack: (Track & { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> }) | null;
  lkScreenTrack: (Track & { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> }) | null;
} {
  const lkVideoTrack = opts.withCamera ? createMockLkTrack() : null;
  const lkScreenTrack = opts.withScreen ? createMockLkTrack() : null;
  return {
    identity,
    userId: identity,
    username: identity,
    homeUserId: null,
    isMuted: false,
    isDeafened: false,
    isCameraOn: Boolean(opts.withCamera),
    isScreenSharing: Boolean(opts.withScreen),
    isLocal: Boolean(opts.isLocal),
    audioTrack: null,
    videoTrack: opts.withCamera ? createMediaTrack() : null,
    screenTrack: opts.withScreen ? createMediaTrack() : null,
    screenAudioTrack: null,
    lkVideoTrack,
    lkScreenTrack,
    cachedUser: null,
  } as unknown as ParticipantInfo & {
    lkVideoTrack: (Track & { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> }) | null;
    lkScreenTrack: (Track & { attach: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn> }) | null;
  };
}

function createUserTile(participant: ParticipantInfo): UserTile {
  return {
    kind: 'user',
    key: participant.identity,
    participant,
    audioTrack: participant.audioTrack,
    videoTrack: participant.videoTrack,
    lkVideoTrack: participant.lkVideoTrack,
  };
}

function createStreamTile(participant: ParticipantInfo): StreamTileType {
  return {
    kind: 'stream',
    key: `${participant.identity}:stream`,
    participant,
    screenTrack: participant.screenTrack,
    screenAudioTrack: participant.screenAudioTrack,
    lkScreenTrack: participant.lkScreenTrack,
  };
}

function installFakeVideoPip() {
  let currentPipElement: Element | null = null;
  const pipWindows = new Map<Element, EventTarget & { width: number; height: number }>();
  const setPipElement = (el: HTMLVideoElement) => {
    const pipWin = Object.assign(new EventTarget(), { width: 640, height: 360 });
    currentPipElement = el;
    pipWindows.set(el, pipWin);
    return pipWin;
  };

  Object.defineProperty(document, 'pictureInPictureEnabled', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, 'pictureInPictureElement', {
    configurable: true,
    get: () => currentPipElement,
  });

  const exitPictureInPicture = vi.fn(async () => {
    const prev = currentPipElement;
    currentPipElement = null;
    if (prev) {
      prev.dispatchEvent(new Event('leavepictureinpicture'));
    }
  });
  Object.defineProperty(document, 'exitPictureInPicture', {
    configurable: true,
    value: exitPictureInPicture,
  });

  const requestPictureInPicture = vi.fn(async function (this: HTMLVideoElement) {
    const prev = currentPipElement;
    if (prev && prev !== this) {
      currentPipElement = null;
      prev.dispatchEvent(new Event('leavepictureinpicture'));
    }
    const pipWin = setPipElement(this);
    return pipWin as unknown as PictureInPictureWindow;
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'requestPictureInPicture', {
    configurable: true,
    value: requestPictureInPicture,
  });

  const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

  return {
    requestPictureInPicture,
    exitPictureInPicture,
    setPipElementExternal(el: HTMLVideoElement) {
      const pipWin = Object.assign(new EventTarget(), { width: 640, height: 360 });
      currentPipElement = el;
      pipWindows.set(el, pipWin);
      const ev = Object.assign(new Event('enterpictureinpicture'), { pictureInPictureWindow: pipWin });
      el.dispatchEvent(ev);
      return pipWin;
    },
    leavePipExternal(el: HTMLVideoElement) {
      if (currentPipElement === el) currentPipElement = null;
      el.dispatchEvent(new Event('leavepictureinpicture'));
    },
    restore() {
      playSpy.mockRestore();
      Reflect.deleteProperty(document, 'pictureInPictureEnabled');
      Reflect.deleteProperty(document, 'pictureInPictureElement');
      Reflect.deleteProperty(document, 'exitPictureInPicture');
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestPictureInPicture');
    },
  };
}

function createFakePopupFrame(): { frame: HTMLIFrameElement; win: Window } {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const win = frame.contentWindow as Window;
  let closed = false;
  Object.defineProperty(win, 'closed', { configurable: true, get: () => closed });
  win.close = () => {
    closed = true;
    win.dispatchEvent(new Event('pagehide'));
  };
  win.focus = vi.fn();
  return { frame, win };
}

let pipEnv: ReturnType<typeof installFakeVideoPip>;
const createdFrames: HTMLIFrameElement[] = [];

beforeEach(() => {
  pipEnv = installFakeVideoPip();
  useVoiceStore.setState({
    currentVoiceChannelId: 'voice-1',
    activeDmCall: null,
    participants: [],
    focusedParticipantId: null,
    watchingStreams: new Set(),
    speakingParticipantIds: new Set(),
    spaceMutedUserIds: new Set(),
    spaceDeafenedUserIds: new Set(),
    permissionMutedUserIds: new Set(),
    unwatchedCameras: new Set(),
    participantMutes: new Map(),
    voiceConnectionStatus: 'connected',
    miniWindowOnLeave: true,
  });
  useContextMenuStore.setState({ menu: null });
});

afterEach(() => {
  cleanup();
  closeCameraPip();
  resetCameraPipHostForTests();
  closeCallMiniWindow();
  pipEnv.restore();
  for (const frame of createdFrames.splice(0)) frame.remove();
  Reflect.deleteProperty(window, 'backspace');
  Reflect.deleteProperty(window, 'documentPictureInPicture');
  useVoiceStore.setState({
    currentVoiceChannelId: null,
    activeDmCall: null,
    participants: [],
    focusedParticipantId: null,
    watchingStreams: new Set(),
  });
});

describe('exclusive camera Picture-in-Picture (browser native Video PiP)', () => {
  it('pops out the clicked camera on a persistent root video without toggling grid focus, survives VoiceUser unmount, and closes when call ends', async () => {
    const me = createParticipant('me', { isLocal: true, withCamera: true });
    const alex = createParticipant('alex', { isLocal: false, withCamera: true });
    useVoiceStore.setState({ participants: [me, alex] });

    const { unmount } = render(
      <MemoryRouter>
        <CallMiniWindow />
        <VoiceGrid participants={[me, alex]} />
      </MemoryRouter>,
    );

    const buttons = screen.getAllByTestId('camera-pip-button');
    expect(buttons).toHaveLength(2);

    // Click popout button on Alex's tile (2nd tile).
    await act(async () => {
      fireEvent.click(buttons[1]);
    });

    // Must NOT have triggered VoiceGrid's tile focus click!
    expect(useVoiceStore.getState().focusedParticipantId).toBeNull();
    expect(pipEnv.requestPictureInPicture).toHaveBeenCalledTimes(1);
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'alex', kind: 'camera' });
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'true');

    // Persistent host video is on document.body and stays attached even if VoiceGrid unmounts.
    const hostVideo = document.querySelector<HTMLVideoElement>('[data-axon-camera-pip-host="true"] video');
    expect(hostVideo).not.toBeNull();
    expect(document.pictureInPictureElement).toBe(hostVideo);

    // Hot-swap to local camera without exiting PiP.
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'me', kind: 'camera' });
    expect(pipEnv.requestPictureInPicture).toHaveBeenCalledTimes(1);

    // Clicking the active camera's button again toggles it off.
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(pipEnv.exitPictureInPicture).toHaveBeenCalledTimes(1);
    expect(useCameraPipStore.getState().target).toBeNull();

    // Re-open Alex's camera and end the call -> CameraPipController exits PiP automatically.
    await act(async () => {
      fireEvent.click(buttons[1]);
    });
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'alex', kind: 'camera' });

    act(() => {
      useVoiceStore.setState({ currentVoiceChannelId: null, activeDmCall: null });
    });
    expect(useCameraPipStore.getState().target).toBeNull();
    expect(document.pictureInPictureElement).toBeNull();

    unmount();
  });

  it('adopts browser native Video Popout (Opera/Chrome overlay) so unmounting VoiceUser does NOT detach or kill PiP', async () => {
    const alex = createParticipant('alex', { isLocal: false, withCamera: true });
    useVoiceStore.setState({ participants: [alex] });

    const { container, unmount } = render(<VoiceUser tile={createUserTile(alex)} />);
    const videoEl = container.querySelector('video') as HTMLVideoElement;
    expect(videoEl).not.toBeNull();
    expect(videoEl.muted).toBe(true);
    expect(videoEl.hasAttribute('disablepictureinpicture')).toBe(false);

    // Simulate user clicking Opera's built-in Video Popout overlay on the tile's <video>.
    act(() => {
      pipEnv.setPipElementExternal(videoEl);
    });
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'alex', kind: 'camera' });

    // Unmount VoiceUser (e.g. switching grid<->stage, changing channel, or starting Watch Party).
    unmount();
    await act(async () => {
      await Promise.resolve();
    });

    // Track MUST NOT be detached while PiP is still active, and videoEl must be parked on document.body!
    expect(alex.lkVideoTrack!.detach).not.toHaveBeenCalled();
    expect(videoEl.isConnected).toBe(true);
    expect(videoEl.parentElement?.getAttribute('data-axon-camera-pip-host')).toBe('true');

    // When the user closes Opera's PiP window, detach and remove cleanly.
    act(() => {
      pipEnv.leavePipExternal(videoEl);
    });
    expect(alex.lkVideoTrack!.detach).toHaveBeenCalledWith(videoEl);
    expect(videoEl.isConnected).toBe(false);
    expect(useCameraPipStore.getState().target).toBeNull();
  });

  it('keeps the in-grid video attached when closing Opera native PiP while VoiceUser is still mounted', () => {
    const alex = createParticipant('alex', { isLocal: false, withCamera: true });
    useVoiceStore.setState({ participants: [alex] });

    const { container } = render(<VoiceUser tile={createUserTile(alex)} />);
    const videoEl = container.querySelector('video') as HTMLVideoElement;

    act(() => {
      pipEnv.setPipElementExternal(videoEl);
    });
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'alex', kind: 'camera' });

    act(() => {
      pipEnv.leavePipExternal(videoEl);
    });
    // Still mounted in the grid -> must NOT detach!
    expect(alex.lkVideoTrack!.detach).not.toHaveBeenCalled();
    expect(useCameraPipStore.getState().target).toBeNull();
  });
});

describe('locked exclusive camera window (Electron desktop & dedicated browser popup)', () => {
  it('in Electron desktop, locks CallMiniWindow exclusively to the clicked camera even if focus clears or someone shares screen', async () => {
    const { frame, win } = createFakePopupFrame();
    createdFrames.push(frame);
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(win);
    Object.defineProperty(window, 'backspace', {
      configurable: true,
      value: { supportsCallMiniWindow: true },
    });

    try {
      const alex = createParticipant('alex', { isLocal: false, withCamera: true });
      const friend = createParticipant('friend', { isLocal: false, withCamera: true, withScreen: true });
      useVoiceStore.setState({
        participants: [alex, friend],
        watchingStreams: new Set(['friend']),
      });

      render(
        <MemoryRouter>
          <CallMiniWindow />
          <VoiceGrid participants={[alex, friend]} />
        </MemoryRouter>,
      );

      // Click popout on Alex's camera even though friend is sharing screen!
      const buttons = screen.getAllByTestId('camera-pip-button');
      await act(async () => {
        fireEvent.click(buttons[0]);
      });

      expect(openSpy).toHaveBeenCalledWith('about:blank', 'backspace-call-mini', expect.stringContaining('popup'));
      expect(useCallMiniWindowStore.getState().lockedTarget).toEqual({ identity: 'alex', kind: 'camera' });

      // Must attach ONLY Alex's camera inside the mini window, NOT friend's screen share!
      await waitFor(() => {
        expect(win.document.body.querySelector('[data-testid="call-mini-window-locked"]')).not.toBeNull();
      });
      expect(win.document.body.textContent).toContain('alex');
      // Friend's screen share is mounted in VoiceGrid's StreamTile (1 attach),
      // NEVER attached a second time inside the locked CallMiniWindow!
      const miniVideo = win.document.body.querySelector('video');
      expect(miniVideo).not.toBeNull();
      expect(alex.lkVideoTrack!.attach).toHaveBeenCalledWith(miniVideo);
      expect(friend.lkScreenTrack!.attach).not.toHaveBeenCalledWith(miniVideo);

      // If Alex temporarily turns camera off, stay locked on Alex (avatar + waiting message), never hijack to friend!
      const alexCamOff = createParticipant('alex', { isLocal: false, withCamera: false });
      act(() => {
        useVoiceStore.setState({ participants: [alexCamOff, friend], focusedParticipantId: null });
      });
      expect(win.document.body.textContent).toContain('alex');
      expect(win.document.body.textContent).toContain('Camera is off');

      // Unlocking returns to normal full call selection.
      const unlockBtn = win.document.body.querySelector<HTMLButtonElement>('[data-testid="mini-window-unlock"]');
      expect(unlockBtn).not.toBeNull();
      act(() => {
        unlockBtn!.click();
      });
      expect(useCallMiniWindowStore.getState().lockedTarget).toBeNull();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('opens a resizable separate popup window on browser via openDedicatedCameraWindow', async () => {
    const { frame, win } = createFakePopupFrame();
    createdFrames.push(frame);
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(win);

    try {
      const alex = createParticipant('alex', { isLocal: false, withCamera: true });
      useVoiceStore.setState({ participants: [alex] });

      render(
        <MemoryRouter>
          <CallMiniWindow />
        </MemoryRouter>,
      );

      await act(async () => {
        const opened = await openDedicatedCameraWindow({ identity: 'alex', kind: 'camera' });
        expect(opened).toBe(true);
      });

      expect(openSpy).toHaveBeenCalledWith(
        'about:blank',
        'backspace-call-mini',
        expect.stringContaining('resizable=yes'),
      );
      expect(useCallMiniWindowStore.getState().lockedTarget).toEqual({ identity: 'alex', kind: 'camera' });
      expect(win.document.title).toContain('alex');
    } finally {
      openSpy.mockRestore();
    }
  });
});

describe('VoiceUser context menu in DM calls and on local cameras', () => {
  it('shows camera popout & separate window options on right-click during a DM call', () => {
    const alex = createParticipant('alex', { isLocal: false, withCamera: true });
    useVoiceStore.setState({
      currentVoiceChannelId: null,
      activeDmCall: { dmChannelId: 'dm-1' },
      participants: [alex],
    });

    const { container } = render(<VoiceUser tile={createUserTile(alex)} />);
    fireEvent.contextMenu(container.firstElementChild!);

    const items = useContextMenuStore.getState().menu?.items ?? [];
    const keys = items.map((i) => i.key);
    expect(keys).toContain('camera-pip-toggle');
    expect(keys).toContain('camera-separate-window');
    expect(keys).toContain('mute-user');
    expect(keys).toContain('volume');
  });

  it('shows camera popout options on right-click for local camera when video is active', () => {
    const me = createParticipant('me', { isLocal: true, withCamera: true });
    useVoiceStore.setState({ participants: [me] });

    const { container } = render(<VoiceUser tile={createUserTile(me)} />);
    fireEvent.contextMenu(container.firstElementChild!);

    const items = useContextMenuStore.getState().menu?.items ?? [];
    const keys = items.map((i) => i.key);
    expect(keys).toEqual(['camera-pip-toggle', 'camera-separate-window']);
  });

  it('pops out an actively watched StreamTile and protects its video if StreamTile unmounts in PiP', async () => {
    const streamer = createParticipant('streamer', { isLocal: false, withScreen: true });
    useVoiceStore.setState({
      participants: [streamer],
      watchingStreams: new Set(['streamer']),
    });

    const { container, unmount } = render(<StreamTile tile={createStreamTile(streamer)} stats={null} />);
    const btn = screen.getByTestId('stream-pip-button');
    expect(btn).toBeInTheDocument();

    // Right-click menu exposes both floating PiP and separate window options.
    fireEvent.contextMenu(container.firstElementChild!);
    const keys = (useContextMenuStore.getState().menu?.items ?? []).map((i) => i.key);
    expect(keys).toContain('stream-pip-toggle');
    expect(keys).toContain('stream-separate-window');

    // Clicking the StreamTile PiP button pops out the screen share exclusively.
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'streamer', kind: 'screen' });
    expect(btn).toHaveAttribute('aria-pressed', 'true');

    unmount();
    expect(useCameraPipStore.getState().target).toEqual({ identity: 'streamer', kind: 'screen' });
  });
});
