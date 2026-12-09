import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { SynapticField, type SynapticFieldMood } from './SynapticField';
import { useMotionStore } from '../../stores/motionStore';

function createMockCanvasContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
}

describe('SynapticField', () => {
  const originalUserAgent = navigator.userAgent;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    useMotionStore.setState({ reducedMotion: false });
  });

  afterEach(() => {
    cleanup();
    useMotionStore.setState({ reducedMotion: false });
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
    Object.defineProperty(window, 'matchMedia', {
      value: originalMatchMedia,
      writable: true,
      configurable: true,
    });
    globalThis.ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  it('renders clean static SVG fallback and mood-reactive aurora in jsdom', () => {
    const { container } = render(<SynapticField variant="lounge" mood="voice" />);
    const root = container.firstElementChild as HTMLElement;

    expect(root.getAttribute('aria-hidden')).toBe('true');
    expect(root.getAttribute('data-synaptic-field')).toBe('lounge');
    expect(root.getAttribute('data-synaptic-mood')).toBe('voice');
    expect(container.querySelector('[data-synaptic-aurora="true"]')).toBeTruthy();
    expect(container.querySelector('svg[data-synaptic-fallback="true"]')).toBeTruthy();
    expect(container.querySelector('canvas[data-synaptic-canvas="true"]')).toBeNull();
  });

  it('applies opposite-cursor counter-parallax on the aurora layer when motion is enabled', () => {
    const { container, rerender } = render(
      <SynapticField variant="lounge" pointer={{ x: 1, y: -0.5 }} />,
    );
    const aurora = container.querySelector('[data-synaptic-aurora="true"]') as HTMLElement;
    expect(aurora.style.transform).toContain('translate3d(-26.0px, 11.0px, 0)');

    act(() => {
      useMotionStore.setState({ reducedMotion: true });
    });
    rerender(<SynapticField variant="lounge" pointer={{ x: 1, y: -0.5 }} />);
    expect(aurora.style.transform).toContain('translate3d(0px, 0px, 0)');
  });

  it('supports all mood presets and updates data-synaptic-mood', () => {
    const moods: SynapticFieldMood[] = ['default', 'add', 'voice', 'watch', 'calm', 'excited'];
    const { container, rerender } = render(<SynapticField variant="lounge" mood="default" />);

    for (const mood of moods) {
      rerender(<SynapticField variant="lounge" mood={mood} />);
      expect((container.firstElementChild as HTMLElement).getAttribute('data-synaptic-mood')).toBe(mood);
    }
  });

  it('falls back to static SVG when prefers-reduced-motion: reduce matches even in browser UA', () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/130.0.0.0',
      configurable: true,
    });
    Object.defineProperty(window, 'matchMedia', {
      value: vi.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
      writable: true,
      configurable: true,
    });

    const { container } = render(<SynapticField variant="auth" />);
    expect(container.querySelector('svg[data-synaptic-fallback="true"]')).toBeTruthy();
    expect(container.querySelector('canvas[data-synaptic-canvas="true"]')).toBeNull();
  });

  it('runs interactive 60fps canvas loop in browser environment, handles pulses, pauses on document.hidden, and cleans up on unmount', () => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/130.0.0.0',
      configurable: true,
    });

    const mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx);

    const observe = vi.fn();
    const disconnect = vi.fn();
    globalThis.ResizeObserver = class MockResizeObserver {
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;

    let nextRafId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const requestRafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id);
    });

    const { container, rerender, unmount } = render(
      <SynapticField
        variant="auth"
        mood="default"
        pointer={{ x: 0.25, y: -0.25 }}
        pulse={{ id: 0 }}
      />,
    );

    expect(container.querySelector('canvas[data-synaptic-canvas="true"]')).toBeTruthy();
    expect(container.querySelector('svg[data-synaptic-fallback="true"]')).toBeNull();
    expect(observe).toHaveBeenCalledTimes(1);
    expect(requestRafSpy).toHaveBeenCalledTimes(1);

    // Trigger a shockwave pulse and step an animation frame
    rerender(
      <SynapticField
        variant="auth"
        mood="watch"
        pointer={{ x: 0.4, y: 0.1 }}
        pulse={{ id: 1, x: 0.68, y: 0.38 }}
      />,
    );

    const firstId = Array.from(rafCallbacks.keys())[0]!;
    const firstCb = rafCallbacks.get(firstId)!;
    rafCallbacks.delete(firstId);
    firstCb(performance.now() + 16);

    expect(mockCtx.clearRect).toHaveBeenCalled();
    expect(mockCtx.stroke).toHaveBeenCalled();
    expect(mockCtx.fill).toHaveBeenCalled();

    // Pause when tab becomes hidden
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(cancelRafSpy).toHaveBeenCalled();
    const rafCountWhileHidden = requestRafSpy.mock.calls.length;

    // Resume when tab becomes visible again
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(requestRafSpy.mock.calls.length).toBeGreaterThan(rafCountWhileHidden);

    // Cleanup rAF + ResizeObserver on unmount
    const pendingBeforeUnmount = rafCallbacks.size;
    expect(pendingBeforeUnmount).toBeGreaterThan(0);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(rafCallbacks.size).toBe(0);
  });
});
