import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import {
  SynapticField,
  SYNAPTIC_COMET_TRAIL_LENGTH,
  SYNAPTIC_MAGNETIC_TETHER_COUNT,
  SYNAPTIC_RADIAL_BURST_COUNT,
  SYNAPTIC_STAR_DUST_COUNT,
  type SynapticFieldMood,
} from './SynapticField';
import { useMotionStore } from '../../stores/motionStore';

function createMockCanvasContext() {
  const gradientStops: Array<[number, string]> = [];
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({
      addColorStop: vi.fn((offset: number, color: string) => {
        gradientStops.push([offset, color]);
      }),
    })),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    stroke: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    spies: ctx,
    gradientStops,
  };
}

function setupBrowserCanvasMocks() {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/130.0.0.0',
    configurable: true,
  });

  const { ctx, spies, gradientStops } = createMockCanvasContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200,
    height: 800,
    top: 0,
    left: 0,
    right: 1200,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });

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

  const stepFrame = (timestamp: number) => {
    const entry = rafCallbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
    if (!entry) return false;
    const [id, cb] = entry;
    rafCallbacks.delete(id);
    cb(timestamp);
    return true;
  };

  return {
    spies,
    gradientStops,
    observe,
    disconnect,
    rafCallbacks,
    requestRafSpy,
    cancelRafSpy,
    stepFrame,
  };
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

  it('exports expected neural universe density constants', () => {
    expect(SYNAPTIC_STAR_DUST_COUNT).toBe(70);
    expect(SYNAPTIC_MAGNETIC_TETHER_COUNT).toBe(6);
    expect(SYNAPTIC_RADIAL_BURST_COUNT).toBe(14);
    expect(SYNAPTIC_COMET_TRAIL_LENGTH).toBe(14);
  });

  it('renders clean static SVG fallback, multi-lobe nebula, and vortex/target attributes in jsdom', () => {
    const { container, rerender } = render(<SynapticField variant="lounge" mood="voice" />);
    const root = container.firstElementChild as HTMLElement;

    expect(root.getAttribute('aria-hidden')).toBe('true');
    expect(root.getAttribute('data-synaptic-field')).toBe('lounge');
    expect(root.getAttribute('data-synaptic-mood')).toBe('voice');
    expect(root.getAttribute('data-synaptic-target')).toBe('none');
    expect(root.getAttribute('data-synaptic-vortex')).toBe('idle');

    const aurora = container.querySelector('[data-synaptic-aurora="true"]') as HTMLElement;
    expect(aurora).toBeTruthy();
    // Multi-lobe cosmic nebula covers top-left, center, bottom-right & corner washes
    expect((aurora.style.backgroundImage.match(/radial-gradient/g) ?? []).length).toBeGreaterThanOrEqual(3);

    expect(container.querySelector('svg[data-synaptic-fallback="true"]')).toBeTruthy();
    expect(container.querySelector('canvas[data-synaptic-canvas="true"]')).toBeNull();

    rerender(<SynapticField variant="lounge" mood="voice" pointerDown />);
    expect(root.getAttribute('data-synaptic-vortex')).toBe('active');
  });

  it('applies opposite-cursor 3D counter-parallax on Layer 1 nebula and resets under reducedMotion', () => {
    const { container, rerender } = render(
      <SynapticField variant="lounge" pointer={{ x: 1, y: -0.5 }} />,
    );
    const aurora = container.querySelector('[data-synaptic-aurora="true"]') as HTMLElement;
    expect(aurora.style.transform).toContain('translate3d(-26.0px, 11.0px, 0)');

    rerender(<SynapticField variant="lounge" pointer={{ x: 1, y: -0.5 }} pointerDown />);
    expect(aurora.style.transform).toContain('scale3d(1.03, 1.03, 1)');

    act(() => {
      useMotionStore.setState({ reducedMotion: true });
    });
    rerender(<SynapticField variant="lounge" pointer={{ x: 1, y: -0.5 }} pointerDown />);
    expect(aurora.style.transform).toContain('translate3d(0px, 0px, 0)');
  });

  it('supports all mood presets and updates data-synaptic-mood and data-synaptic-target', () => {
    const moods: SynapticFieldMood[] = ['default', 'add', 'voice', 'watch', 'calm', 'excited'];
    const { container, rerender } = render(<SynapticField variant="lounge" mood="default" />);

    for (const mood of moods) {
      rerender(
        <SynapticField
          variant="lounge"
          mood={mood}
          targetPoint={mood === 'voice' ? { x: 0.5, y: 0.78 } : null}
        />,
      );
      const root = container.firstElementChild as HTMLElement;
      expect(root.getAttribute('data-synaptic-mood')).toBe(mood);
      expect(root.getAttribute('data-synaptic-target')).toBe(mood === 'voice' ? 'active' : 'none');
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

    const { container } = render(
      <SynapticField variant="auth" targetPoint={{ x: 0.5, y: 0.75 }} brandSurgeId={2} pointerDown />,
    );
    expect(container.querySelector('svg[data-synaptic-fallback="true"]')).toBeTruthy();
    expect(container.querySelector('canvas[data-synaptic-canvas="true"]')).toBeNull();
  });

  it('renders 70 4-plane stars, 3D orbital rings/horizon, expanded spotlight, 6 magnetic Bezier tethers, comet trail, and 4 fireflies', () => {
    const mocks = setupBrowserCanvasMocks();
    const { rerender, unmount } = render(
      <SynapticField
        variant="lounge"
        mood="default"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={null}
      />,
    );

    // Baseline idle frame: 70 stars (+ bokeh halos) + 48 lounge nodes + 3 nebula clouds + 9 horizon Bezier curves
    let t = performance.now() + 20;
    mocks.stepFrame(t);
    const idleHorizonCurves = mocks.spies.quadraticCurveTo.mock.calls.length;
    const idleArcs = mocks.spies.arc.mock.calls.length;
    const idleStrokes = mocks.spies.stroke.mock.calls.length;
    expect(idleHorizonCurves).toBe(9);
    // 70 stars + bokeh second pass (~11) + 48 nodes + 9 edge sparks + 3 nebula clouds >= 130 arcs
    expect(idleArcs).toBeGreaterThanOrEqual(70 + 48);

    // Move pointer over multiple frames to populate the 14-point comet trail and engage 6 magnetic tethers + 4 fireflies
    for (let i = 0; i < 16; i++) {
      const x = -0.35 + i * 0.05;
      const y = -0.2 + i * 0.03;
      rerender(
        <SynapticField
          variant="lounge"
          mood="default"
          anchor={{ x: 0.5, y: 0.34 }}
          pointer={{ x, y }}
        />,
      );
      t += 20;
      mocks.spies.quadraticCurveTo.mockClear();
      mocks.spies.stroke.mockClear();
      mocks.spies.createRadialGradient.mockClear();
      mocks.gradientStops.length = 0;
      mocks.stepFrame(t);
    }

    // Expanded spotlight (3 nebula lobes + 1 spotlight gradient = 4) with 0 and 0.42 stops
    expect(mocks.spies.createRadialGradient.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(mocks.gradientStops.some(([offset]) => offset === 0)).toBe(true);
    expect(mocks.gradientStops.some(([offset]) => offset === 0.42)).toBe(true);

    // 9 horizon curves + 6 magnetic node tethers + 2 cursor->anchor filament strokes = 17 curves
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(9 + 6 + 2);
    // Additional strokes include 13 comet segments + 4 firefly wakes + 4 cursor->anchor packets + 6 tethers + 2 filament strands
    expect(mocks.spies.stroke.mock.calls.length).toBeGreaterThanOrEqual(idleStrokes + 25);

    unmount();
  });

  it('activates gravitational vortex while pointerDown is true and fires a 14-spark radial burst on release', () => {
    const mocks = setupBrowserCanvasMocks();
    const { rerender, unmount } = render(
      <SynapticField
        variant="lounge"
        mood="default"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={{ x: 0.2, y: 0.15 }}
        pointerDown={false}
      />,
    );

    let t = performance.now();
    for (let i = 0; i < 6; i++) {
      t += 24;
      mocks.stepFrame(t);
    }

    // Engage hold-click gravitational vortex
    rerender(
      <SynapticField
        variant="lounge"
        mood="default"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={{ x: 0.2, y: 0.15 }}
        pointerDown
      />,
    );

    mocks.spies.createRadialGradient.mockClear();
    t += 32;
    mocks.stepFrame(t);
    // 3 nebula lobes + 1 cursor spotlight + 1 pulsing vortex core halo = 5 radial gradients
    expect(mocks.spies.createRadialGradient.mock.calls.length).toBe(5);

    // Release hold -> triggers dual shockwaves + 14 curved radial sparks!
    rerender(
      <SynapticField
        variant="lounge"
        mood="default"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={{ x: 0.2, y: 0.15 }}
        pointerDown={false}
      />,
    );

    mocks.spies.quadraticCurveTo.mockClear();
    mocks.stepFrame(performance.now() + 120);
    // 9 horizon + 6 tethers + 2 cursor->anchor + 14 radial burst sparks = 31 curves
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(9 + 6 + 2 + 14);

    unmount();
  });

  it('draws curved anchor <-> targetPoint energy conduit while targetPoint is active', () => {
    const mocks = setupBrowserCanvasMocks();
    const { rerender, unmount } = render(
      <SynapticField
        variant="lounge"
        mood="default"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={null}
        targetPoint={null}
      />,
    );

    let t = performance.now() + 16;
    mocks.stepFrame(t);
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(9);

    rerender(
      <SynapticField
        variant="lounge"
        mood="voice"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={null}
        targetPoint={{ x: 0.62, y: 0.78 }}
      />,
    );

    mocks.spies.quadraticCurveTo.mockClear();
    mocks.spies.createRadialGradient.mockClear();
    t += 32;
    mocks.stepFrame(t);

    // 9 horizon curves + 2 conduit Bezier curves (outer halo + crisp core)
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(11);
    // 3 nebula lobes + 1 target button glow pool
    expect(mocks.spies.createRadialGradient.mock.calls.length).toBe(4);

    unmount();
  });

  it('spawns 14 curved radial sparks on pulse.id and triple rings + geometric hex brand flash on brandSurgeId', () => {
    const mocks = setupBrowserCanvasMocks();
    const { rerender, unmount } = render(
      <SynapticField
        variant="lounge"
        mood="default"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={null}
        pulse={{ id: 0 }}
        brandSurgeId={0}
      />,
    );

    mocks.stepFrame(performance.now() + 16);
    const baselineStrokes = mocks.spies.stroke.mock.calls.length;
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(9);

    // 1. pulse.id increment -> 14 curved radial sparks + dual shockwaves
    rerender(
      <SynapticField
        variant="lounge"
        mood="add"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={null}
        pulse={{ id: 1, x: 0.5, y: 0.34 }}
        brandSurgeId={0}
      />,
    );
    mocks.spies.quadraticCurveTo.mockClear();
    mocks.stepFrame(performance.now() + 120);
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(9 + 14);

    // 2. brandSurgeId increment -> another 14 curved radial sparks + 3 harmonic rings + geometric hex flash (outer/inner hex + 6 spokes + soma ring)
    rerender(
      <SynapticField
        variant="lounge"
        mood="watch"
        anchor={{ x: 0.5, y: 0.34 }}
        pointer={null}
        pulse={{ id: 1, x: 0.5, y: 0.34 }}
        brandSurgeId={1}
      />,
    );
    mocks.spies.quadraticCurveTo.mockClear();
    mocks.spies.stroke.mockClear();
    mocks.stepFrame(performance.now() + 120);
    expect(mocks.spies.quadraticCurveTo.mock.calls.length).toBe(9 + 28);
    // 28 spark curves + 2 dual waves + 3 brand triple waves + 9 geometric brand flash strokes
    expect(mocks.spies.stroke.mock.calls.length).toBeGreaterThanOrEqual(baselineStrokes + 40);

    unmount();
  });

  it('pauses on document.hidden, resumes when visible, and cleans up rAF + ResizeObserver on unmount (zero leaks)', () => {
    const mocks = setupBrowserCanvasMocks();
    const { container, unmount } = render(
      <SynapticField
        variant="auth"
        mood="default"
        pointer={{ x: 0.25, y: -0.25 }}
        pulse={{ id: 0 }}
      />,
    );

    expect(container.querySelector('canvas[data-synaptic-canvas="true"]')).toBeTruthy();
    expect(container.querySelector('svg[data-synaptic-fallback="true"]')).toBeNull();
    expect(mocks.observe).toHaveBeenCalledTimes(1);
    expect(mocks.requestRafSpy).toHaveBeenCalledTimes(1);

    mocks.stepFrame(performance.now() + 16);
    expect(mocks.spies.clearRect).toHaveBeenCalled();
    // 56 auth nodes + 70 stars rendered cleanly
    expect(mocks.spies.arc.mock.calls.length).toBeGreaterThanOrEqual(70 + 56);

    // Pause when tab becomes hidden
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.cancelRafSpy).toHaveBeenCalled();
    const rafCountWhileHidden = mocks.requestRafSpy.mock.calls.length;

    // Resume when tab becomes visible again
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.requestRafSpy.mock.calls.length).toBeGreaterThan(rafCountWhileHidden);

    // Cleanup rAF + ResizeObserver on unmount
    expect(mocks.rafCallbacks.size).toBeGreaterThan(0);
    unmount();
    expect(mocks.disconnect).toHaveBeenCalledTimes(1);
    expect(mocks.rafCallbacks.size).toBe(0);
  });
});
