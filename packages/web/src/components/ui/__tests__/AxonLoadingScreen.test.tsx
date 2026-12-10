import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLanguage } from '../../../i18n';
import { AxonLoadingScreen } from '../AxonLoadingScreen';

describe('AxonLoadingScreen (Variation C — Glass Capsule)', () => {
  beforeEach(async () => {
    await setLanguage('pt-BR');
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Variation C Glass Capsule with Axo, Logo 1 emblem, progressbar, and pt-BR stage pills', () => {
    const { container } = render(
      <AxonLoadingScreen authReady serversReady={false} voiceReady={false} />,
    );

    const root = container.querySelector('[data-axon-loading-screen="capsule-c"]') as HTMLElement | null;
    expect(root).toBeTruthy();
    expect(root!.getAttribute('role')).toBe('status');

    const emblem = container.querySelector('img[data-axon-emblem="true"]') as HTMLImageElement | null;
    expect(emblem).toBeTruthy();
    expect(emblem!.getAttribute('src')).toBe('/brand/axon-emblem.webp?v=1');

    const mascot = container.querySelector('[data-mascot-engine="live25d"]');
    expect(mascot).toBeTruthy();
    expect(mascot!.getAttribute('data-mascot-focus')).toBe('loading');
    expect(mascot!.getAttribute('data-mascot-clip')).toBe('loading');
    expect(container.querySelector('[data-loading-halo="true"]')).toBeTruthy();
    expect(container.querySelector('[data-loading-percent="true"]')?.textContent).toBe('64%');

    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('64');

    expect(screen.getByText('Autenticação OK')).toBeInTheDocument();
    expect(screen.getByText('Sincronizando servidores...')).toBeInTheDocument();
    expect(screen.getByText('Preparando LiveKit...')).toBeInTheDocument();
  });

  it('renders completed progress, English stage labels, and exiting transition cleanly', async () => {
    await setLanguage('en');
    const { container, rerender } = render(<AxonLoadingScreen authReady serversReady voiceReady />);

    const root = container.querySelector('[data-axon-loading-screen="capsule-c"]') as HTMLElement;
    expect(root.getAttribute('data-loading-exiting')).toBe('false');
    expect(root.getAttribute('data-loading-progress')).toBe('100');

    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
    expect(container.querySelector('[data-loading-percent="true"]')?.textContent).toBe('100%');
    expect(screen.getByText('Auth OK')).toBeInTheDocument();
    expect(screen.getByText('Servers OK')).toBeInTheDocument();
    expect(screen.getByText('LiveKit ready')).toBeInTheDocument();
    expect(container.querySelector('[data-loading-stage="voice"]')?.getAttribute('data-loading-done')).toBe('true');

    rerender(<AxonLoadingScreen authReady serversReady voiceReady exiting />);
    expect(root.getAttribute('data-loading-exiting')).toBe('true');
  });

  it('renders transparent edge-to-edge titlebar drag strip when running inside Electron launcher', () => {
    (window as unknown as { backspace?: unknown }).backspace = { platform: 'win32' };
    try {
      const { container } = render(<AxonLoadingScreen authReady />);
      expect(container.querySelector('.titlebar-drag')).toBeTruthy();
    } finally {
      delete (window as unknown as { backspace?: unknown }).backspace;
    }
  });
});
