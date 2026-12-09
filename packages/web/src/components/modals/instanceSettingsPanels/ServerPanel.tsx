import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import ReactDOM from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFormatters } from '../../../i18n/formatters';
import { useSettingsStore, DEFAULT_STREAMING_LIMITS } from '../../../stores/settingsStore';
import { useUIStore } from '../../../stores/uiStore';
import { usePortalContainer } from '../../../hooks/usePortalContainer';
import { getElectronAPI } from '../../../platform/platform';
import { ServerMonitoring } from './ServerMonitoring';
import { recommendCapacity, type CapacityNote } from '@backspace/shared/src/serverCapacity';

/**
 * The "Server" tab of the instance settings: start, stop and size the server
 * that runs on this same PC (Docker in WSL2), from the desktop app.
 *
 * Nothing here calls the instance's HTTP API for control: a switched-off server
 * has no API to call, and an HTTP shutdown endpoint would let any admin of a
 * remote instance stop its host. Every action goes through `window.backspace
 * .localServer` (IPC to the Electron main process). The few values read from
 * the settings store (stream bitrate, upload limit) fall back to defaults when
 * the instance cannot be reached. See docs/systems/admin.md ("Server tab").
 */

const POLL_MS = 5000;
const UPLINK_STORAGE_KEY = 'backspace-server-uplink-mbps';
/** What the owner types to confirm shutting down all of WSL. First step only: the desktop app asks again in a native dialog. */
const SHUTDOWN_PHRASE = 'shutdown-wsl';
const MB = 1024 * 1024;
const DEFAULT_MAX_UPLOAD_MB = 100;

type ErrorCode = Exclude<LocalServerErrorCode, 'cancelled'>;
type Pending = 'start' | 'stop-stack' | 'stop-wsl' | 'limits';
type DialogKind = 'stack' | 'wsl';

