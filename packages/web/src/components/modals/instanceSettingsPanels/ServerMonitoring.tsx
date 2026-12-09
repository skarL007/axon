import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormatters } from '../../../i18n/formatters';
import { TelemetrySparkline } from './TelemetrySparkline';

/**
 * The "Monitoring" section of the Server tab: per-container RAM and CPU
 * history, the voice watchdog's recent events and the age of the newest
 * database backup. Read-only; everything comes from
 * `window.backspace.localServer.getTelemetry()`. It polls every 15 s while
 * mounted (the parent only mounts it while the tab is open) and the main
 * process keeps the history, so reopening the tab shows earlier readings.
 * See docs/systems/admin.md ("Server tab").
 */

const TELEMETRY_POLL_MS = 15_000;
/** A backup older than this many hours raises the alert. */
export const BACKUP_MAX_AGE_HOURS = 26;
const MB = 1024 * 1024;
const MAX_ERROR_CODE: Exclude<LocalServerErrorCode, 'cancelled'> = 'command_failed';

type ErrorCode = Exclude<LocalServerErrorCode, 'cancelled'>;

const LEVEL_TEXT: Record<LocalServerEventLevel, string> = {
  info: 'text-txt-secondary',
  warn: 'text-accent-amber',
  error: 'text-txt-danger',
};

const LEVEL_DOT: Record<LocalServerEventLevel, string> = {
  info: 'bg-accent-sky',
  warn: 'bg-accent-amber',
  error: 'bg-accent-rose',
};

interface ServerMonitoringProps {
  bridge: LocalServerBridge;
  /** The panel's action counter: an answer that began under an older value is dropped. */
  generation: MutableRefObject<number>;
}

