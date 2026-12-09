import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

  it('adds semantic neural classes and glow layers when animated={true}', () => {
    const { container } = render(<AxonMark height={28} animated />);
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg!.getAttribute('data-axon-animated')).toBe('true');
    expect(svg!.classList.contains('axon-mark-animated')).toBe(true);

    expect(container.querySelectorAll('.axon-dendrite-tip').length).toBe(5);
    expect(container.querySelectorAll('.axon-dendrite-path').length).toBe(5);
    expect(container.querySelector('.axon-soma')).toBeTruthy();
    expect(container.querySelector('.axon-myelin-1')).toBeTruthy();
    expect(container.querySelector('.axon-myelin-2')).toBeTruthy();
    expect(container.querySelectorAll('.axon-terminal-path').length).toBe(4);
    expect(container.querySelector('.axon-bouton-1')).toBeTruthy();
    expect(container.querySelector('.axon-bouton-2')).toBeTruthy();
    expect(container.querySelector('.axon-bouton-3')).toBeTruthy();
  });

  it('disables neural animation when reducedMotion is enabled in motionStore', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<AxonMark height={28} animated />);
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg!.getAttribute('data-axon-animated')).toBe('false');
    expect(svg!.classList.contains('axon-mark-animated')).toBe(false);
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
  });

  it('renders hero lockup with animated mark, shimmer wordmark, filament, and tagline', () => {
    const { container } = render(
      <AxonBrandLockup size="hero" tagline="Your private room" showFilament />,
    );

    const svg = container.querySelector('svg');
    expect(svg!.getAttribute('height')).toBe('28');
    expect(svg!.classList.contains('axon-mark-animated')).toBe(true);
    expect(screen.getByText('Axon')).toHaveClass('axon-wordmark-shimmer');
    expect(screen.getByText('Your private room')).toBeInTheDocument();
    expect(container.querySelector('[data-axon-filament="true"]')).toBeTruthy();
  });

  it('renders compact lockup without tagline and honors showFilament={false}', () => {
    const { container } = render(
      <AxonBrandLockup size="compact" tagline="Ignored in compact" showFilament={false} />,
    );

    const svg = container.querySelector('svg');
    expect(svg!.getAttribute('height')).toBe('18');
    expect(screen.getByText('Axon')).toBeInTheDocument();
    expect(screen.queryByText('Ignored in compact')).not.toBeInTheDocument();
    expect(container.querySelector('[data-axon-filament="true"]')).toBeNull();
  });

  it('respects reducedMotion by removing wordmark shimmer and mark animation', () => {
    useMotionStore.setState({ reducedMotion: true });
    const { container } = render(<AxonBrandLockup size="hero" />);

    expect(container.querySelector('svg')!.classList.contains('axon-mark-animated')).toBe(false);
    expect(screen.getByText('Axon')).not.toHaveClass('axon-wordmark-shimmer');
  });
});
