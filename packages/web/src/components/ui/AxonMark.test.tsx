import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AxonMark } from './AxonMark';
import { AxonBrandLockup } from './AxonBrandLockup';
import { useMotionStore } from '../../stores/motionStore';
import { setLanguage } from '../../i18n';

describe('AxonMark', () => {
  beforeEach(() => {
    useMotionStore.setState({ reducedMotion: false });
  });

  afterEach(() => {
    cleanup();
    useMotionStore.setState({ reducedMotion: false });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders static SVG by default with preserved aspect ratio and aria-hidden', () => {
    const { container } = render(<AxonMark height={24} />);
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg!.getAttribute('aria-hidden')).toBe('true');
    expect(svg!.getAttribute('height')).toBe('24');
    expect(svg!.getAttribute('width')).toBe(String(Math.round((24 * 236) / 156)));
    expect(svg!.getAttribute('data-axon-animated')).toBe('false');
    expect(svg!.classList.contains('axon-mark-animated')).toBe(false);
    expect(container.querySelector('.axon-soma')).toBeNull();
  });

  it('adds kinetic neural classes (dendrite flow, soma ring, myelin jump, bouton ripples) when animated={true}', () => {
    const { container } = render(<AxonMark height={28} animated />);
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg!.getAttribute('data-axon-animated')).toBe('true');
    expect(svg!.classList.contains('axon-mark-animated')).toBe(true);

    expect(container.querySelectorAll('.axon-dendrite-tip').length).toBe(5);
    expect(container.querySelectorAll('.axon-dendrite-path').length).toBe(5);
    expect(container.querySelectorAll('.axon-dendrite-flow').length).toBe(5);
    expect(container.querySelector('.axon-soma')).toBeTruthy();
    expect(container.querySelector('.axon-soma-ring')).toBeTruthy();
    expect(container.querySelector('.axon-myelin-1')).toBeTruthy();
    expect(container.querySelector('.axon-myelin-2')).toBeTruthy();
    expect(container.querySelectorAll('.axon-terminal-path').length).toBe(4);
    expect(container.querySelector('.axon-bouton-1')).toBeTruthy();
    expect(container.querySelector('.axon-bouton-2')).toBeTruthy();
    expect(container.querySelector('.axon-bouton-3')).toBeTruthy();
    expect(container.querySelectorAll('.axon-bouton-ripple').length).toBe(3);
  });

  it('triggers immediate neural overload (.axon-mark-surge) when surgeId increments and clears after timeout', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<AxonMark height={28} animated surgeId={0} />);
    const svg = container.querySelector('svg')!;
    expect(svg.classList.contains('axon-mark-surge')).toBe(false);

    rerender(<AxonMark height={28} animated surgeId={1} />);
    expect(svg.classList.contains('axon-mark-surge')).toBe(true);
    expect(svg.getAttribute('data-axon-surging')).toBe('true');
    expect(container.querySelector('[data-axon-surge="true"]')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(svg.classList.contains('axon-mark-surge')).toBe(false);
    expect(container.querySelector('[data-axon-surge="true"]')).toBeNull();
  });

  it('disables neural animation and surges when reducedMotion is enabled in motionStore', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container, rerender } = render(<AxonMark height={28} animated surgeId={0} />);
    rerender(<AxonMark height={28} animated surgeId={1} />);
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg!.getAttribute('data-axon-animated')).toBe('false');
    expect(svg!.classList.contains('axon-mark-animated')).toBe(false);
    expect(svg!.classList.contains('axon-mark-surge')).toBe(false);
    expect(container.querySelector('.axon-myelin-1')).toBeNull();
  });
});

describe('AxonBrandLockup', () => {
  beforeEach(async () => {
    useMotionStore.setState({ reducedMotion: false });
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    useMotionStore.setState({ reducedMotion: false });
    vi.useRealTimers();
  });

  it('renders hero lockup with Emblema Neural Axo image, shimmer wordmark, filament, and tagline', () => {
    const { container } = render(
      <AxonBrandLockup size="hero" tagline="Your private room" showFilament />,
    );

    const emblem = container.querySelector('img[data-axon-emblem="true"]') as HTMLImageElement | null;
    expect(emblem).toBeTruthy();
    expect(emblem!.getAttribute('src')).toBe('/brand/axon-emblem.webp?v=1');
    expect(emblem!.classList.contains('w-11')).toBe(true);
    expect(emblem!.classList.contains('axon-mark-animated')).toBe(true);
    expect(screen.getByText('Axon')).toHaveClass('axon-wordmark-shimmer');
    expect(screen.getByText('Your private room')).toBeInTheDocument();
    expect(container.querySelector('[data-axon-filament="true"]')).toBeTruthy();
  });

  it('fires onBrandPulse and kinetic surge classes on hover and click', () => {
    vi.useFakeTimers();
    const onBrandPulse = vi.fn();
    const { container } = render(
      <AxonBrandLockup size="hero" showFilament onBrandPulse={onBrandPulse} />,
    );

    const lockup = container.querySelector('[data-axon-lockup="hero"]') as HTMLElement;
    const emblem = container.querySelector('img[data-axon-emblem="true"]') as HTMLElement;
    fireEvent.mouseEnter(lockup);
    expect(onBrandPulse).toHaveBeenCalledTimes(1);
    expect(emblem.classList.contains('axon-mark-surge')).toBe(true);
    expect(screen.getByText('Axon')).toHaveClass('axon-wordmark-surge');
    expect(container.querySelector('[data-axon-filament="true"]')).toHaveClass('axon-brand-filament-surge');

    fireEvent.click(lockup);
    expect(onBrandPulse).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(lockup.getAttribute('data-axon-lockup-surging')).toBe('false');
  });

  it('renders compact lockup without tagline and honors showFilament={false}', () => {
    const { container } = render(
      <AxonBrandLockup size="compact" tagline="Ignored in compact" showFilament={false} />,
    );

    const emblem = container.querySelector('img[data-axon-emblem="true"]') as HTMLElement;
    expect(emblem.classList.contains('w-6')).toBe(true);
    expect(screen.getByText('Axon')).toBeInTheDocument();
    expect(screen.queryByText('Ignored in compact')).not.toBeInTheDocument();
    expect(container.querySelector('[data-axon-filament="true"]')).toBeNull();
  });

  it('respects reducedMotion by removing wordmark shimmer and emblem animation', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<AxonBrandLockup size="hero" />);

    expect(container.querySelector('img[data-axon-emblem="true"]')!.classList.contains('axon-mark-animated')).toBe(false);
    expect(screen.getByText('Axon')).not.toHaveClass('axon-wordmark-shimmer');
  });
});
