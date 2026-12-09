// packages/web/src/components/ui/__tests__/Mascot.test.tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Mascot, MASCOT_PALETTES } from '../Mascot';
import { useMotionStore } from '../../../stores/motionStore';

describe('Mascot (Axo 3D)', () => {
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

  it('renders presentation container with looping v3 WebM/MP4 video and poster by default', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('role')).toBe('presentation');
    expect(wrapper.getAttribute('data-mascot-state')).toBe('idle');

    const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement | null;
    expect(video).toBeTruthy();
    expect(video!.getAttribute('poster')).toBe('/mascot/axo-poster.webp?v=3');
    expect(video!.getAttribute('aria-hidden')).toBe('true');

    const sources = Array.from(video!.querySelectorAll('source'));
    expect(sources.map((s) => s.getAttribute('src'))).toEqual([
      '/mascot/axo-loop.webm?v=3',
      '/mascot/axo-loop.mp4?v=3',
    ]);
    expect(sources.map((s) => s.getAttribute('type'))).toEqual([
      'video/webm',
      'video/mp4',
    ]);
  });

  it('falls back to static v3 WebP poster when reducedMotion store preference is enabled', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<Mascot state="idle" />);

    expect(container.querySelector('video[data-mascot="video"]')).toBeNull();
    const img = container.querySelector('img[data-mascot="poster"]') as HTMLImageElement | null;
    expect(img).toBeTruthy();
    expect(img!.getAttribute('src')).toBe('/mascot/axo-poster.webp?v=3');
    expect(img!.getAttribute('aria-hidden')).toBe('true');
  });

  it('falls back to static v3 WebP poster when video errors out', () => {
    const { container } = render(<Mascot state="idle" />);
    const video = container.querySelector('video[data-mascot="video"]')!;
    fireEvent.error(video);

    expect(container.querySelector('video[data-mascot="video"]')).toBeNull();
    const img = container.querySelector('img[data-mascot="poster"]') as HTMLImageElement | null;
    expect(img).toBeTruthy();
    expect(img!.getAttribute('src')).toBe('/mascot/axo-poster.webp?v=3');
  });

  it('renders floating Z indicators only for sleeping state', () => {
    const { container: sleepingContainer } = render(<Mascot state="sleeping" />);
    expect(sleepingContainer.querySelector('[data-mascot="z-container"]')).toBeTruthy();

    for (const state of ['idle', 'excited', 'lonely'] as const) {
      const { container } = render(<Mascot state={state} />);
      expect(container.querySelector('[data-mascot="z-container"]')).toBeFalsy();
    }
  });

  it('renders ground shadow and radial aura', () => {
    const { container } = render(<Mascot state="idle" />);
    expect(container.querySelector('[data-mascot="shadow"]')).toBeTruthy();
    expect(container.querySelector('[data-mascot="aura"]')).toBeTruthy();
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

  it('applies 3D mouse parallax on local pointer move and resets on pointer leave', () => {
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
    expect(stage.style.transform).toContain('perspective(700px)');
    expect(stage.style.transform).toContain('rotateY(8.5deg)');

    fireEvent.pointerLeave(wrapper);
    expect(stage.style.transform).toContain('rotateX(0deg) rotateY(0deg)');
  });

  it('tracks external page-wide pointerNorm and resets when pointerNorm is null', () => {
    const { container, rerender } = render(
      <Mascot state="idle" interactive pointerNorm={{ x: 1, y: -1 }} />,
    );
    const stage = container.querySelector('[data-mascot="stage"]') as HTMLElement;
    expect(stage.style.transform).toContain('perspective(700px)');
    expect(stage.style.transform).toContain('rotateX(8.5deg)');
    expect(stage.style.transform).toContain('rotateY(8.5deg)');

    rerender(<Mascot state="idle" interactive pointerNorm={null} />);
    expect(stage.style.transform).toContain('rotateX(0deg) rotateY(0deg)');
  });

  it('triggers click bounce, pulse ring, and onPulse({ source: "click" }) on click while keeping role="presentation"', () => {
    vi.useFakeTimers();
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive onPulse={onPulse} />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('role')).toBe('presentation');

    fireEvent.click(wrapper);

    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'click' });

    const bounceEl = container.querySelector('[data-mascot="bounce"]') as HTMLElement;
    expect(bounceEl.className).toContain('mascot-click-bounce');

    const ringEl = container.querySelector('[data-mascot="pulse-ring"]') as HTMLElement | null;
    expect(ringEl).toBeTruthy();
    expect(ringEl!.className).toContain('mascot-pulse-ring');

    act(() => {
      vi.advanceTimersByTime(560);
    });
    expect(bounceEl.className).not.toContain('mascot-click-bounce');

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelector('[data-mascot="pulse-ring"]')).toBeNull();
  });

  it('does not trigger onPulse on click when interactive is false', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive={false} onPulse={onPulse} />);
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onPulse).not.toHaveBeenCalled();
  });

  it('emits onPulse({ source: "beat" }) once per video loop at currentTime >= 3.25 and resets below 1.0', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" onPulse={onPulse} />);
    const video = container.querySelector('video[data-mascot="video"]') as HTMLVideoElement;

    Object.defineProperty(video, 'currentTime', { value: 2.0, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    expect(onPulse).not.toHaveBeenCalled();

    video.currentTime = 3.25;
    fireEvent.timeUpdate(video);
    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'beat' });

    // Further updates within the same loop do not re-trigger
    video.currentTime = 4.4;
    fireEvent.timeUpdate(video);
    expect(onPulse).toHaveBeenCalledTimes(1);

    // Loop wraps below 1.0 -> latch resets -> next crossing of 3.25 fires again
    video.currentTime = 0.2;
    fireEvent.timeUpdate(video);
    video.currentTime = 3.3;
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
});
