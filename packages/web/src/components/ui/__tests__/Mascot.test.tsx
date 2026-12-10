// packages/web/src/components/ui/__tests__/Mascot.test.tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Mascot, MASCOT_PALETTES } from '../Mascot';
import { Mascot3DCanvas } from '../Mascot3DCanvas';
import { useMotionStore } from '../../../stores/motionStore';

describe('Mascot (Axo 3D v5 — zero-PiP canvas + drag orbit + formMood)', () => {
  beforeEach(() => {
    useMotionStore.setState({ reducedMotion: false });
  });

  afterEach(() => {
    cleanup();
    useMotionStore.setState({ reducedMotion: false });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exports MASCOT_PALETTES for all four mascot states', () => {
    expect(Object.keys(MASCOT_PALETTES).sort()).toEqual(['excited', 'idle', 'lonely', 'sleeping']);
  });

  it('renders hidden offscreen zero-PiP video decoder + visible 512x512 alpha canvas and v5 sources', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('role')).toBe('presentation');
    expect(wrapper.getAttribute('data-mascot-state')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-dragging')).toBe('false');

    const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement | null;
    expect(video).toBeTruthy();
    expect(video!.hasAttribute('disablepictureinpicture')).toBe(true);
    expect(video!.hasAttribute('disableremoteplayback')).toBe(true);
    expect(video!.disablePictureInPicture).toBe(true);
    expect((video as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback).toBe(true);
    expect(video!.getAttribute('controlslist')).toBe('nodownload noplaybackrate noremoteplayback');
    expect(video!.className).toContain('fixed');
    expect(video!.className).toContain('-top-[9999px]');
    expect(video!.className).toContain('-left-[9999px]');
    expect(video!.className).toContain('opacity-0');
    expect(video!.getAttribute('poster')).toBe('/mascot/axo-poster.webp?v=5');
    expect(video!.getAttribute('aria-hidden')).toBe('true');
    expect(video!.getAttribute('data-mascot-mp4-fallback')).toBe('false');

    const sources = Array.from(video!.querySelectorAll('source'));
    expect(sources.map((s) => s.getAttribute('src'))).toEqual([
      '/mascot/axo-loop.webm?v=5',
      '/mascot/axo-loop.mp4?v=5',
    ]);
    expect(sources.map((s) => s.getAttribute('type'))).toEqual([
      'video/webm',
      'video/mp4',
    ]);

    const canvas = container.querySelector('canvas[data-mascot="canvas"]') as HTMLCanvasElement | null;
    expect(canvas).toBeTruthy();
    expect(canvas!.width).toBe(512);
    expect(canvas!.height).toBe(512);
    expect(canvas!.getAttribute('aria-hidden')).toBe('true');
    expect(canvas!.getAttribute('data-mascot-mp4-fallback')).toBe('false');
    expect(canvas!.style.maskImage).toBe('');
  });

  it('draws decoded video frames onto the 512x512 canvas via requestVideoFrameCallback when 2D context exists', () => {
    const clearRect = vi.fn();
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    let frameCb: (() => void) | null = null;
    const cancelSpy = vi.fn();
    const rvfcSpy = vi.fn((cb: () => void) => {
      frameCb = cb;
      return 42;
    });

    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      value: rvfcSpy,
      configurable: true,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', {
      value: cancelSpy,
      configurable: true,
    });

    try {
      const { container, unmount } = render(<Mascot state="idle" />);
      const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement;

      Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(video, 'videoWidth', { value: 512, configurable: true });
      Object.defineProperty(video, 'videoHeight', { value: 512, configurable: true });

      expect(rvfcSpy).toHaveBeenCalled();
      expect(frameCb).toBeTruthy();

      act(() => {
        frameCb?.();
      });

      expect(clearRect).toHaveBeenCalledWith(0, 0, 512, 512);
      expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 512, 512);

      unmount();
      expect(cancelSpy).toHaveBeenCalledWith(42);
    } finally {
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback;
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).cancelVideoFrameCallback;
    }
  });

  it('applies soft lighten + wide radial mask fallback on canvas when browser selects opaque .mp4 track', () => {
    const { container } = render(<Mascot state="idle" />);
    const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement;
    const canvas = container.querySelector('canvas[data-mascot="canvas"]') as HTMLCanvasElement;

    Object.defineProperty(video, 'currentSrc', {
      value: 'https://axon.example.com/mascot/axo-loop.mp4?v=5',
      configurable: true,
    });
    fireEvent.loadedMetadata(video);

    expect(video.getAttribute('data-mascot-mp4-fallback')).toBe('true');
    expect(canvas.getAttribute('data-mascot-mp4-fallback')).toBe('true');
    expect(canvas.style.mixBlendMode).toBe('lighten');
  });

  it('falls back to static v5 RGBA WebP poster when reducedMotion store preference is enabled', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<Mascot state="idle" />);

    expect(container.querySelector('video[data-mascot="video"]')).toBeNull();
    expect(container.querySelector('canvas[data-mascot="canvas"]')).toBeNull();
    const img = container.querySelector('img[data-mascot="poster"]') as HTMLImageElement | null;
    expect(img).toBeTruthy();
    expect(img!.getAttribute('src')).toBe('/mascot/axo-poster.webp?v=5');
    expect(img!.getAttribute('aria-hidden')).toBe('true');
    expect(img!.style.maskImage).toBe('');
  });

  it('falls back to static v5 WebP poster when video errors out', () => {
    const { container } = render(<Mascot state="idle" />);
    const video = container.querySelector('video[data-mascot="video"]')!;
    fireEvent.error(video);

    expect(container.querySelector('video[data-mascot="video"]')).toBeNull();
    expect(container.querySelector('canvas[data-mascot="canvas"]')).toBeNull();
    const img = container.querySelector('img[data-mascot="poster"]') as HTMLImageElement | null;
    expect(img).toBeTruthy();
    expect(img!.getAttribute('src')).toBe('/mascot/axo-poster.webp?v=5');
  });

  it('renders floating Z indicators only for sleeping state', () => {
    const { container: sleepingContainer } = render(<Mascot state="sleeping" />);
    expect(sleepingContainer.querySelector('[data-mascot="z-container"]')).toBeTruthy();

    for (const state of ['idle', 'excited', 'lonely'] as const) {
      const { container } = render(<Mascot state={state} />);
      expect(container.querySelector('[data-mascot="z-container"]')).toBeFalsy();
    }
  });

  it('renders clean stage with shadow, aura, and rim spotlight without spinning CSS orbit rings', () => {
    const { container } = render(<Mascot state="idle" />);
    expect(container.querySelector('[data-mascot="shadow"]')).toBeTruthy();
    expect(container.querySelector('[data-mascot="aura"]')).toBeTruthy();
    expect(container.querySelector('[data-mascot="rim-spotlight"]')).toBeTruthy();

    const stage = container.querySelector('[data-mascot="stage"]') as HTMLElement;
    expect(stage.style.transformStyle).toBe('preserve-3d');
    expect(container.querySelector('[data-mascot="orbit-back"]')).toBeNull();
    expect(container.querySelector('[data-mascot="orbit-front"]')).toBeNull();
  });

  it('reflects formMood via data-mascot-focus and applies subtle posture and aura reactions', () => {
    const { container, rerender } = render(<Mascot state="idle" formMood="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    const stage = container.querySelector('[data-mascot="stage"]') as HTMLElement;
    const canvas = container.querySelector('canvas[data-mascot="canvas"]') as HTMLCanvasElement;

    expect(wrapper.getAttribute('data-mascot-focus')).toBe('idle');
    expect(stage.style.transform).toContain('rotateX(0deg) rotateY(0deg)');

    rerender(<Mascot state="idle" formMood="watching" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('watching');
    expect(stage.style.transform).toContain('rotateY(-7deg)');
    expect(stage.style.transform).toContain('scale3d(1.02, 1.02, 1)');

    rerender(<Mascot state="idle" formMood="privacy" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('privacy');
    expect(stage.style.transform).toContain('rotateY(15deg)');
    expect(stage.style.transform).toContain('scale3d(0.96, 0.96, 1)');
    expect(canvas.style.filter).toContain('brightness(0.88)');

    rerender(<Mascot state="idle" formMood="success" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('success');
    expect(stage.style.transform).toContain('scale3d(1.04, 1.04, 1)');
    expect(canvas.style.filter).toContain('brightness(1.08)');
  });

  it('applies custom className replacing default w-32 h-32', () => {
    const { container } = render(<Mascot state="idle" className="w-48 h-48" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('w-48');
    expect(wrapper.className).toContain('h-48');
    expect(wrapper.className).not.toContain('w-32');
  });

  it('uses default w-32 h-32 when no className is provided', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('w-32');
    expect(wrapper.className).toContain('h-32');
  });

  it('applies vivid 3D mouse parallax (±18deg Y / ±12deg X / ±16px) and rim spotlight on local pointer move', () => {
    const { container } = render(<Mascot state="idle" interactive />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerMove(wrapper, { clientX: 200, clientY: 0 });
    const stage = container.querySelector('[data-mascot="stage"]') as HTMLElement;
    const rim = container.querySelector('[data-mascot="rim-spotlight"]') as HTMLElement;
    expect(stage.style.transform).toContain('perspective(700px)');
    expect(stage.style.transform).toContain('rotateX(12deg)');
    expect(stage.style.transform).toContain('rotateY(18deg)');
    expect(stage.style.transform).toContain('translate3d(16px, -16px, 0)');
    expect(Number(rim.style.opacity)).toBeGreaterThan(0);

    fireEvent.pointerLeave(wrapper);
    expect(stage.style.transform).toContain('rotateX(0deg) rotateY(0deg)');
    expect(Number(rim.style.opacity)).toBe(0);
  });

  it('tracks external page-wide pointerNorm (±18deg Y / ±12deg X) and resets when pointerNorm is null', () => {
    const { container, rerender } = render(
      <Mascot state="idle" interactive pointerNorm={{ x: 1, y: -1 }} />,
    );
    const stage = container.querySelector('[data-mascot="stage"]') as HTMLElement;
    expect(stage.style.transform).toContain('perspective(700px)');
    expect(stage.style.transform).toContain('rotateX(12deg)');
    expect(stage.style.transform).toContain('rotateY(18deg)');
    expect(stage.style.transform).toContain('translate3d(16px, -16px, 0)');

    rerender(<Mascot state="idle" interactive pointerNorm={null} />);
    expect(stage.style.transform).toContain('rotateX(0deg) rotateY(0deg)');
  });

  it('supports click-and-drag 3D orbit up to ±36deg Y / ±26deg X, elastic release, and single non-duplicated pulse', () => {
    vi.useFakeTimers();
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive onPulse={onPulse} />);
    const wrapper = container.firstElementChild as HTMLElement;
    const stage = container.querySelector('[data-mascot="stage"]') as HTMLElement;

    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    expect(wrapper.getAttribute('data-mascot-dragging')).toBe('false');

    fireEvent.pointerDown(wrapper, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    expect(wrapper.getAttribute('data-mascot-dragging')).toBe('true');

    // Drag full span to right (+150) and top (-150)
    fireEvent.pointerMove(wrapper, { pointerId: 1, clientX: 250, clientY: -50 });
    expect(stage.style.transform).toContain('rotateX(26deg)');
    expect(stage.style.transform).toContain('rotateY(36deg)');
    expect(stage.style.transition).toBe('none');

    // Release emits pulse once and springs back elastically
    fireEvent.pointerUp(wrapper, { pointerId: 1, clientX: 250, clientY: -50 });
    expect(wrapper.getAttribute('data-mascot-dragging')).toBe('false');
    expect(stage.style.transform).toContain('rotateX(0deg) rotateY(0deg)');
    expect(stage.style.transition).toContain('cubic-bezier(0.34, 1.56, 0.64, 1)');
    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'click' });

    // Immediate browser-synthesized click right after drag release must NOT duplicate pulse
    fireEvent.click(wrapper);
    expect(onPulse).toHaveBeenCalledTimes(1);

    // Subsequent genuine click works normally
    act(() => {
      vi.advanceTimersByTime(60);
    });
    fireEvent.click(wrapper);
    expect(onPulse).toHaveBeenCalledTimes(2);
  });

  it('triggers click joy-burst (bounce, double pulse rings, 8 sparks, playbackRate 1.65x boost, and onPulse)', () => {
    vi.useFakeTimers();
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive onPulse={onPulse} />);
    const wrapper = container.firstElementChild as HTMLElement;
    const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement;
    expect(wrapper.getAttribute('role')).toBe('presentation');

    fireEvent.click(wrapper);

    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'click' });
    expect(video.playbackRate).toBe(1.65);

    const bounceEl = container.querySelector('[data-mascot="bounce"]') as HTMLElement;
    expect(bounceEl.className).toContain('mascot-click-bounce');

    const ringEl = container.querySelector('[data-mascot="pulse-ring"]') as HTMLElement | null;
    const echoRingEl = container.querySelector('[data-mascot="pulse-ring-echo"]') as HTMLElement | null;
    const sparks = container.querySelectorAll('[data-mascot="spark-mote"]');
    expect(ringEl).toBeTruthy();
    expect(echoRingEl).toBeTruthy();
    expect(ringEl!.className).toContain('mascot-pulse-ring');
    expect(sparks.length).toBe(8);

    act(() => {
      vi.advanceTimersByTime(560);
    });
    expect(bounceEl.className).not.toContain('mascot-click-bounce');
    expect(video.playbackRate).toBe(1.65);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(video.playbackRate).toBe(1);
    expect(container.querySelector('[data-mascot="pulse-ring"]')).toBeNull();
    expect(container.querySelectorAll('[data-mascot="spark-mote"]').length).toBe(0);
  });

  it('does not trigger onPulse on click when interactive is false', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive={false} onPulse={onPulse} />);
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onPulse).not.toHaveBeenCalled();
  });

  it('emits onPulse({ source: "beat" }) once per video loop at currentTime >= 3.73 and resets below 1.0', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" onPulse={onPulse} />);
    const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement;

    Object.defineProperty(video, 'currentTime', { value: 3.2, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    expect(onPulse).not.toHaveBeenCalled();

    video.currentTime = 3.73;
    fireEvent.timeUpdate(video);
    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'beat' });

    // Further updates within the same loop do not re-trigger
    video.currentTime = 4.5;
    fireEvent.timeUpdate(video);
    expect(onPulse).toHaveBeenCalledTimes(1);

    // Loop wraps below 1.0 -> latch resets -> next crossing of 3.73 fires again
    video.currentTime = 0.2;
    fireEvent.timeUpdate(video);
    video.currentTime = 3.8;
    fireEvent.timeUpdate(video);
    expect(onPulse).toHaveBeenCalledTimes(2);
    expect(onPulse).toHaveBeenLastCalledWith({ source: 'beat' });
  });

  it('renders and unmounts cleanly across all states in jsdom', () => {
    for (const state of ['idle', 'sleeping', 'excited', 'lonely'] as const) {
      const { unmount } = render(<Mascot state={state} />);
      unmount();
    }
  });

  it('exposes WebGL 360 telemetry attributes on Mascot3DCanvas and cleanly invokes onFallback when WebGL is unavailable in jsdom', () => {
    const onFallback = vi.fn();
    const { container } = render(<Mascot3DCanvas state="idle" interactive onFallback={onFallback} />);

    const engineRoot = container.querySelector('[data-mascot-engine="webgl3d"]') as HTMLElement | null;
    expect(engineRoot).toBeTruthy();
    expect(engineRoot!.getAttribute('data-mascot-yaw')).toBe('0');
    expect(engineRoot!.getAttribute('data-mascot-pitch')).toBe('0');
    expect(engineRoot!.getAttribute('data-mascot-dragging')).toBe('false');
    expect(engineRoot!.getAttribute('data-mascot-interacted')).toBe('false');
    expect(onFallback).toHaveBeenCalledTimes(1);
  });
});
