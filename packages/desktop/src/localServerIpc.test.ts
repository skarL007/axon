import { describe, it, expect, vi } from 'vitest';
import type { LocalServerController, LocalServerResult, LocalServerStatus, LocalServerTelemetry } from './localServer';
import {
  createLocalServerIpc,
  createNativeConfirm,
  type LocalServerCaller,
  type LocalServerConfirmation,
  type MessageBoxRequest,
} from './localServerIpc';

const STATUS: LocalServerStatus = { configured: true, wslRunning: true, containers: [], host: null, limits: null };
const OK: LocalServerResult<LocalServerStatus> = { ok: true, value: STATUS };
const TRUSTED = 'https://backspace.example.net';

const CALLER: LocalServerCaller = { fromMainWindow: true, isMainFrame: true, url: `${TRUSTED}/channels/1` };

function setup(options: { trusted?: string[] | null; accept?: boolean; platform?: NodeJS.Platform } = {}) {
  const controller = {
    trustedOrigins: vi.fn(async () => (options.trusted === undefined ? [TRUSTED, 'http://localhost:5173'] : options.trusted)),
    getStatus: vi.fn(async () => OK),
    getTelemetry: vi.fn(async (): Promise<LocalServerResult<LocalServerTelemetry>> => ({ ok: true, value: { configured: true, wslRunning: true, containers: [], events: [], backup: null, history: [] } })),
    start: vi.fn(async () => OK),
    stop: vi.fn(async () => OK),
    setLimits: vi.fn(async () => OK),
  } satisfies LocalServerController;
  const asked: LocalServerConfirmation[] = [];
  const confirm = vi.fn(async (confirmation: LocalServerConfirmation) => {
    asked.push(confirmation);
    return options.accept ?? true;
  });
  const ipc = createLocalServerIpc({ controller, confirm, platform: options.platform ?? 'win32' });
  return { controller, confirm, asked, ipc };
}

function expectNotConfiguredError(result: LocalServerResult<LocalServerStatus>): void {
  expect(result).toEqual({ ok: false, error: { code: 'not_configured', message: expect.any(String) } });
}

describe('origin allowlist', () => {
  it('answers the trusted origin on every channel', async () => {
    const { ipc, controller } = setup();
    expect(await ipc.status(CALLER)).toEqual(OK);
    expect(await ipc.start(CALLER)).toEqual(OK);
    expect(await ipc.stop(CALLER, 'stack')).toEqual(OK);
    expect(await ipc.setLimits(CALLER, { memoryGb: 2, cpuCores: 2 })).toEqual(OK);
    expect(controller.getStatus).toHaveBeenCalledTimes(1);
  });

  it('accepts http only for the listed localhost origin, matching the port exactly', async () => {
    const { ipc, controller } = setup();
    await ipc.status({ ...CALLER, url: 'http://localhost:5173/' });
    expect(controller.getStatus).toHaveBeenCalledTimes(1);
    await ipc.status({ ...CALLER, url: 'http://localhost:5174/' });
    expect(controller.getStatus).toHaveBeenCalledTimes(1);
  });

  it('shows a page outside the allowlist an unconfigured feature and runs nothing', async () => {
    const { ipc, controller, confirm } = setup();
    const stranger: LocalServerCaller = { ...CALLER, url: 'https://evil.example/' };
    expect(await ipc.status(stranger)).toEqual({
      ok: true,
      value: { configured: false, wslRunning: false, containers: [], host: null, limits: null },
    });
    expectNotConfiguredError(await ipc.start(stranger));
    expectNotConfiguredError(await ipc.stop(stranger, 'wsl'));
    expectNotConfiguredError(await ipc.setLimits(stranger, { memoryGb: 2, cpuCores: 2 }));
    expect(controller.getStatus).not.toHaveBeenCalled();
    expect(controller.start).not.toHaveBeenCalled();
    expect(controller.stop).not.toHaveBeenCalled();
    expect(controller.setLimits).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not match on a prefix, a lookalike host or a different scheme', async () => {
    const { ipc, controller } = setup();
    for (const url of [
      `${TRUSTED}.evil.example/`,
      'https://backspace.example.net:8443/',
      'http://backspace.example.net/',
      'https://evilbackspace.example.net/',
      `https://evil.example/?next=${TRUSTED}`,
      'https://user@evil.example/',
    ]) {
      expectNotConfiguredError(await ipc.start({ ...CALLER, url }));
    }
    expect(controller.start).not.toHaveBeenCalled();
  });

  it('refuses a subframe even on a trusted origin', async () => {
    const { ipc, controller } = setup();
    expectNotConfiguredError(await ipc.start({ ...CALLER, isMainFrame: false }));
    expect((await ipc.status({ ...CALLER, isMainFrame: false })).ok && controller.getStatus.mock.calls.length).toBe(0);
    expect(controller.start).not.toHaveBeenCalled();
  });

  it('refuses a sender that is not the main window', async () => {
    const { ipc, controller } = setup();
    expectNotConfiguredError(await ipc.stop({ ...CALLER, fromMainWindow: false }, 'stack'));
    expect(controller.stop).not.toHaveBeenCalled();
  });

  it('refuses unparsable and opaque origins', async () => {
    const { ipc, controller } = setup();
    for (const url of ['', 'not a url', 'about:blank', 'data:text/html,x', 'file:///C:/index.html']) {
      expectNotConfiguredError(await ipc.start({ ...CALLER, url }));
    }
    expect(controller.start).not.toHaveBeenCalled();
  });

  it('is off without a valid config file or off Windows', async () => {
    const noFile = setup({ trusted: null });
    expectNotConfiguredError(await noFile.ipc.start(CALLER));
    const linux = setup({ platform: 'linux' });
    expectNotConfiguredError(await linux.ipc.start(CALLER));
    expect(linux.controller.start).not.toHaveBeenCalled();
  });
});

