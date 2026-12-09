/**
 * The IPC face of the local server control: who may call it and what must be
 * confirmed by the user outside the web page.
 *
 * The renderer runs the web client of whatever instance the window points at,
 * so a script in that page (a remote instance, an XSS) can invoke any channel.
 * Two barriers sit here, in the main process:
 *
 * 1. Origin allowlist: a channel answers only when the call comes from the
 *    main frame of the main window AND the origin of that frame's URL is in
 *    `trustedOrigins` of `local-server.json`. Everyone else sees the feature
 *    as not configured, which reveals nothing about the host.
 * 2. Native confirmation: `stop` (both scopes) and `set-limits` run only after
 *    a message box opened by this process, modal to the window, with "Cancel"
 *    as the default button. A page cannot click it. The confirmation is not a
 *    parameter of the channel, so there is nothing for a page to forge.
 *
 * Residual risk: a script running on a trusted origin can still call
 * `status` and `start`, and can ask for a stop, which then needs the user to
 * accept the native dialog. See docs/systems/desktop.md.
 *
 * Pure of Electron: the dialog, the translator and the config come in through
 * `deps`, which is what the tests use.
 */
import type { DesktopStringKey } from './l10n';
import type {
  LocalServerController,
  LocalServerResult,
  LocalServerStatus,
  LocalServerTelemetry,
  StopScope,
} from './localServer';

/** What the main process knows about the sender of an IPC call. */
export interface LocalServerCaller {
  /** The sender is the web contents of the main window. */
  fromMainWindow: boolean;
  /** The frame that sent it is that window's main frame. */
  isMainFrame: boolean;
  /** URL of the sending frame. */
  url: string;
}

export type LocalServerConfirmation = 'stop-stack' | 'stop-wsl' | 'set-limits';

export interface MessageBoxRequest {
  type: 'warning';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  noLink: true;
}

export type ShowMessageBox = (request: MessageBoxRequest) => Promise<{ response: number }>;

export interface LocalServerIpcDeps {
  controller: LocalServerController;
  /** Asks the user natively; resolves true only for an explicit accept. */
  confirm: (confirmation: LocalServerConfirmation) => Promise<boolean>;
  platform: NodeJS.Platform;
  /** Clock for the telemetry cache; defaults to `Date.now`. */
  now?: () => number;
}

export interface LocalServerIpc {
  telemetry: (caller: LocalServerCaller) => Promise<LocalServerResult<LocalServerTelemetry>>;
  status: (caller: LocalServerCaller) => Promise<LocalServerResult<LocalServerStatus>>;
  start: (caller: LocalServerCaller) => Promise<LocalServerResult<LocalServerStatus>>;
  stop: (caller: LocalServerCaller, scope: unknown) => Promise<LocalServerResult<LocalServerStatus>>;
  setLimits: (caller: LocalServerCaller, limits: unknown) => Promise<LocalServerResult<LocalServerStatus>>;
}

/** A telemetry answer younger than this is served again instead of reading the host. */
const TELEMETRY_CACHE_MS = 5_000;

const NOT_CONFIGURED_TELEMETRY: LocalServerResult<LocalServerTelemetry> = {
  ok: true,
  value: { configured: false, wslRunning: false, containers: [], events: [], backup: null, history: [] },
};

const NOT_CONFIGURED_STATUS: LocalServerResult<LocalServerStatus> = {
  ok: true,
  value: { configured: false, wslRunning: false, containers: [], host: null, limits: null },
};

const NOT_CONFIGURED_ERROR: LocalServerResult<LocalServerStatus> = {
  ok: false,
  error: { code: 'not_configured', message: 'No valid local server configuration was found.' },
};

function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

export function createLocalServerIpc(deps: LocalServerIpcDeps): LocalServerIpc {
  const now = deps.now ?? Date.now;
  let telemetryCache: { at: number; value: LocalServerResult<LocalServerTelemetry> } | null = null;

  /** True only for the main frame of the main window whose origin is allowlisted. */
  async function isAllowed(caller: LocalServerCaller): Promise<boolean> {
    if (deps.platform !== 'win32') return false;
    if (!caller.fromMainWindow || !caller.isMainFrame) return false;
    const origin = originOf(caller.url);
    if (origin === null) return false;
    const trusted = await deps.controller.trustedOrigins();
    return trusted !== null && trusted.includes(origin);
  }

  return {
    // Same barriers as every channel. The cache sits behind them, so a caller
    // outside the allowlist never reads (or fills) it. Only successful answers
    // are cached, and any start, stop or set-limits drops it.
    telemetry: async (caller) => {
      if (!(await isAllowed(caller))) return NOT_CONFIGURED_TELEMETRY;
      if (telemetryCache !== null && now() - telemetryCache.at < TELEMETRY_CACHE_MS) return telemetryCache.value;
      const result = await deps.controller.getTelemetry();
      telemetryCache = result.ok ? { at: now(), value: result } : null;
      return result;
    },

    status: async (caller) => ((await isAllowed(caller)) ? deps.controller.getStatus() : NOT_CONFIGURED_STATUS),

    start: async (caller) => {
      if (!(await isAllowed(caller))) return NOT_CONFIGURED_ERROR;
      telemetryCache = null;
      return deps.controller.start();
    },

    stop: async (caller, scope) => {
      if (!(await isAllowed(caller))) return NOT_CONFIGURED_ERROR;
      if (scope !== 'stack' && scope !== 'wsl') {
        return { ok: false, error: { code: 'command_failed', message: 'Invalid request.' } };
      }
      const stopScope: StopScope = scope;
      if (!(await deps.confirm(stopScope === 'wsl' ? 'stop-wsl' : 'stop-stack'))) {
        return { ok: false, error: { code: 'cancelled', message: 'Cancelled by the user.' } };
      }
      telemetryCache = null;
      return deps.controller.stop(stopScope);
    },

    setLimits: async (caller, limits) => {
      if (!(await isAllowed(caller))) return NOT_CONFIGURED_ERROR;
      if (!(await deps.confirm('set-limits'))) {
        return { ok: false, error: { code: 'cancelled', message: 'Cancelled by the user.' } };
      }
      telemetryCache = null;
      return deps.controller.setLimits(limits);
    },
  };
}

type Translate = (key: DesktopStringKey) => string;

/**
 * Builds the native confirmation. The text is fixed per action and comes from
 * the desktop catalog; nothing the renderer sent is shown or interpreted.
 * "Cancel" is the first button and the default, so Enter does not accept.
 */
export function createNativeConfirm(
  showMessageBox: ShowMessageBox,
  translate: Translate,
): (confirmation: LocalServerConfirmation) => Promise<boolean> {
  return async (confirmation) => {
    const text: Record<LocalServerConfirmation, { title: DesktopStringKey; message: DesktopStringKey; accept: DesktopStringKey }> = {
      'stop-stack': { title: 'localServer.stackTitle', message: 'localServer.stackMessage', accept: 'localServer.stop' },
      'stop-wsl': { title: 'localServer.wslTitle', message: 'localServer.wslMessage', accept: 'localServer.shutdown' },
      'set-limits': { title: 'localServer.limitsTitle', message: 'localServer.limitsMessage', accept: 'localServer.apply' },
    };
    const chosen = text[confirmation];
    try {
      const { response } = await showMessageBox({
        type: 'warning',
        title: translate(chosen.title),
        message: translate(chosen.title),
        detail: translate(chosen.message),
        buttons: [translate('localServer.cancel'), translate(chosen.accept)],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    } catch {
      return false;
    }
  };
}
