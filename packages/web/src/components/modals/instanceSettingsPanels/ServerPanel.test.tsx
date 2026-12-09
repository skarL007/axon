import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));

vi.mock('../../../stores/uiStore', () => ({
  useUIStore: (sel: (s: { addToast: typeof addToast }) => unknown) => sel({ addToast }),
}));

vi.mock('../../../stores/settingsStore', () => {
  const state = {
    streamingLimits: null,
    instanceSettings: null,
    fetchStreamingLimits: () => Promise.resolve(),
  };
  return {
    DEFAULT_STREAMING_LIMITS: { maxBitrateKbps: 8000 },
    useSettingsStore: (sel: (s: typeof state) => unknown) => sel(state),
  };
});

import { ServerPanel } from './ServerPanel';

const UPLINK_KEY = 'backspace-server-uplink-mbps';

function container(name: string, running: boolean): LocalServerContainer {
  return {
    name,
    running,
    health: running ? 'healthy' : 'none',
    memUsageMb: running ? 512 : null,
    memLimitMb: running ? 2048 : null,
    cpus: running ? 2 : null,
  };
}

function status(overrides: Partial<LocalServerStatus> = {}): LocalServerStatus {
  return {
    configured: true,
    wslRunning: true,
    containers: [container('axon', true), container('axon-livekit', true)],
    host: { memTotalMb: 16384, memAvailableMb: 8192, cpuCores: 8 },
    limits: { memoryGb: 4, cpuCores: 4 },
    ...overrides,
  };
}

function ok(value: LocalServerStatus): LocalServerResult<LocalServerStatus> {
  return { ok: true, value };
}

const WSL_OFF = (): LocalServerStatus =>
  status({ wslRunning: false, containers: [container('axon', false)], host: null, limits: null });

interface Bridge {
  getStatus: ReturnType<typeof vi.fn<LocalServerBridge['getStatus']>>;
  getTelemetry: ReturnType<typeof vi.fn<LocalServerBridge['getTelemetry']>>;
  start: ReturnType<typeof vi.fn<LocalServerBridge['start']>>;
  stop: ReturnType<typeof vi.fn<LocalServerBridge['stop']>>;
  setLimits: ReturnType<typeof vi.fn<LocalServerBridge['setLimits']>>;
  onProgress: ReturnType<typeof vi.fn<LocalServerBridge['onProgress']>>;
}

function installBridge(initial: LocalServerResult<LocalServerStatus>): Bridge {
  const bridge: Bridge = {
    getStatus: vi.fn<LocalServerBridge['getStatus']>().mockResolvedValue(initial),
    getTelemetry: vi.fn<LocalServerBridge['getTelemetry']>().mockResolvedValue({
      ok: true,
      value: { configured: true, wslRunning: true, containers: [], events: [], backup: null, history: [] },
    }),
    start: vi.fn<LocalServerBridge['start']>().mockResolvedValue(initial),
    stop: vi.fn<LocalServerBridge['stop']>().mockResolvedValue(initial),
    setLimits: vi.fn<LocalServerBridge['setLimits']>().mockResolvedValue(initial),
    onProgress: vi.fn<LocalServerBridge['onProgress']>().mockReturnValue(() => {}),
  };
  (window as unknown as { backspace: { localServer: LocalServerBridge } }).backspace = { localServer: bridge };
  return bridge;
}

function dialogButton(dialog: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === label);
  if (!found) throw new Error(`dialog button not found: ${label}`);
  return found;
}

