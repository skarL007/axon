import { useEffect, useMemo, useRef, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { useResourceMonitorStore, type ResourceMetricKey } from '../../stores/resourceMonitorStore';
import { useMotionStore } from '../../stores/motionStore';
import { useUIStore } from '../../stores/uiStore';
import { TelemetrySparkline } from '../modals/instanceSettingsPanels/TelemetrySparkline';

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize?: number;
    jsHeapSizeLimit?: number;
  };
}

function formatMbOrGb(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

function formatCompactPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  return val >= 10 ? `${Math.round(val)}%` : `${val.toFixed(1)}%`;
}

function pickHealthTone(snap: ResourceTelemetrySnapshot | null): {
  dotClass: string;
  labelKey: 'high' | 'moderate' | 'healthy';
} {
  if (!snap) {
    return { dotClass: 'bg-sky-400', labelKey: 'healthy' };
  }
  const peakSys = Math.max(
    snap.cpu.systemPercent,
    snap.ram.systemPercent,
    snap.gpu.systemPercent ?? 0,
  );
  const peakAxon = Math.max(snap.cpu.axonPercent, snap.gpu.axonPercent ?? 0);
  if (peakSys >= 90 || snap.ram.axonBytes >= 1400 * 1024 * 1024) {
    return { dotClass: 'bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.75)]', labelKey: 'high' };
  }
  if (peakSys >= 75 || peakAxon >= 12 || snap.ram.axonBytes >= 700 * 1024 * 1024) {
    return { dotClass: 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.7)]', labelKey: 'moderate' };
  }
  return { dotClass: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]', labelKey: 'healthy' };
}

interface DualMetricRowProps {
  metric: ResourceMetricKey;
  label: string;
  systemPercent: number | null;
  axonPercent: number | null;
  detailLine: string;
  selected: boolean;
  onSelect: () => void;
  totalLabel: string;
  axonLabel: string;
}

