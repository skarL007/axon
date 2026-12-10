// packages/web/src/components/ui/__tests__/Mascot.test.tsx
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Mascot, MASCOT_PALETTES } from '../Mascot';
import { useMotionStore } from '../../../stores/motionStore';

describe('Mascot (Axo Cursor-Rig v8 — zero-bug canvas engine)', () => {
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

  it('renders cursor-rig 512x512 canvas with zero <video>, zero aura/rim blobs, and zero flat CSS 3D warp', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;

    expect(wrapper.getAttribute('role')).toBe('presentation');
    expect(wrapper.getAttribute('data-mascot-engine')).toBe('cursor-rig');
    expect(wrapper.getAttribute('data-mascot-state')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('3');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('idle');

    // Bug fixes verified in DOM: no offscreen <video>, no aura/rim circles, no flat perspective stage
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('[data-mascot="aura"]')).toBeNull();
    expect(container.querySelector('[data-mascot="rim-spotlight"]')).toBeNull();
    expect(container.querySelector('[data-mascot="stage"]')).toBeNull();
    expect(container.querySelector('.mascot-float')).toBeNull();

    // Subtle ground shadow + crisp 512x512 canvas remain
    expect(container.querySelector('[data-mascot="shadow"]')).toBeTruthy();
    const canvas = container.querySelector('canvas[data-mascot="canvas"]') as HTMLCanvasElement | null;
    expect(canvas).toBeTruthy();
    expect(canvas!.width).toBe(512);
    expect(canvas!.height).toBe(512);
    expect(canvas!.getAttribute('aria-hidden')).toBe('true');
  });

  it('falls back to static v5 RGBA WebP poster when reducedMotion store preference is enabled', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<Mascot state="idle" />);

    expect(container.querySelector('canvas[data-mascot="canvas"]')).toBeNull();
    expect(container.querySelector('video')).toBeNull();
    const img = container.querySelector('img[data-mascot="poster"]') as HTMLImageElement | null;
    expect(img).toBeTruthy();
    expect(img!.getAttribute('src')).toBe('/mascot/axo-poster.webp?v=5');
    expect(img!.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders floating Z indicators and blink clip for sleeping state only', () => {
    const { container: sleepingContainer } = render(<Mascot state="sleeping" />);
    const sleepWrapper = sleepingContainer.firstElementChild as HTMLElement;
    expect(sleepingContainer.querySelector('[data-mascot="z-container"]')).toBeTruthy();
    expect(sleepWrapper.getAttribute('data-mascot-clip')).toBe('blink');

    for (const state of ['idle', 'excited', 'lonely'] as const) {
      const { container } = render(<Mascot state={state} />);
      expect(container.querySelector('[data-mascot="z-container"]')).toBeFalsy();
      expect((container.firstElementChild as HTMLElement).getAttribute('data-mascot-clip')).toBe('idle');
    }
  });

  it('applies custom className replacing default w-32 h-32', () => {
    const { container } = render(<Mascot state="idle" className="w-72 h-72" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('w-72');
    expect(wrapper.className).toContain('h-72');
    expect(wrapper.className).not.toContain('w-32');
  });

  it('uses default w-32 h-32 when no className is provided', () => {
    const { container } = render(<Mascot state="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('w-32');
    expect(wrapper.className).toContain('h-32');
  });

  it('tracks global window pointermove directly via DOM telemetry with ZERO React re-renders', () => {
    let renderCount = 0;
    function SpyHost() {
      renderCount += 1;
      return <Mascot state="idle" interactive />;
    }

    const { container } = render(<SpyHost />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 400,
      top: 300,
      width: 200,
      height: 200,
      right: 600,
      bottom: 500,
      x: 400,
      y: 300,
      toJSON: () => ({}),
    });

    const initialRenders = renderCount;
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('3');

    // Move cursor far right & top
    fireEvent(window, new MouseEvent('pointermove', { clientX: 1200, clientY: 0 }));
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);
    expect(Number(wrapper.getAttribute('data-mascot-pose-row'))).toBeLessThanOrEqual(1);

    // Move cursor far left & bottom
    fireEvent(window, new MouseEvent('pointermove', { clientX: 0, clientY: 900 }));
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeLessThanOrEqual(1);
    expect(Number(wrapper.getAttribute('data-mascot-pose-row'))).toBeGreaterThanOrEqual(5);

    // Zero React re-renders triggered by pointermove
    expect(renderCount).toBe(initialRenders);
  });

  it('supports optional deterministic pointerNorm prop and resets to neutral (4,3) when null', () => {
    const { container, rerender } = render(
      <Mascot state="idle" interactive pointerNorm={{ x: 1, y: -1 }} />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('8');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('0');

    rerender(<Mascot state="idle" interactive pointerNorm={{ x: -1, y: 1 }} />);
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('0');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('6');

    rerender(<Mascot state="idle" interactive pointerNorm={null} />);
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-pose-row')).toBe('3');
  });

  it('reacts to formMood (watching looks left, privacy enters privacy clip, success triggers wave clip)', () => {
    const { container, rerender } = render(<Mascot state="idle" formMood="idle" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('idle');
    expect(wrapper.getAttribute('data-mascot-pose-col')).toBe('4');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('idle');

    rerender(<Mascot state="idle" formMood="watching" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('watching');
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeLessThan(3);

    rerender(<Mascot state="idle" formMood="privacy" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('privacy');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('privacy');

    rerender(<Mascot state="excited" formMood="success" />);
    expect(wrapper.getAttribute('data-mascot-focus')).toBe('success');
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('wave');
  });

  it('triggers wave clip and onPulse on click, while dragging (>= 6px) guides gaze without firing duplicate click', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive onPulse={onPulse} />);
    const wrapper = container.firstElementChild as HTMLElement;
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({
      left: 400,
      top: 300,
      width: 200,
      height: 200,
      right: 600,
      bottom: 500,
      x: 400,
      y: 300,
      toJSON: () => ({}),
    });

    // Direct click triggers wave & onPulse once
    fireEvent.click(wrapper);
    expect(onPulse).toHaveBeenCalledTimes(1);
    expect(onPulse).toHaveBeenCalledWith({ source: 'click' });
    expect(wrapper.getAttribute('data-mascot-clip')).toBe('wave');

    // Drag gesture >= 6px guides gaze without triggering onPulse (including follow-up synthesized click)
    onPulse.mockClear();
    fireEvent.pointerDown(wrapper, { pointerId: 1, button: 0, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(wrapper, { pointerId: 1, clientX: 1100, clientY: 50 });
    expect(Number(wrapper.getAttribute('data-mascot-pose-col'))).toBeGreaterThanOrEqual(7);
    fireEvent.pointerUp(wrapper, { pointerId: 1, clientX: 1100, clientY: 50 });
    fireEvent.click(wrapper);
    expect(onPulse).not.toHaveBeenCalled();
  });

  it('does not trigger onPulse on click when interactive is false', () => {
    const onPulse = vi.fn();
    const { container } = render(<Mascot state="idle" interactive={false} onPulse={onPulse} />);
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onPulse).not.toHaveBeenCalled();
  });

  it('renders and unmounts cleanly across all states in jsdom', () => {
    for (const state of ['idle', 'sleeping', 'excited', 'lonely'] as const) {
      const { unmount } = render(<Mascot state={state} />);
      unmount();
    }
  });
});