describe('native confirmation', () => {
  it('stops the stack only after the user accepts', async () => {
    const { ipc, controller, asked } = setup({ accept: true });
    expect(await ipc.stop(CALLER, 'stack')).toEqual(OK);
    expect(asked).toEqual(['stop-stack']);
    expect(controller.stop).toHaveBeenCalledWith('stack');
  });

  it('asks the stronger question for wsl --shutdown', async () => {
    const { ipc, controller, asked } = setup({ accept: true });
    await ipc.stop(CALLER, 'wsl');
    expect(asked).toEqual(['stop-wsl']);
    expect(controller.stop).toHaveBeenCalledWith('wsl');
  });

  it('applies limits only after the user accepts', async () => {
    const { ipc, controller, asked } = setup({ accept: true });
    await ipc.setLimits(CALLER, { memoryGb: 3, cpuCores: 2 });
    expect(asked).toEqual(['set-limits']);
    expect(controller.setLimits).toHaveBeenCalledWith({ memoryGb: 3, cpuCores: 2 });
  });

  it('does nothing and answers cancelled when the user cancels', async () => {
    const { ipc, controller } = setup({ accept: false });
    for (const result of [
      await ipc.stop(CALLER, 'stack'),
      await ipc.stop(CALLER, 'wsl'),
      await ipc.setLimits(CALLER, { memoryGb: 2, cpuCores: 2 }),
    ]) {
      expect(result).toEqual({ ok: false, error: { code: 'cancelled', message: expect.any(String) } });
    }
    expect(controller.stop).not.toHaveBeenCalled();
    expect(controller.setLimits).not.toHaveBeenCalled();
  });

  it('ignores any confirmation a page sends along: there is no such parameter', async () => {
    const { ipc, controller } = setup({ accept: false });
    const forged = ipc.stop as (caller: LocalServerCaller, scope: unknown, confirm?: unknown) => ReturnType<typeof ipc.stop>;
    const result = await forged(CALLER, 'wsl', 'shutdown-wsl');
    expect(result.ok).toBe(false);
    expect(controller.stop).not.toHaveBeenCalled();
  });

  it('rejects an unknown scope without asking the user', async () => {
    const { ipc, confirm, controller } = setup();
    for (const scope of ['', 'all', undefined, null, 1, { scope: 'wsl' }]) {
      const result = await ipc.stop(CALLER, scope);
      expect(result).toEqual({ ok: false, error: { code: 'command_failed', message: expect.any(String) } });
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(controller.stop).not.toHaveBeenCalled();
  });
});

describe('createNativeConfirm', () => {
  const translate = (key: string): string => `<${key}>`;

  async function ask(confirmation: LocalServerConfirmation, response: number | Error) {
    const requests: MessageBoxRequest[] = [];
    const confirm = createNativeConfirm(
      async (request) => {
        requests.push(request);
        if (response instanceof Error) throw response;
        return { response };
      },
      translate as Parameters<typeof createNativeConfirm>[1],
    );
    const accepted = await confirm(confirmation);
    return { accepted, request: requests[0] };
  }

  it('makes Cancel the first and default button, and Escape cancels', async () => {
    const { request } = await ask('stop-stack', 0);
    expect(request?.buttons[0]).toBe('<localServer.cancel>');
    expect(request?.defaultId).toBe(0);
    expect(request?.cancelId).toBe(0);
    expect(request?.type).toBe('warning');
  });

  it('accepts only the second button', async () => {
    expect((await ask('stop-stack', 1)).accepted).toBe(true);
    expect((await ask('stop-stack', 0)).accepted).toBe(false);
    expect((await ask('stop-stack', -1)).accepted).toBe(false);
  });

  it('treats a failing dialog as a refusal', async () => {
    expect((await ask('stop-wsl', new Error('window gone'))).accepted).toBe(false);
  });

  it('uses the strings of the action: the wsl text and its own accept button', async () => {
    const wsl = (await ask('stop-wsl', 1)).request;
    expect(wsl?.detail).toBe('<localServer.wslMessage>');
    expect(wsl?.buttons[1]).toBe('<localServer.shutdown>');
    expect((await ask('stop-stack', 1)).request?.detail).toBe('<localServer.stackMessage>');
    expect((await ask('set-limits', 1)).request?.buttons[1]).toBe('<localServer.apply>');
  });
});

describe('telemetry channel', () => {
  const TELEMETRY: LocalServerTelemetry = { configured: true, wslRunning: true, containers: [], events: [], backup: null, history: [] };

  function telemetrySetup(trusted: string[] | null = [TRUSTED]) {
    const clock = { t: 0 };
    const getTelemetry = vi.fn(async (): Promise<LocalServerResult<LocalServerTelemetry>> => ({ ok: true, value: TELEMETRY }));
    const controller = {
      trustedOrigins: vi.fn(async () => trusted),
      getStatus: vi.fn(async () => OK),
      getTelemetry,
      start: vi.fn(async () => OK),
      stop: vi.fn(async () => OK),
      setLimits: vi.fn(async () => OK),
    } satisfies LocalServerController;
    const ipc = createLocalServerIpc({ controller, confirm: async () => true, platform: 'win32', now: () => clock.t });
    return { ipc, getTelemetry, clock };
  }

  it('serves the trusted main frame and caches for 5 seconds', async () => {
    const { ipc, getTelemetry, clock } = telemetrySetup();
    expect(await ipc.telemetry(CALLER)).toEqual({ ok: true, value: TELEMETRY });
    clock.t = 4_999;
    await ipc.telemetry(CALLER);
    expect(getTelemetry).toHaveBeenCalledTimes(1);
    clock.t = 5_000;
    await ipc.telemetry(CALLER);
    expect(getTelemetry).toHaveBeenCalledTimes(2);
  });

  it('answers empty and reads nothing for untrusted origins, subframes and other senders', async () => {
    const { ipc, getTelemetry } = telemetrySetup();
    const empty = { ok: true, value: { configured: false, wslRunning: false, containers: [], events: [], backup: null, history: [] } };
    expect(await ipc.telemetry({ ...CALLER, url: 'https://evil.example/' })).toEqual(empty);
    expect(await ipc.telemetry({ ...CALLER, isMainFrame: false })).toEqual(empty);
    expect(await ipc.telemetry({ ...CALLER, fromMainWindow: false })).toEqual(empty);
    expect(getTelemetry).not.toHaveBeenCalled();
  });

  it('is empty without a valid config', async () => {
    const { ipc, getTelemetry } = telemetrySetup(null);
    expect(await ipc.telemetry(CALLER)).toMatchObject({ ok: true, value: { configured: false } });
    expect(getTelemetry).not.toHaveBeenCalled();
  });
});