describe('ServerPanel', () => {
  beforeEach(() => {
    addToast.mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as unknown as { backspace?: unknown }).backspace;
  });

  it('shows the loading state before the first answer', async () => {
    const bridge = installBridge(ok(status()));
    bridge.getStatus.mockReturnValue(new Promise(() => {}));
    render(<ServerPanel />);
    expect(await screen.findByText('Checking the server...')).toBeTruthy();
  });

  it('shows a translated error with a retry that asks again', async () => {
    const bridge = installBridge({ ok: false, error: { code: 'timeout', message: 'raw' } });
    render(<ServerPanel />);
    expect(await screen.findByText('The server took too long to answer. Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('raw')).toBeNull();
    bridge.getStatus.mockResolvedValue(ok(status()));
    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByText('Running')).toBeTruthy();
  });

  it('shows the empty message when there are no containers', async () => {
    installBridge(ok(status({ containers: [] })));
    render(<ServerPanel />);
    expect(await screen.findByText('No containers are set up.')).toBeTruthy();
  });

  it('shows WSL off, disables the stop buttons and hides the limits form', async () => {
    installBridge(ok(WSL_OFF()));
    render(<ServerPanel />);
    expect(await screen.findByText('Off (WSL is off)')).toBeTruthy();
    expect((screen.getByText('Shut down Axon') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText('Shut down everything (WSL)') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText('Start') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('Start the server to change its limits.')).toBeTruthy();
    expect(screen.getByText('Start the server once to see an estimate.')).toBeTruthy();
  });

  it('starts the server and applies the returned status', async () => {
    const bridge = installBridge(ok(WSL_OFF()));
    bridge.start.mockResolvedValue(ok(status()));
    render(<ServerPanel />);
    await screen.findByText('Off (WSL is off)');
    fireEvent.click(screen.getByText('Start'));
    expect(await screen.findByText('Running')).toBeTruthy();
    expect(bridge.start).toHaveBeenCalledTimes(1);
  });

  it('confirms the stack shutdown before calling stop("stack")', async () => {
    const bridge = installBridge(ok(status()));
    bridge.stop.mockResolvedValue(
      ok(status({ containers: [container('axon', false), container('axon-livekit', false)] })),
    );
    render(<ServerPanel />);
    fireEvent.click(await screen.findByText('Shut down Axon'));
    expect(bridge.stop).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('glass-modal');
    fireEvent.click(dialogButton(dialog, 'Shut down Axon'));
    await waitFor(() => expect(bridge.stop).toHaveBeenCalledWith('stack'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the WSL shutdown disabled until the phrase is typed, then sends only the scope', async () => {
    const bridge = installBridge(ok(status()));
    bridge.stop.mockResolvedValue(ok(WSL_OFF()));
    render(<ServerPanel />);
    fireEvent.click(await screen.findByText('Shut down everything (WSL)'));
    const dialog = await screen.findByRole('dialog');
    const confirm = dialogButton(dialog, 'Shut down everything');
    const input = dialog.querySelector('input') as HTMLInputElement;
    expect(input.className).toContain('input-danger');
    expect(confirm.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'shutdown' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(bridge.stop).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'shutdown-wsl' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(bridge.stop).toHaveBeenCalledWith('wsl'));
    expect(bridge.stop.mock.calls[0]).toHaveLength(1);
  });

  it('closes the dialog on cancel without calling stop', async () => {
    const bridge = installBridge(ok(status()));
    render(<ServerPanel />);
    fireEvent.click(await screen.findByText('Shut down Axon'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(dialogButton(dialog, 'Cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bridge.stop).not.toHaveBeenCalled();
  });

  it('applies new limits through setLimits and toasts on success', async () => {
    const bridge = installBridge(ok(status()));
    bridge.setLimits.mockResolvedValue(ok(status({ limits: { memoryGb: 6, cpuCores: 2 } })));
    render(<ServerPanel />);
    const memory = (await screen.findByLabelText('RAM for Axon (GB)')) as HTMLInputElement;
    const cpu = screen.getByLabelText('CPU cores for Axon') as HTMLInputElement;
    const apply = screen.getByText('Apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.change(memory, { target: { value: '99' } });
    expect(apply.disabled).toBe(true);
    fireEvent.change(memory, { target: { value: '6' } });
    fireEvent.change(cpu, { target: { value: '2' } });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    await waitFor(() => expect(bridge.setLimits).toHaveBeenCalledWith({ memoryGb: 6, cpuCores: 2 }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith('Limits applied.', 'success', 2000));
  });

  it('keeps the edited limits and shows the error when setLimits fails', async () => {
    const bridge = installBridge(ok(status()));
    bridge.setLimits.mockResolvedValue({ ok: false, error: { code: 'invalid_limits', message: 'raw' } });
    render(<ServerPanel />);
    const memory = (await screen.findByLabelText('RAM for Axon (GB)')) as HTMLInputElement;
    fireEvent.change(memory, { target: { value: '6' } });
    fireEvent.click(screen.getByText('Apply'));
    expect(await screen.findByText('Those limits do not fit this computer.')).toBeTruthy();
    expect(memory.value).toBe('6');
    expect(addToast).not.toHaveBeenCalled();
  });

  it('shows the capacity estimate with its caveat and follows the uplink field', async () => {
    installBridge(ok(status()));
    render(<ServerPanel />);
    const users = await screen.findByText('People online at once');
    expect(users.parentElement?.textContent).toContain('240');
    expect(screen.getByText('Limited by: CPU')).toBeTruthy();
    expect(screen.getByText(/This is an estimate from conservative rules of thumb/)).toBeTruthy();
    expect(screen.getByText(/Your internet upload was not entered/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Your internet upload (Mbps)'), { target: { value: '10' } });
    expect(await screen.findByText('Limited by: your internet upload')).toBeTruthy();
    expect(screen.queryByText(/Your internet upload was not entered/)).toBeNull();
  });

  it('persists the uplink in localStorage and restores it', async () => {
    installBridge(ok(status()));
    const first = render(<ServerPanel />);
    fireEvent.change(await screen.findByLabelText('Your internet upload (Mbps)'), { target: { value: '25' } });
    expect(localStorage.getItem(UPLINK_KEY)).toBe('25');
    first.unmount();
    render(<ServerPanel />);
    const field = (await screen.findByLabelText('Your internet upload (Mbps)')) as HTMLInputElement;
    expect(field.value).toBe('25');
    fireEvent.change(field, { target: { value: '' } });
    expect(localStorage.getItem(UPLINK_KEY)).toBeNull();
  });

  it('drops a poll that began before an action finished, so it cannot overwrite the action result', async () => {
    vi.useFakeTimers();
    const bridge = installBridge(ok(WSL_OFF()));
    bridge.start.mockResolvedValue(ok(status()));
    render(<ServerPanel />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    let resolveStale: (r: LocalServerResult<LocalServerStatus>) => void = () => undefined;
    bridge.getStatus.mockReturnValueOnce(new Promise((resolve) => { resolveStale = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { fireEvent.click(screen.getByText('Start')); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Running')).toBeTruthy();
    await act(async () => { resolveStale(ok(WSL_OFF())); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.queryByText('Off (WSL is off)')).toBeNull();
  });

  it('rounds a fractional memory limit down so the field stays valid', async () => {
    installBridge(ok(status({ limits: { memoryGb: 2.5, cpuCores: 2 } })));
    render(<ServerPanel />);
    const memory = (await screen.findByLabelText('RAM for Axon (GB)')) as HTMLInputElement;
    await waitFor(() => expect(memory.value).toBe('2'));
  });

  it('shows nothing when the user declines the native dialog', async () => {
    const bridge = installBridge(ok(status()));
    bridge.stop.mockResolvedValue({ ok: false, error: { code: 'cancelled', message: 'x' } });
    render(<ServerPanel />);
    fireEvent.click(await screen.findByText('Shut down Axon'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(dialogButton(dialog, 'Shut down Axon'));
    await waitFor(() => expect(bridge.stop).toHaveBeenCalledWith('stack'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('polls every 5 seconds and stops when unmounted', async () => {
    vi.useFakeTimers();
    const bridge = installBridge(ok(status()));
    const view = render(<ServerPanel />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(bridge.getStatus).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(bridge.getStatus).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(bridge.getStatus).toHaveBeenCalledTimes(3);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(bridge.getStatus).toHaveBeenCalledTimes(3);
  });

  it('renders the unavailable message outside the desktop app', () => {
    render(<ServerPanel />);
    expect(screen.getByText('Server controls are only available in the desktop app.')).toBeTruthy();
  });
});

describe('ServerPanel monitoring', () => {
  function telemetry(overrides: Partial<LocalServerTelemetry> = {}): LocalServerTelemetry {
    const startedAt = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    return {
      configured: true,
      wslRunning: true,
      containers: [
        { name: 'axon', running: true, health: 'healthy', cpuPercent: 12, memUsageMb: 600, memLimitMb: 2048, restartCount: 3, startedAt },
        { name: 'axon-livekit', running: true, health: 'none', cpuPercent: 4, memUsageMb: 80, memLimitMb: 1024, restartCount: 0, startedAt },
      ],
      events: [
        { at: '2026-11-14T10:00:00.000Z', level: 'warn', kind: 'restart', text: 'reiniciando livekit' },
        { at: '2026-11-14T11:00:00.000Z', level: 'error', kind: 'ice_fail', text: 'ICE falhou' },
      ],
      backup: { count: 3, newestAgeHours: 5 },
      history: [1, 2, 3].map((n) => ({
        at: n * 15_000,
        containers: [
          { name: 'axon', cpuPercent: 10 + n, memUsageMb: 500 + n },
          { name: 'axon-livekit', cpuPercent: 3 + n, memUsageMb: 70 + n },
        ],
      })),
      ...overrides,
    };
  }

  function install(result: LocalServerResult<LocalServerTelemetry>): Bridge & { getTelemetry: ReturnType<typeof vi.fn<LocalServerBridge['getTelemetry']>> } {
    const bridge = installBridge(ok(status()));
    const getTelemetry = vi.fn<LocalServerBridge['getTelemetry']>().mockResolvedValue(result);
    (window as unknown as { backspace: { localServer: LocalServerBridge } }).backspace.localServer.getTelemetry = getTelemetry;
    return Object.assign(bridge, { getTelemetry });
  }

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as unknown as { backspace?: unknown }).backspace;
  });

  it('shows the charts, restarts, events newest first and a fresh backup without alert', async () => {
    install({ ok: true, value: telemetry() });
    render(<ServerPanel />);
    expect(await screen.findByText('Monitoring')).toBeTruthy();
    const charts = await screen.findAllByRole('img');
    expect(charts).toHaveLength(4);
    expect(charts[0]?.getAttribute('aria-label')).toMatch(/^RAM of axon: now .*peak .* over 3 readings$/);
    expect(charts[1]?.getAttribute('aria-label')).toMatch(/^CPU of axon: now /);
    expect(screen.getByText(/Restarts: 3/)).toBeTruthy();
    expect(screen.getAllByText(/^Up for /).length).toBe(2);

    const list = screen.getByRole('list', { name: 'Voice watchdog events' });
    const items = Array.from(list.querySelectorAll('li'));
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute('data-level')).toBe('error');
    expect(items[0]?.textContent).toContain('ICE falhou');
    expect(items[1]?.getAttribute('data-level')).toBe('warn');

    expect(screen.getByText(/Newest backup: 5 h ago/)).toBeTruthy();
    expect(screen.queryByText(/check the backup job/)).toBeNull();
  });

  it('alerts when the newest backup is older than 26 hours', async () => {
    install({ ok: true, value: telemetry({ backup: { count: 2, newestAgeHours: 30 } }) });
    render(<ServerPanel />);
    const alert = await screen.findByText(/more than 26 h: check the backup job/);
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('shows the empty message when there are no events', async () => {
    install({ ok: true, value: telemetry({ events: [], backup: null }) });
    render(<ServerPanel />);
    expect(await screen.findByText('No events')).toBeTruthy();
  });

  it('shows a translated error with a retry when telemetry fails', async () => {
    const bridge = install({ ok: false, error: { code: 'timeout', message: 'raw' } });
    render(<ServerPanel />);
    expect(await screen.findByText('The server took too long to answer. Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('raw')).toBeNull();
    bridge.getTelemetry.mockResolvedValue({ ok: true, value: telemetry() });
    const retry = screen.getAllByText('Try again');
    fireEvent.click(retry[retry.length - 1] as HTMLElement);
    expect(await screen.findAllByRole('img')).toHaveLength(4);
  });

  it('shows the loading state before the first telemetry answer', async () => {
    const bridge = install({ ok: true, value: telemetry() });
    bridge.getTelemetry.mockReturnValue(new Promise(() => {}));
    render(<ServerPanel />);
    expect(await screen.findByText('Reading usage...')).toBeTruthy();
  });

  it('polls every 15 seconds while open and stops on unmount', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = install({ ok: true, value: telemetry() });
    const { unmount } = render(<ServerPanel />);
    await screen.findAllByRole('img');
    expect(bridge.getTelemetry).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(bridge.getTelemetry).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(bridge.getTelemetry).toHaveBeenCalledTimes(2);
  });
});