function readStoredUplink(): string {
  try {
    return localStorage.getItem(UPLINK_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function storeUplink(value: string): void {
  try {
    if (value === '') localStorage.removeItem(UPLINK_STORAGE_KEY);
    else localStorage.setItem(UPLINK_STORAGE_KEY, value);
  } catch {
    // Storage can be unavailable; the field then just does not persist.
  }
}

function parsePositive(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const HEALTH_DOT: Record<LocalServerContainerHealth, string> = {
  healthy: 'bg-status-online',
  none: 'bg-status-online',
  starting: 'bg-accent-amber',
  unhealthy: 'bg-accent-rose',
  unknown: 'bg-txt-tertiary',
};

interface ShutdownDialogProps {
  kind: DialogKind;
  names: string[];
  freedMb: number | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

/** Confirmation of a shutdown. The WSL variant is the dangerous one and asks for a typed phrase. */
function ShutdownDialog({ kind, names, freedMb, busy, onClose, onConfirm }: ShutdownDialogProps) {
  const { t } = useTranslation(['settings', 'common']);
  const f = useFormatters();
  const container = usePortalContainer();
  const [typed, setTyped] = useState('');
  const isWsl = kind === 'wsl';
  const canConfirm = !busy && (!isWsl || typed === SHUTDOWN_PHRASE);
  const prefix = isWsl ? 'settings:instance.server.dialog.wsl' : 'settings:instance.server.dialog.stack';

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center animate-fade-in">
      <div className="absolute inset-0 bg-black/50" onClick={() => { if (!busy) onClose(); }} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="server-shutdown-title"
        className="relative max-w-[460px] w-full mx-4 glass-modal rounded-xl animate-slide-up"
      >
        <div className="p-5 space-y-3">
          <h3 id="server-shutdown-title" className="text-lg font-semibold text-txt-primary">{t(`${prefix}.title`)}</h3>
          <p className="text-sm text-txt-secondary leading-relaxed">
            {t(`${prefix}.body`, { names: f.formatList(names) })}
          </p>
          <p className="text-sm text-txt-secondary leading-relaxed">
            {freedMb === null
              ? t('settings:instance.server.dialog.freedUnknown')
              : t('settings:instance.server.dialog.freed', { amount: f.formatBytes(freedMb * MB) })}
          </p>
          {isWsl && (
            <div className="space-y-1.5">
              <div className="rounded-lg bg-accent-rose/10 border border-accent-rose/20 p-3 text-xs text-txt-danger leading-relaxed">
                {t('settings:instance.server.dialog.wsl.warning')}
              </div>
              <label htmlFor="server-shutdown-phrase" className="block text-xs text-txt-secondary">
                {t('settings:instance.server.dialog.wsl.prompt', { phrase: SHUTDOWN_PHRASE })}
              </label>
              <input
                id="server-shutdown-phrase"
                type="text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className="input-danger w-full"
                placeholder={SHUTDOWN_PHRASE}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          )}
          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="flex-1 py-2.5 text-sm font-medium text-txt-secondary bg-interactive-hover hover:bg-interactive-selected rounded-lg transition-colors disabled:opacity-50"
            >
              {t('common:actions.cancel')}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={!canConfirm}
              className="flex-1 py-2.5 bg-accent-rose hover:bg-accent-rose/80 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? t('common:states.pleaseWait') : t(`${prefix}.confirm`)}
            </button>
          </div>
        </div>
      </div>
    </div>,
    container,
  );
}

export function ServerPanel() {
  const { t } = useTranslation(['settings', 'common']);
  const f = useFormatters();
  const addToast = useUIStore((s) => s.addToast);
  const streamingLimits = useSettingsStore((s) => s.streamingLimits);
  const fetchStreamingLimits = useSettingsStore((s) => s.fetchStreamingLimits);
  const instanceSettings = useSettingsStore((s) => s.instanceSettings);
  const bridge = getElectronAPI()?.localServer;

  const [status, setStatus] = useState<LocalServerStatus | null>(null);
  const [loadError, setLoadError] = useState<ErrorCode | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [actionError, setActionError] = useState<ErrorCode | null>(null);
  const [progress, setProgress] = useState<LocalServerStartProgress | null>(null);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  // The last limits seen, kept while WSL is off so the estimate below stays on screen.
  const [knownLimits, setKnownLimits] = useState<{ memoryGb: number; cpuCores: number } | null>(null);

  const [memoryDraft, setMemoryDraft] = useState('');
  const [cpuDraft, setCpuDraft] = useState('');
  const [limitsDirty, setLimitsDirty] = useState(false);
  const [uplinkText, setUplinkText] = useState(readStoredUplink);

  const polling = useRef(false);
  // Bumped by every action (at its start and its end). A poll that began under
  // an older value answers about a world that has since changed, so it is dropped.
  const generation = useRef(0);
  const alive = useRef(true);

  const apply = useCallback((next: LocalServerStatus) => {
    setStatus(next);
    if (next.limits) setKnownLimits(next.limits);
  }, []);

  const refresh = useCallback(async () => {
    if (!bridge || polling.current) return;
    polling.current = true;
    const startedGeneration = generation.current;
    try {
      const result = await bridge.getStatus();
      if (!alive.current || generation.current !== startedGeneration) return;
      if (result.ok) {
        setLoadError(null);
        apply(result.value);
      } else {
        setLoadError(result.error.code === 'cancelled' ? 'command_failed' : result.error.code);
      }
    } catch {
      if (alive.current && generation.current === startedGeneration) setLoadError('command_failed');
    } finally {
      polling.current = false;
    }
  }, [bridge, apply]);

  // Poll while the tab is open; the interval dies with the component.
  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!bridge) return undefined;
    return bridge.onProgress((next) => { if (alive.current) setProgress(next); });
  }, [bridge]);

  // Best effort: the bitrate and upload limit come from the instance when it answers.
  useEffect(() => {
    void fetchStreamingLimits();
  }, [fetchStreamingLimits]);

  // Follow the applied limits until the owner starts editing them.
  useEffect(() => {
    if (!limitsDirty && status?.limits) {
      setMemoryDraft(String(Math.floor(status.limits.memoryGb)));
      setCpuDraft(String(status.limits.cpuCores));
    }
  }, [status?.limits, limitsDirty]);

  const containers = status?.containers ?? [];
  const wslRunning = status?.wslRunning === true;
  const runningCount = containers.filter((c) => c.running).length;
  const allRunning = containers.length > 0 && runningCount === containers.length;
  const stateKey = !wslRunning ? 'wslOff' : allRunning ? 'running' : runningCount > 0 ? 'partial' : 'stopped';
  const busy = pending !== null;

  const run = useCallback(
    async (kind: Pending, action: () => Promise<LocalServerResult<LocalServerStatus>>, done?: string): Promise<boolean> => {
      generation.current += 1;
      setPending(kind);
      setActionError(null);
      setProgress(null);
      let succeeded = false;
      try {
        const result = await action();
        if (!alive.current) return false;
        if (result.ok) {
          apply(result.value);
          succeeded = true;
          if (done) addToast(done, 'success', 2000);
        } else if (result.error.code !== 'cancelled') {
          setActionError(result.error.code);
        }
      } catch {
        if (alive.current) setActionError('command_failed');
      } finally {
        generation.current += 1;
        if (alive.current) {
          setPending(null);
          setProgress(null);
          setDialog(null);
        }
      }
      return succeeded;
    },
    [apply, addToast],
  );

  const handleStart = (): void => {
    if (bridge) void run('start', () => bridge.start());
  };

  const handleConfirmShutdown = (): void => {
    if (!bridge || dialog === null) return;
    if (dialog === 'stack') void run('stop-stack', () => bridge.stop('stack'));
    else void run('stop-wsl', () => bridge.stop('wsl'));
  };

  const hostMaxMemoryGb = status?.host ? Math.floor(status.host.memTotalMb / 1024) : 0;
  const hostCores = status?.host?.cpuCores ?? 0;
  const memoryValue = Number(memoryDraft);
  const cpuValue = Number(cpuDraft);
  const memoryValid = memoryDraft.trim() !== '' && Number.isInteger(memoryValue) && memoryValue >= 1 && memoryValue <= hostMaxMemoryGb;
  const cpuValid = cpuDraft.trim() !== '' && Number.isFinite(cpuValue) && cpuValue >= 1 && cpuValue <= hostCores && (cpuValue * 2) % 1 === 0;
  const limitsEditable = wslRunning && status?.limits != null && status.host != null;

  const handleSaveLimits = (): void => {
    if (!bridge || !memoryValid || !cpuValid) return;
    void run('limits', () => bridge.setLimits({ memoryGb: memoryValue, cpuCores: cpuValue }), t('settings:instance.server.limits.saved'))
      .then((saved) => { if (saved && alive.current) setLimitsDirty(false); });
  };

  const handleUplinkChange = (value: string): void => {
    setUplinkText(value);
    storeUplink(parsePositive(value) === null ? '' : value.trim());
  };

  const bitrateKbps = streamingLimits?.maxBitrateKbps ?? DEFAULT_STREAMING_LIMITS.maxBitrateKbps;
  const maxUploadMb = instanceSettings?.maxUploadSizeMb ?? DEFAULT_MAX_UPLOAD_MB;
  const uplinkMbps = parsePositive(uplinkText);
  const capacity = useMemo(
    () =>
      knownLimits === null
        ? null
        : recommendCapacity({
            memoryGb: knownLimits.memoryGb,
            cpuCores: knownLimits.cpuCores,
            uplinkMbps,
            screenShareKbps: bitrateKbps,
            maxUploadMb,
            diskFreeGb: null,
          }),
    [knownLimits, uplinkMbps, bitrateKbps, maxUploadMb],
  );

  const stackNames = containers.filter((c) => c.running).map((c) => c.name);
  const stackFreedMb = containers.some((c) => c.running && c.memUsageMb !== null)
    ? containers.reduce((sum, c) => sum + (c.running ? (c.memUsageMb ?? 0) : 0), 0)
    : null;
  const wslFreedMb = status?.host ? Math.max(0, status.host.memTotalMb - status.host.memAvailableMb) : null;

  if (!bridge) {
    return <div className="text-sm text-txt-tertiary">{t('settings:instance.server.unavailable')}</div>;
  }

  const header = (
    <div>
      <h2 className="text-title font-semibold text-txt-primary">{t('settings:instance.server.title')}</h2>
      <div className="text-xs text-txt-tertiary mt-1">{t('settings:instance.server.intro')}</div>
    </div>
  );

  if (status === null) {
    return (
      <div className="space-y-4">
        {header}
        {loadError === null ? (
          <div className="text-sm text-txt-tertiary" role="status">{t('settings:instance.server.loading')}</div>
        ) : (
          <div className="rounded-lg bg-accent-rose/10 border border-accent-rose/20 p-3.5 space-y-2" role="alert">
            <div className="text-sm text-txt-danger">{t(`settings:instance.server.errors.${loadError}`)}</div>
            <button
              type="button"
              onClick={() => { void refresh(); }}
              className="px-3 py-1.5 text-sm text-txt-secondary hover:text-txt-primary bg-white/[0.06] hover:bg-white/[0.1] rounded-lg transition-colors"
            >
              {t('settings:instance.server.retry')}
            </button>
          </div>
        )}
      </div>
    );
  }

  const progressText = progress === null
    ? null
    : progress.phase === 'compose-up'
      ? t('settings:instance.server.progress.composeUp')
      : t('settings:instance.server.progress.waiting', { health: t(`settings:instance.server.health.${progress.health}`) });

  const noteText = (note: CapacityNote): string => t(`settings:instance.server.capacity.notes.${note}`);

  return (
    <div className="space-y-6">
      {header}

      {(actionError ?? loadError) !== null && (
        <div className="rounded-lg bg-accent-rose/10 border border-accent-rose/20 p-3.5 text-sm text-txt-danger" role="alert">
          {t(`settings:instance.server.errors.${(actionError ?? loadError) as ErrorCode}`)}
        </div>
      )}

      {/* State */}
      <section className="space-y-2">
        <div className="label-caps text-txt-tertiary">{t('settings:instance.server.state.title')}</div>
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 space-y-3">
          <div className="text-sm text-txt-primary font-medium">{t(`settings:instance.server.state.${stateKey}`)}</div>
          {containers.length === 0 ? (
            <div className="text-xs text-txt-tertiary">{t('settings:instance.server.state.empty')}</div>
          ) : (
            <ul className="space-y-2">
              {containers.map((c) => (
                <li key={c.name} className="flex items-start gap-2.5">
                  <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${c.running ? HEALTH_DOT[c.health] : 'bg-txt-tertiary'}`} aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-sm text-txt-primary font-mono">{c.name}</div>
                    <div className="text-xs text-txt-tertiary">
                      {c.running ? t(`settings:instance.server.health.${c.health}`) : t('settings:instance.server.state.containerOff')}
                      {c.running && c.memUsageMb !== null && c.memLimitMb !== null && (
                        <>
                          {' · '}
                          {t('settings:instance.server.state.memory', {
                            used: f.formatBytes(c.memUsageMb * MB),
                            limit: f.formatBytes(c.memLimitMb * MB),
                          })}
                        </>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {status.host && (
            <div className="text-xs text-txt-tertiary">
              {t('settings:instance.server.state.hostFree', {
                free: f.formatBytes(status.host.memAvailableMb * MB),
                total: f.formatBytes(status.host.memTotalMb * MB),
              })}
            </div>
          )}
          {progressText && <div className="text-xs text-accent-amber" role="status">{progressText}</div>}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleStart}
            disabled={busy || allRunning}
            className="btn-primary px-4 py-2 text-sm font-medium rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {pending === 'start' ? t('settings:instance.server.actions.starting') : t('settings:instance.server.actions.start')}
          </button>
          <button
            type="button"
            onClick={() => setDialog('stack')}
            disabled={busy || !wslRunning || runningCount === 0}
            className="px-4 py-2 text-sm font-medium rounded-lg text-txt-secondary bg-white/[0.06] hover:bg-white/[0.1] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('settings:instance.server.actions.stopStack')}
          </button>
          <button
            type="button"
            onClick={() => setDialog('wsl')}
            disabled={busy || !wslRunning}
            className="px-4 py-2 text-sm font-medium rounded-lg text-txt-danger bg-accent-rose/10 hover:bg-accent-rose/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('settings:instance.server.actions.stopWsl')}
          </button>
        </div>
      </section>

      {/* Monitoring */}
      <ServerMonitoring bridge={bridge} generation={generation} />

      {/* Limits */}
      <section className="space-y-2">
        <div className="label-caps text-txt-tertiary">{t('settings:instance.server.limits.title')}</div>
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 space-y-3">
          {!limitsEditable ? (
            <div className="text-xs text-txt-tertiary">{t('settings:instance.server.limits.unavailable')}</div>
          ) : (
            <>
              <div className="grid grid-cols-1 desktop:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="server-limit-memory" className="block text-xs text-txt-secondary mb-1.5">
                    {t('settings:instance.server.limits.memory')}
                  </label>
                  <input
                    id="server-limit-memory"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={hostMaxMemoryGb}
                    step={1}
                    value={memoryDraft}
                    onChange={(e) => { setMemoryDraft(e.target.value); setLimitsDirty(true); }}
                    className="input-standard w-full"
                  />
                  <div className="text-xs text-txt-tertiary mt-1">
                    {t('settings:instance.server.limits.range', { min: f.formatNumber(1), max: f.formatNumber(hostMaxMemoryGb) })}
                  </div>
                </div>
                <div>
                  <label htmlFor="server-limit-cpu" className="block text-xs text-txt-secondary mb-1.5">
                    {t('settings:instance.server.limits.cpu')}
                  </label>
                  <input
                    id="server-limit-cpu"
                    type="number"
                    inputMode="decimal"
                    min={1}
                    max={hostCores}
                    step={0.5}
                    value={cpuDraft}
                    onChange={(e) => { setCpuDraft(e.target.value); setLimitsDirty(true); }}
                    className="input-standard w-full"
                  />
                  <div className="text-xs text-txt-tertiary mt-1">
                    {t('settings:instance.server.limits.range', { min: f.formatNumber(1), max: f.formatNumber(hostCores) })}
                  </div>
                </div>
              </div>
              <div className="text-xs text-txt-tertiary">{t('settings:instance.server.limits.hint')}</div>
              <button
                type="button"
                onClick={handleSaveLimits}
                disabled={busy || !limitsDirty || !memoryValid || !cpuValid}
                className="btn-primary px-4 py-2 text-sm font-medium rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {pending === 'limits' ? t('settings:instance.server.limits.saving') : t('settings:instance.server.limits.save')}
              </button>
            </>
          )}
        </div>
      </section>

      {/* Capacity */}
      <section className="space-y-2">
        <div className="label-caps text-txt-tertiary">{t('settings:instance.server.capacity.title')}</div>
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 space-y-3">
          <div>
            <label htmlFor="server-uplink" className="block text-xs text-txt-secondary mb-1.5">
              {t('settings:instance.server.capacity.uplink')}
            </label>
            <input
              id="server-uplink"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={uplinkText}
              onChange={(e) => handleUplinkChange(e.target.value)}
              className="input-standard w-full desktop:w-48"
              placeholder={t('settings:instance.server.capacity.uplinkPlaceholder')}
            />
            <div className="text-xs text-txt-tertiary mt-1">{t('settings:instance.server.capacity.uplinkHint')}</div>
          </div>

          {capacity === null || knownLimits === null ? (
            <div className="text-xs text-txt-tertiary">{t('settings:instance.server.capacity.noLimits')}</div>
          ) : (
            <>
              <dl className="grid grid-cols-1 desktop:grid-cols-2 gap-x-6 gap-y-2">
                {([
                  ['users', capacity.users],
                  ['voice', capacity.concurrentVoice],
                  ['screenShares', capacity.screenShares],
                  ['viewers', capacity.viewersPerShare],
                  ['uploads', capacity.concurrentUploads],
                ] as const).map(([key, value]) => (
                  <div key={key} className="flex items-baseline justify-between gap-3">
                    <dt className="text-xs text-txt-secondary">{t(`settings:instance.server.capacity.${key}`)}</dt>
                    <dd className="text-sm text-txt-primary font-medium tabular-nums">{f.formatNumber(value)}</dd>
                  </div>
                ))}
              </dl>
              <div className="text-xs text-txt-secondary">
                {t('settings:instance.server.capacity.limiting', {
                  factor: t(`settings:instance.server.capacity.factors.${capacity.limitingFactor}`),
                })}
              </div>
              <div className="text-xs text-txt-tertiary">
                {t('settings:instance.server.capacity.basis', {
                  memory: f.formatNumber(knownLimits.memoryGb),
                  cores: f.formatNumber(knownLimits.cpuCores),
                  bitrate: f.formatNumber(Math.round(bitrateKbps / 100) / 10),
                  upload: f.formatNumber(maxUploadMb),
                })}
              </div>
              <ul className="space-y-1">
                {capacity.notes.map((note) => (
                  <li key={note} className="text-xs text-txt-tertiary">{noteText(note)}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>

      {dialog !== null && (
        <ShutdownDialog
          kind={dialog}
          names={dialog === 'stack' ? stackNames : containers.map((c) => c.name)}
          freedMb={dialog === 'stack' ? stackFreedMb : wslFreedMb}
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={handleConfirmShutdown}
        />
      )}
    </div>
  );
}