function DualMetricRow({
  label,
  systemPercent,
  axonPercent,
  detailLine,
  selected,
  onSelect,
  totalLabel,
  axonLabel,
}: DualMetricRowProps) {
  const sysWidth = systemPercent !== null ? Math.min(100, Math.max(0, systemPercent)) : 0;
  const axonWidth = axonPercent !== null ? Math.min(sysWidth || 100, Math.max(0, axonPercent)) : 0;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full text-left rounded-lg px-2.5 py-2 transition-colors border cursor-pointer ${
        selected
          ? 'bg-white/[0.06] border-sky-400/35'
          : 'bg-white/[0.02] border-white/[0.05] hover:bg-white/[0.04]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-medium">
        <span className="text-txt-primary tracking-wide">{label}</span>
        <div className="flex items-center gap-2 font-mono tabular-nums text-[10.5px]">
          <span className="text-txt-secondary">
            {totalLabel} <strong className="text-txt-primary font-semibold">{formatCompactPct(systemPercent)}</strong>
          </span>
          <span className="text-sky-300 font-semibold">
            {axonLabel} {formatCompactPct(axonPercent)}
          </span>
        </div>
      </div>

      {/* Dual-layer progress meter: system total track + glowing Axon foreground slice */}
      <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden relative">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-slate-400/35 transition-[width] duration-300"
          style={{ width: `${sysWidth}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-sky-400 to-emerald-300 shadow-[0_0_8px_rgba(56,189,248,0.65)] transition-[width] duration-300"
          style={{ width: `${axonWidth}%` }}
        />
      </div>

      <div className="mt-1 text-[10px] text-txt-tertiary font-mono tabular-nums truncate">
        {detailLine}
      </div>
    </button>
  );
}

export interface ResourceMonitorWidgetProps {
  /** 'titlebar' embeds inside Electron's top caption bar; 'floating' renders top-right in web browsers. */
  variant?: 'titlebar' | 'floating';
  className?: string;
}

/**
 * Discreet titlebar telemetry pill and obsidian glass popover comparing
 * whole-system CPU, RAM, and GPU usage against Axon's own isolated slice.
 */
export function ResourceMonitorWidget({
  variant = 'titlebar',
  className = '',
}: ResourceMonitorWidgetProps): JSX.Element | null {
  const { t } = useTranslation(['settings', 'common']);
  const enabled = useResourceMonitorStore((s) => s.enabled);
  const popoverOpen = useResourceMonitorStore((s) => s.popoverOpen);
  const activeMetric = useResourceMonitorStore((s) => s.activeMetric);
  const snapshot = useResourceMonitorStore((s) => s.snapshot);
  const history = useResourceMonitorStore((s) => s.history);
  const browserFps = useResourceMonitorStore((s) => s.browserFps);
  const browserHeapUsedBytes = useResourceMonitorStore((s) => s.browserHeapUsedBytes);
  const browserHeapLimitBytes = useResourceMonitorStore((s) => s.browserHeapLimitBytes);
  const togglePopover = useResourceMonitorStore((s) => s.togglePopover);
  const setPopoverOpen = useResourceMonitorStore((s) => s.setPopoverOpen);
  const setActiveMetric = useResourceMonitorStore((s) => s.setActiveMetric);
  const pushSnapshot = useResourceMonitorStore((s) => s.pushSnapshot);
  const setBrowserSample = useResourceMonitorStore((s) => s.setBrowserSample);

  const reducedMotion = useMotionStore((s) => s.reducedMotion);
  const setReducedMotion = useMotionStore((s) => s.setReducedMotion);
  const openModal = useUIStore((s) => s.openModal);

  const rootRef = useRef<HTMLDivElement>(null);
  const bridge = typeof window !== 'undefined' ? window.backspace?.resourceMonitor : undefined;

  // Desktop Electron telemetry subscription
  useEffect(() => {
    if (!enabled || !bridge) return;
    let active = true;
    const mode = popoverOpen ? 'expanded' : 'compact';
    const unsubscribe = bridge.onUpdate((snap) => {
      if (active) pushSnapshot(snap);
    });
    bridge.subscribe(mode);
    void bridge.getSnapshot().then((snap) => {
      if (active && snap) pushSnapshot(snap);
    }).catch(() => {});
    return () => {
      active = false;
      unsubscribe();
      bridge.subscribe('off');
    };
  }, [enabled, popoverOpen, bridge, pushSnapshot]);

  // Browser fallback sampler (heap + smoothed FPS) when Electron bridge is absent
  useEffect(() => {
    if (!enabled || bridge) return;
    let rafId = 0;
    let frames = 0;
    let lastReport = performance.now();

    const sampleHeap = () => {
      const mem = (performance as PerformanceWithMemory).memory;
      return {
        heapUsedBytes: typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize : null,
        heapLimitBytes: typeof mem?.jsHeapSizeLimit === 'number' ? mem.jsHeapSizeLimit : null,
      };
    };

    setBrowserSample({ fps: null, ...sampleHeap() });

    const tick = (now: number) => {
      frames += 1;
      if (now - lastReport >= 1500) {
        const fps = Math.round((frames * 1000) / (now - lastReport));
        frames = 0;
        lastReport = now;
        setBrowserSample({ fps, ...sampleHeap() });
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [enabled, bridge, setBrowserSample]);

  // Dismiss popover on outside pointerdown or Escape
  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [popoverOpen, setPopoverOpen]);

  const sparklineData = useMemo(() => {
    if (activeMetric === 'cpu') {
      return { system: history.cpuTotal, axon: history.cpuAxon, ceiling: 100 };
    }
    if (activeMetric === 'ram') {
      return { system: history.ramTotal, axon: history.ramAxon, ceiling: 100 };
    }
    return { system: history.gpuTotal, axon: history.gpuAxon, ceiling: 100 };
  }, [activeMetric, history]);

  if (!enabled) return null;

  const { dotClass, labelKey } = pickHealthTone(snapshot);
  const hasDesktopTelemetry = Boolean(bridge);

  const highGpuOrCpu = Boolean(
    snapshot && (snapshot.cpu.systemPercent >= 85 || (snapshot.gpu.systemPercent ?? 0) >= 85),
  );
  const elevatedAxon = Boolean(
    snapshot && (snapshot.cpu.axonPercent >= 12 || snapshot.ram.axonBytes >= 700 * 1024 * 1024),
  );
  const highHostRam = Boolean(snapshot && snapshot.ram.systemPercent >= 88 && !elevatedAxon);

  const gpuDisplayPct = snapshot?.gpu.available
    ? formatCompactPct(snapshot.gpu.systemPercent)
    : '—';
  const gpuAxonPct = snapshot?.gpu.available
    ? formatCompactPct(snapshot.gpu.axonPercent)
    : '—';

  const containerClass =
    variant === 'floating'
      ? `fixed bottom-3 right-3 z-40 ${className}`
      : `relative flex items-center titlebar-no-drag ${className}`;

  return (
    <div ref={rootRef} className={containerClass} data-resource-monitor="true">
      <button
        type="button"
        onClick={togglePopover}
        aria-expanded={popoverOpen}
        aria-label={t('settings:monitor.title')}
        data-resource-monitor-pill="true"
        className="h-[22px] px-2.5 rounded-full bg-white/[0.045] hover:bg-white/[0.085] border border-white/[0.08] transition-colors flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-txt-secondary cursor-pointer"
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
        {hasDesktopTelemetry ? (
          snapshot ? (
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span>
                <span className="text-txt-tertiary">CPU</span>{' '}
                <span className="text-txt-primary">{Math.round(snapshot.cpu.systemPercent)}%</span>
                <span className="text-sky-300/90 hidden md:inline">/{formatCompactPct(snapshot.cpu.axonPercent)}</span>
              </span>
              <span className="text-white/20" aria-hidden="true">·</span>
              <span>
                <span className="text-txt-tertiary">RAM</span>{' '}
                <span className="text-txt-primary">{Math.round(snapshot.ram.systemPercent)}%</span>
                <span className="text-sky-300/90 hidden sm:inline">/{formatMbOrGb(snapshot.ram.axonBytes)}</span>
              </span>
              <span className="text-white/20 hidden sm:inline" aria-hidden="true">·</span>
              <span className="hidden sm:inline">
                <span className="text-txt-tertiary">GPU</span>{' '}
                <span className="text-txt-primary">{gpuDisplayPct}</span>
                {snapshot.gpu.available && (
                  <span className="text-emerald-300/90 hidden md:inline">/{gpuAxonPct}</span>
                )}
              </span>
            </span>
          ) : (
            <span className="text-txt-tertiary">{t('settings:monitor.sampling')}</span>
          )
        ) : (
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span>
              <span className="text-txt-tertiary">FPS</span>{' '}
              <span className="text-txt-primary">{browserFps ?? '—'}</span>
            </span>
            {browserHeapUsedBytes !== null && (
              <>
                <span className="text-white/20" aria-hidden="true">·</span>
                <span>
                  <span className="text-txt-tertiary">HEAP</span>{' '}
                  <span className="text-sky-300">{formatMbOrGb(browserHeapUsedBytes)}</span>
                </span>
              </>
            )}
          </span>
        )}
      </button>

      {popoverOpen && (
        <div
          role="dialog"
          aria-label={t('settings:monitor.title')}
          data-resource-monitor-popover="true"
          className={`absolute ${
            variant === 'floating' ? 'bottom-8 right-0' : 'top-7 right-0'
          } w-[336px] max-w-[calc(100vw-24px)] rounded-xl border border-white/[0.1] bg-[#0c0e18]/95 backdrop-blur-xl shadow-[0_24px_60px_-14px_rgba(0,0,0,0.88),0_0_28px_-12px_rgba(56,189,248,0.28)] p-3.5 z-[300] space-y-3 text-left`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
                <span className="text-xs font-semibold text-txt-primary tracking-wide">
                  {t('settings:monitor.title')}
                </span>
              </div>
              <div className="text-[10.5px] text-txt-tertiary truncate mt-0.5">
                {snapshot?.gpu.adapterName ?? t('settings:monitor.legend')}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              aria-label={t('common:actions.close')}
              className="w-6 h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          {hasDesktopTelemetry && snapshot ? (
            <>
              <div className="space-y-1.5">
                <DualMetricRow
                  metric="cpu"
                  label={t('settings:monitor.metrics.cpu')}
                  systemPercent={snapshot.cpu.systemPercent}
                  axonPercent={snapshot.cpu.axonPercent}
                  detailLine={t('settings:monitor.details.cpu', { cores: snapshot.cpu.cores })}
                  selected={activeMetric === 'cpu'}
                  onSelect={() => setActiveMetric('cpu')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
                <DualMetricRow
                  metric="ram"
                  label={t('settings:monitor.metrics.ram')}
                  systemPercent={snapshot.ram.systemPercent}
                  axonPercent={snapshot.ram.axonPercent}
                  detailLine={t('settings:monitor.details.ram', {
                    axon: formatMbOrGb(snapshot.ram.axonBytes),
                    used: formatMbOrGb(snapshot.ram.usedBytes),
                    total: formatMbOrGb(snapshot.ram.totalBytes),
                  })}
                  selected={activeMetric === 'ram'}
                  onSelect={() => setActiveMetric('ram')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
                <DualMetricRow
                  metric="gpu"
                  label={t('settings:monitor.metrics.gpu')}
                  systemPercent={snapshot.gpu.systemPercent}
                  axonPercent={snapshot.gpu.axonPercent}
                  detailLine={
                    snapshot.gpu.available
                      ? t('settings:monitor.details.gpuVram', {
                          axonVram: formatMbOrGb(snapshot.gpu.axonVramBytes),
                          totalVram: formatMbOrGb(snapshot.gpu.vramUsedBytes),
                        })
                      : snapshot.gpu.source === 'electron-gpu-proc'
                        ? t('settings:monitor.details.gpuProc', {
                            axonVram: formatMbOrGb(snapshot.gpu.axonVramBytes),
                          })
                        : t('settings:monitor.details.gpuUnavailable')
                  }
                  selected={activeMetric === 'gpu'}
                  onSelect={() => setActiveMetric('gpu')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
              </div>

              {/* Dual-series live trend chart (reuses TelemetrySparkline) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] text-txt-tertiary">
                  <span>{t('settings:monitor.trendTitle', { metric: activeMetric.toUpperCase() })}</span>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-0.5 rounded bg-slate-300 inline-block" />
                      {t('settings:monitor.systemShort')}
                    </span>
                    <span className="inline-flex items-center gap-1 text-sky-300">
                      <span className="w-2 h-0.5 rounded bg-sky-400 inline-block" />
                      {t('common:appName')}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <TelemetrySparkline
                    values={sparklineData.system}
                    ceiling={sparklineData.ceiling}
                    ariaLabel={`${activeMetric.toUpperCase()} ${t('settings:monitor.systemShort')}`}
                    colorClass="text-slate-300"
                  />
                  <TelemetrySparkline
                    values={sparklineData.axon}
                    ceiling={sparklineData.ceiling}
                    ariaLabel={`${activeMetric.toUpperCase()} ${t('common:appName')}`}
                    colorClass="text-sky-400"
                  />
                </div>
              </div>

              {/* Axon per-process breakdown */}
              {snapshot.processes.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-txt-tertiary">
                    {t('settings:monitor.processesTitle')}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {snapshot.processes.slice(0, 4).map((proc) => (
                      <div
                        key={proc.key}
                        className="rounded-md bg-white/[0.025] border border-white/[0.04] px-2 py-1 flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums"
                      >
                        <span className="text-txt-secondary truncate">
                          {t(`settings:monitor.processBuckets.${proc.key}`)}
                        </span>
                        <span className="text-txt-primary shrink-0">
                          {formatMbOrGb(proc.ramBytes)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Intelligent contextual insight */}
              <div className="rounded-lg bg-white/[0.03] border border-white/[0.05] px-2.5 py-2 flex items-center justify-between gap-2">
                <span className="text-[11px] text-txt-secondary leading-snug">
                  {highGpuOrCpu
                    ? t('settings:monitor.tips.highLoad')
                    : elevatedAxon
                      ? t('settings:monitor.tips.elevatedAxon')
                      : highHostRam
                        ? t('settings:monitor.tips.highRam')
                        : t(`settings:monitor.status.${labelKey}`)}
                </span>
                {highGpuOrCpu && !reducedMotion && (
                  <button
                    type="button"
                    onClick={() => setReducedMotion(true)}
                    className="shrink-0 px-2 py-1 rounded-md text-[10px] font-medium bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 transition-colors cursor-pointer"
                  >
                    {t('settings:monitor.tips.reduceMotionAction')}
                  </button>
                )}
                {!highGpuOrCpu && elevatedAxon && (
                  <button
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      openModal('userSettings', { tab: 'voice' });
                    }}
                    className="shrink-0 px-2 py-1 rounded-md text-[10px] font-medium bg-sky-500/20 text-sky-200 hover:bg-sky-500/30 transition-colors cursor-pointer"
                  >
                    {t('settings:monitor.tips.voiceSettingsAction')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-2 text-xs text-txt-secondary">
              <div className="rounded-lg bg-white/[0.03] border border-white/[0.05] p-2.5 space-y-1 font-mono tabular-nums">
                <div className="flex justify-between">
                  <span className="text-txt-tertiary">{t('settings:monitor.browserFps')}</span>
                  <span className="text-txt-primary">{browserFps ?? '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-txt-tertiary">{t('settings:monitor.browserHeap')}</span>
                  <span className="text-sky-300">
                    {browserHeapUsedBytes !== null
                      ? `${formatMbOrGb(browserHeapUsedBytes)} / ${formatMbOrGb(browserHeapLimitBytes)}`
                      : '—'}
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-txt-tertiary leading-relaxed">
                {t('settings:monitor.browserNote')}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