export function ServerMonitoring({ bridge, generation }: ServerMonitoringProps) {
  const { t } = useTranslation(['settings']);
  const f = useFormatters();
  const [telemetry, setTelemetry] = useState<LocalServerTelemetry | null>(null);
  const [error, setError] = useState<ErrorCode | null>(null);
  const polling = useRef(false);
  const alive = useRef(true);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    const startedGeneration = generation.current;
    try {
      const result = await bridge.getTelemetry();
      if (!alive.current || generation.current !== startedGeneration) return;
      if (result.ok) {
        setError(null);
        setTelemetry(result.value);
        setNow(Date.now());
      } else {
        setError(result.error.code === 'cancelled' ? MAX_ERROR_CODE : result.error.code);
      }
    } catch {
      if (alive.current && generation.current === startedGeneration) setError(MAX_ERROR_CODE);
    } finally {
      polling.current = false;
    }
  }, [bridge, generation]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, TELEMETRY_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  const title = <div className="label-caps text-txt-tertiary">{t('settings:instance.server.monitoring.title')}</div>;

  if (telemetry === null) {
    return (
      <section className="space-y-2">
        {title}
        {error === null ? (
          <div className="text-xs text-txt-tertiary" role="status">{t('settings:instance.server.monitoring.loading')}</div>
        ) : (
          <div className="rounded-lg bg-accent-rose/10 border border-accent-rose/20 p-3.5 space-y-2" role="alert">
            <div className="text-sm text-txt-danger">{t(`settings:instance.server.errors.${error}`)}</div>
            <button
              type="button"
              onClick={() => { void refresh(); }}
              className="px-3 py-1.5 text-sm text-txt-secondary hover:text-txt-primary bg-white/[0.06] hover:bg-white/[0.1] rounded-lg transition-colors"
            >
              {t('settings:instance.server.retry')}
            </button>
          </div>
        )}
      </section>
    );
  }

  const events = [...telemetry.events].reverse();
  const backup = telemetry.backup;
  const backupOverdue = backup !== null && (backup.newestAgeHours === null || backup.newestAgeHours > BACKUP_MAX_AGE_HOURS);

  return (
    <section className="space-y-2">
      {title}
      {error !== null && (
        <div className="rounded-lg bg-accent-rose/10 border border-accent-rose/20 p-3 text-xs text-txt-danger" role="alert">
          {t(`settings:instance.server.errors.${error}`)}
        </div>
      )}
      <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 space-y-4">
        {telemetry.containers.length === 0 ? (
          <div className="text-xs text-txt-tertiary">{t('settings:instance.server.monitoring.noContainers')}</div>
        ) : (
          <ul className="space-y-4">
            {telemetry.containers.map((c) => {
              const series = telemetry.history.flatMap((sample) => {
                const found = sample.containers.find((entry) => entry.name === c.name);
                return found ? [found] : [];
              });
              const ramValues = series.map((entry) => entry.memUsageMb);
              const cpuValues = series.map((entry) => entry.cpuPercent);
              const ramCeiling = Math.max(c.memLimitMb ?? 0, ...ramValues, 1);
              const cpuCeiling = Math.max(100, ...cpuValues);
              const ramLabel = t('settings:instance.server.monitoring.chartAria', {
                metric: t('settings:instance.server.monitoring.ram'),
                name: c.name,
                current: c.memUsageMb === null ? '-' : f.formatBytes(c.memUsageMb * MB),
                peak: f.formatBytes(Math.max(0, ...ramValues) * MB),
                samples: f.formatNumber(series.length),
              });
              const cpuLabel = t('settings:instance.server.monitoring.chartAria', {
                metric: t('settings:instance.server.monitoring.cpu'),
                name: c.name,
                current: c.cpuPercent === null ? '-' : f.formatPercent(c.cpuPercent),
                peak: f.formatPercent(Math.max(0, ...cpuValues)),
                samples: f.formatNumber(series.length),
              });
              const uptimeSeconds = c.startedAt === null ? null : Math.max(0, (now - Date.parse(c.startedAt)) / 1000);
              return (
                <li key={c.name} className="space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="text-sm text-txt-primary font-mono">{c.name}</span>
                    <span className="text-xs text-txt-tertiary">
                      {c.running && uptimeSeconds !== null
                        ? t('settings:instance.server.monitoring.uptime', { duration: f.formatDuration(uptimeSeconds) })
                        : t('settings:instance.server.state.containerOff')}
                      {c.restartCount !== null && (
                        <>
                          {' · '}
                          {t('settings:instance.server.monitoring.restarts', { value: f.formatNumber(c.restartCount) })}
                        </>
                      )}
                    </span>
                  </div>
                  {!c.running ? null : (
                    <div className="grid grid-cols-1 desktop:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="text-txt-secondary">{t('settings:instance.server.monitoring.ram')}</span>
                          <span className="text-txt-primary tabular-nums">
                            {c.memUsageMb === null ? '-' : f.formatBytes(c.memUsageMb * MB)}
                          </span>
                        </div>
                        <TelemetrySparkline values={ramValues} ceiling={ramCeiling} ariaLabel={ramLabel} colorClass="text-accent-sky" />
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="text-txt-secondary">{t('settings:instance.server.monitoring.cpu')}</span>
                          <span className="text-txt-primary tabular-nums">
                            {c.cpuPercent === null ? '-' : f.formatPercent(c.cpuPercent)}
                          </span>
                        </div>
                        <TelemetrySparkline values={cpuValues} ceiling={cpuCeiling} ariaLabel={cpuLabel} colorClass="text-accent-lavender" />
                      </div>
                    </div>
                  )}
                  {c.running && series.length < 2 && (
                    <div className="text-xs text-txt-tertiary">{t('settings:instance.server.monitoring.collecting')}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="space-y-1.5">
          <div className="text-xs text-txt-secondary">{t('settings:instance.server.monitoring.events.title')}</div>
          {events.length === 0 ? (
            <div className="text-xs text-txt-tertiary">{t('settings:instance.server.monitoring.events.empty')}</div>
          ) : (
            <ul className="space-y-1" aria-label={t('settings:instance.server.monitoring.events.title')}>
              {events.map((event, index) => (
                <li key={`${event.at}-${index}`} data-level={event.level} className={`flex items-start gap-2 text-xs ${LEVEL_TEXT[event.level]}`}>
                  <span className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${LEVEL_DOT[event.level]}`} aria-hidden="true" />
                  <span className="shrink-0 tabular-nums text-txt-tertiary">{f.formatDateTime(Date.parse(event.at))}</span>
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{t(`settings:instance.server.monitoring.events.kinds.${event.kind}`)}</span>
                    {' · '}
                    {event.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {backup !== null && (
          <div
            className={backupOverdue
              ? 'rounded-lg bg-accent-amber/10 border border-accent-amber/20 p-3 text-xs text-accent-amber'
              : 'text-xs text-txt-secondary'}
            role={backupOverdue ? 'alert' : undefined}
          >
            {backup.newestAgeHours === null
              ? t('settings:instance.server.monitoring.backup.none')
              : t('settings:instance.server.monitoring.backup.age', {
                  hours: f.formatNumber(backup.newestAgeHours),
                  files: f.formatNumber(backup.count),
                })}
            {backupOverdue && (
              <>
                {' '}
                {t('settings:instance.server.monitoring.backup.overdue', { max: f.formatNumber(BACKUP_MAX_AGE_HOURS) })}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
