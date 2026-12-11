import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ResourceMonitorWidget } from '../ResourceMonitorWidget';
import { readInitialMonitorEnabled, useResourceMonitorStore } from '../../../stores/resourceMonitorStore';

const SAMPLE_SNAPSHOT = {
  ts: Date.now(),
  platform: 'win32',
  cpu: { systemPercent: 34.2, axonPercent: 4.6, cores: 12 },
  ram: {
    totalBytes: 32 * 1024 * 1024 * 1024,
    usedBytes: 14 * 1024 * 1024 * 1024,
    systemPercent: 43.8,
    axonBytes: 420 * 1024 * 1024,
    axonPercent: 1.3,
  },
  gpu: {
    available: true,
    source: 'windows-pdh' as const,
    adapterName: 'NVIDIA GeForce RTX 5060 Ti',
    systemPercent: 18.5,
    axonPercent: 3.1,
    vramUsedBytes: 2_800_000_000,
    vramTotalBytes: null,
    axonVramBytes: 210_000_000,
  },
  processes: [
    { key: 'ui' as const, count: 1, cpuPercent: 2.8, ramBytes: 240 * 1024 * 1024 },
    { key: 'gpu' as const, count: 1, cpuPercent: 1.1, ramBytes: 110 * 1024 * 1024 },
    { key: 'main' as const, count: 1, cpuPercent: 0.7, ramBytes: 70 * 1024 * 1024 },
  ],
};

describe('ResourceMonitorWidget', () => {
  const subscribe = vi.fn();
  const getSnapshot = vi.fn().mockResolvedValue(SAMPLE_SNAPSHOT);
  let updateCb: ((snap: typeof SAMPLE_SNAPSHOT) => void) | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    updateCb = null;
    localStorage.clear();
    useResourceMonitorStore.getState().resetTelemetry();
    useResourceMonitorStore.getState().setEnabled(true);
    Object.defineProperty(window, 'backspace', {
      configurable: true,
      writable: true,
      value: {
        platform: 'win32',
        resourceMonitor: {
          getSnapshot,
          subscribe,
          onUpdate: (cb: (snap: typeof SAMPLE_SNAPSHOT) => void) => {
            updateCb = cb;
            return () => { updateCb = null; };
          },
        },
      },
    });
  });

  afterEach(() => {
    useResourceMonitorStore.getState().resetTelemetry();
    Reflect.deleteProperty(window as unknown as Record<string, unknown>, 'backspace');
  });

  it('renders discreet pill with separated system and Axon shares and expands popover on click', async () => {
    const { container } = render(<ResourceMonitorWidget />);

    await waitFor(() => expect(getSnapshot).toHaveBeenCalledOnce());
    expect(subscribe).toHaveBeenCalledWith('compact');

    const pill = container.querySelector('[data-resource-monitor-pill="true"]') as HTMLElement;
    expect(pill).toBeTruthy();
    expect(pill.textContent).toContain('34%');
    expect(pill.textContent).toContain('4.6%');
    expect(pill.textContent).toContain('44%');
    expect(pill.textContent).toContain('1.3%');
    expect(pill.textContent).toContain('19%');

    fireEvent.click(pill);
    await waitFor(() => expect(subscribe).toHaveBeenCalledWith('expanded'));

    const popover = container.querySelector('[data-resource-monitor-popover="true"]') as HTMLElement;
    expect(popover).toBeTruthy();
    expect(popover.textContent).toContain('NVIDIA GeForce RTX 5060 Ti');
    expect(popover.textContent).toContain('34%');
    expect(popover.textContent).toContain('4.6%');
    expect(popover.textContent).toContain('240 MB');

    act(() => {
      updateCb?.({
        ...SAMPLE_SNAPSHOT,
        cpu: { systemPercent: 89.5, axonPercent: 5.2, cores: 12 },
      });
    });
    expect(screen.getByRole('button', { name: /reduce motion|reduzir animações/i })).toBeInTheDocument();
  });

  it('defaults to enabled in web browsers and renders sandboxed tab telemetry in sidebar variant', () => {
    Reflect.deleteProperty(window as unknown as Record<string, unknown>, 'backspace');
    localStorage.clear();
    expect(readInitialMonitorEnabled()).toBe(true);

    const { container } = render(<ResourceMonitorWidget variant="sidebar" />);
    act(() => {
      useResourceMonitorStore.getState().setBrowserSample({
        fps: 60,
        frameTimeMs: 16.7,
        threadLoadPercent: 2.4,
        cores: 12,
        deviceMemoryGb: 8,
        heapUsedBytes: 96 * 1024 * 1024,
        heapLimitBytes: 2048 * 1024 * 1024,
        gpuRenderer: 'NVIDIA GeForce RTX 5060 Ti',
        hardwareAccelerated: true,
      });
    });

    const pill = container.querySelector('[data-resource-monitor-pill="true"]') as HTMLElement;
    expect(pill).toBeTruthy();
    expect(pill.textContent).toContain('2.4%');
    expect(pill.textContent).toContain('4.7%');
    expect(pill.textContent).toContain('60 fps');

    fireEvent.click(pill);
    const popover = container.querySelector('[data-resource-monitor-popover="true"]') as HTMLElement;
    expect(popover).toBeTruthy();
    expect(popover.textContent).toContain('NVIDIA GeForce RTX 5060 Ti');
    expect(popover.textContent).toContain('4.7%');
    expect(popover.textContent).toContain('96 MB');
    const dlLink = popover.querySelector('a[href="/download"]');
    expect(dlLink).toBeTruthy();
  });

  it('renders nothing when disabled', () => {
    useResourceMonitorStore.getState().setEnabled(false);
    const { container } = render(<ResourceMonitorWidget />);
    expect(container.querySelector('[data-resource-monitor="true"]')).toBeNull();
  });
});
