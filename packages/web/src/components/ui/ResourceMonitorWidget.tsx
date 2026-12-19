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

interface NavigatorWithMemory extends Navigator {
  deviceMemory?: number;
}

interface BrowserGpuInfo {
  renderer: string | null;
  hardwareAccelerated: boolean | null;
}

const SOFTWARE_GPU_RE = /swiftshader|llvmpipe|microsoft basic render|software rasterizer|subzero/i;
let cachedBrowserGpu: BrowserGpuInfo | null = null;

function cleanWebGlRenderer(raw: string): string {
  const angleMatch = /^ANGLE\s*\(([^,]+),\s*(.+?)(?:\s+Direct3D|\s+OpenGL|\s+Vulkan|\s+vs_|\s*,|$)/i.exec(raw);
  if (angleMatch?.[2]) {
    return angleMatch[2].replace(/\s*\(0x[0-9a-f]+\)/gi, '').trim();
  }
  return raw.replace(/\s*\(0x[0-9a-f]+\)/gi, '').trim();
}

/**
 * Lazily detects the active WebGL GPU adapter once and immediately releases
 * the temporary context so no GPU memory is held open.
 */
function detectBrowserGpuInfo(): BrowserGpuInfo {
  if (cachedBrowserGpu) return cachedBrowserGpu;
  if (typeof document === 'undefined') {
    return { renderer: null, hardwareAccelerated: null };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as
      | WebGLRenderingContext
      | WebGL2RenderingContext
      | null;
    if (!gl) {
      cachedBrowserGpu = { renderer: null, hardwareAccelerated: null };
      return cachedBrowserGpu;
    }
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    const rawRenderer = debugExt
      ? (gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) as string | null)
      : (gl.getParameter(gl.RENDERER) as string | null);
    gl.getExtension('WEBGL_lose_context')?.loseContext();

    if (typeof rawRenderer === 'string' && rawRenderer.trim().length > 0) {
      const cleaned = cleanWebGlRenderer(rawRenderer);
      cachedBrowserGpu = {
        renderer: cleaned,
        hardwareAccelerated: !SOFTWARE_GPU_RE.test(rawRenderer),
      };
      return cachedBrowserGpu;
    }
  } catch {
    // WebGL disabled or unavailable (e.g., jsdom / privacy-hardened browser)
  }
  cachedBrowserGpu = { renderer: null, hardwareAccelerated: null };
  return cachedBrowserGpu;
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

const HEALTH_DOT_CLASSES: Record<'idle' | 'healthy' | 'moderate' | 'high', string> = {
  idle: 'bg-sky-400',
  healthy: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]',
  moderate: 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.7)]',
  high: 'bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.75)]',
};

function pickHealthTone(
  snap: ResourceTelemetrySnapshot | null,
  hasDesktop: boolean,
  threadLoad: number | null,
  fps: number | null,
): { dotClass: string; labelKey: 'high' | 'moderate' | 'healthy' } {
  if (hasDesktop) {
    if (!snap) return { dotClass: HEALTH_DOT_CLASSES.idle, labelKey: 'healthy' };
    const peakSys = Math.max(snap.cpu.systemPercent, snap.ram.systemPercent, snap.gpu.systemPercent ?? 0);
    const peakAxon = Math.max(snap.cpu.axonPercent, snap.gpu.axonPercent ?? 0);
    if (peakSys >= 90 || snap.ram.axonBytes >= 1400 * 1024 * 1024) {
      return { dotClass: HEALTH_DOT_CLASSES.high, labelKey: 'high' };
    }
    if (peakSys >= 75 || peakAxon >= 12 || snap.ram.axonBytes >= 700 * 1024 * 1024) {
      return { dotClass: HEALTH_DOT_CLASSES.moderate, labelKey: 'moderate' };
    }
    return { dotClass: HEALTH_DOT_CLASSES.healthy, labelKey: 'healthy' };
  }

  if (fps === null && threadLoad === null) {
    return { dotClass: HEALTH_DOT_CLASSES.idle, labelKey: 'healthy' };
  }
  if ((fps !== null && fps < 30) || (threadLoad !== null && threadLoad >= 60)) {
    return { dotClass: HEALTH_DOT_CLASSES.high, labelKey: 'high' };
  }
  if ((fps !== null && fps < 48) || (threadLoad !== null && threadLoad >= 30)) {
    return { dotClass: HEALTH_DOT_CLASSES.moderate, labelKey: 'moderate' };
  }
  return { dotClass: HEALTH_DOT_CLASSES.healthy, labelKey: 'healthy' };
}

interface MetricRowProps {
  label: string;
  systemPercent: number | null;
  axonPercent: number | null;
  primaryRight?: string;
  detailLine: string;
  selected: boolean;
  onSelect: () => void;
  totalLabel: string;
  axonLabel: string;
}

function MetricRow({
  label,
  systemPercent,
  axonPercent,
  primaryRight,
  detailLine,
  selected,
  onSelect,
  totalLabel,
  axonLabel,
}: MetricRowProps) {
  const sysWidth = systemPercent !== null ? Math.min(100, Math.max(0, systemPercent)) : 0;
  const fillPercent = axonPercent !== null ? Math.min(100, Math.max(0, axonPercent)) : 0;
  const dualMode = systemPercent !== null;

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
        {dualMode ? (
          <div className="flex items-center gap-2 font-mono tabular-nums text-[10.5px]">
            <span className="text-txt-secondary">
              {totalLabel} <strong className="text-txt-primary font-semibold">{formatCompactPct(systemPercent)}</strong>
            </span>
            <span className="text-sky-300 font-semibold">
              {axonLabel} {formatCompactPct(axonPercent)}
            </span>
          </div>
        ) : (
          <span className="font-mono tabular-nums text-[10.5px] text-sky-300 font-semibold">
            {primaryRight ?? formatCompactPct(axonPercent)}
          </span>
        )}
      </div>

      {/* Single or dual-layer meter track */}
      <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden relative">
        {dualMode && (
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-slate-400/35 transition-[width] duration-300"
            style={{ width: `${sysWidth}%` }}
          />
        )}
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-sky-400 to-emerald-300 shadow-[0_0_8px_rgba(56,189,248,0.65)] transition-[width] duration-300"
          style={{ width: `${dualMode ? Math.min(sysWidth || 100, fillPercent) : fillPercent}%` }}
        />
      </div>

      <div className="mt-1 text-[10px] text-txt-tertiary font-mono tabular-nums truncate">
        {detailLine}
      </div>
    </button>
  );
}

export interface ResourceMonitorWidgetProps {
  /** 'titlebar' embeds inside Electron's top caption bar; 'sidebar' docks discreetly in browser sidebar. */
  variant?: 'titlebar' | 'sidebar' | 'floating';
  className?: string;
}

/**
 * Discreet performance monitor pill and obsidian glass popover.
 * In Electron, compares system-wide CPU/RAM/GPU usage against Axon's isolated processes;
 * in web browsers, samples real sandboxed tab metrics (main-thread CPU load, JS heap, WebGL GPU & FPS).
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
  const browserFrameTimeMs = useResourceMonitorStore((s) => s.browserFrameTimeMs);
  const browserThreadLoadPercent = useResourceMonitorStore((s) => s.browserThreadLoadPercent);
  const browserCores = useResourceMonitorStore((s) => s.browserCores);
  const browserDeviceMemoryGb = useResourceMonitorStore((s) => s.browserDeviceMemoryGb);
  const browserHeapUsedBytes = useResourceMonitorStore((s) => s.browserHeapUsedBytes);
  const browserHeapLimitBytes = useResourceMonitorStore((s) => s.browserHeapLimitBytes);
  const browserGpuRenderer = useResourceMonitorStore((s) => s.browserGpuRenderer);
  const browserHardwareAccelerated = useResourceMonitorStore((s) => s.browserHardwareAccelerated);
  const browserHistory = useResourceMonitorStore((s) => s.browserHistory);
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

  // Browser sandbox sampler: adaptive main-thread busy % (240Hz-safe), JS heap %, WebGL GPU & FPS
  useEffect(() => {
    if (!enabled || bridge) return;
    let rafId = 0;
    let probeIntervalId = 0;
    let probeTimeoutId = 0;
    let frames = 0;
    let longtaskMs = 0;
    let overrunMs = 0;
    let loopLagMs = 0;
    let nominalFrameMs = 16.67;
    let windowStart = performance.now();
    let prevFrameAt = windowStart;
    const gpuInfo = detectBrowserGpuInfo();

    const readStaticAndHeap = () => {
      const mem = (performance as PerformanceWithMemory).memory;
      const nav = navigator as NavigatorWithMemory;
      return {
        heapUsedBytes: typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize : null,
        heapLimitBytes: typeof mem?.jsHeapSizeLimit === 'number' ? mem.jsHeapSizeLimit : null,
        cores: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
        deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
        gpuRenderer: gpuInfo.renderer,
        hardwareAccelerated: gpuInfo.hardwareAccelerated,
      };
    };

    setBrowserSample({
      fps: null,
      frameTimeMs: null,
      threadLoadPercent: null,
      ...readStaticAndHeap(),
    });

    let observer: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longtaskMs += entry.duration;
          }
        });
        observer.observe({ type: 'longtask', buffered: false });
      } catch {
        observer = null;
      }
    }

    const startLagProbe = () => {
      if (probeIntervalId) return;
      probeIntervalId = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        const scheduledAt = performance.now();
        probeTimeoutId = window.setTimeout(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          loopLagMs += Math.max(0, performance.now() - scheduledAt);
        }, 0);
      }, 300);
    };

    const stopLagProbe = () => {
      if (probeIntervalId) {
        window.clearInterval(probeIntervalId);
        probeIntervalId = 0;
      }
      if (probeTimeoutId) {
        window.clearTimeout(probeTimeoutId);
        probeTimeoutId = 0;
      }
    };

    const tick = (now: number) => {
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        return;
      }
      frames += 1;
      const frameDelta = Math.min(250, Math.max(0, now - prevFrameAt));
      prevFrameAt = now;
      if (frameDelta >= 3.2 && frameDelta <= 17.5) {
        nominalFrameMs = Math.min(nominalFrameMs, Math.max(3.5, frameDelta));
      }
      overrunMs += Math.max(0, frameDelta - nominalFrameMs * 1.4);

      const elapsed = now - windowStart;
      if (elapsed >= 1500) {
        const fps = Math.max(1, Math.round((frames * 1000) / elapsed));
        const frameTimeMs = Math.round((elapsed / frames) * 10) / 10;
        const busyMs = Math.max(longtaskMs, overrunMs, loopLagMs);
        const threadLoadPercent = Math.min(100, Math.round((busyMs / elapsed) * 1000) / 10);

        frames = 0;
        longtaskMs = 0;
        overrunMs = 0;
        loopLagMs = 0;
        windowStart = now;

        setBrowserSample({
          fps,
          frameTimeMs,
          threadLoadPercent,
          ...readStaticAndHeap(),
        });
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        stopLagProbe();
        return;
      }
      frames = 0;
      longtaskMs = 0;
      overrunMs = 0;
      loopLagMs = 0;
      windowStart = performance.now();
      prevFrameAt = windowStart;
      startLagProbe();
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    if (typeof document === 'undefined' || !document.hidden) {
      startLagProbe();
      rafId = window.requestAnimationFrame(tick);
    }
    document?.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      stopLagProbe();
      observer?.disconnect();
      document?.removeEventListener('visibilitychange', onVisibilityChange);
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

  const hasDesktopTelemetry = Boolean(bridge);

  const sparklineData = useMemo(() => {
    if (hasDesktopTelemetry) {
      if (activeMetric === 'cpu') {
        return { system: history.cpuTotal, axon: history.cpuAxon, ceiling: 100 };
      }
      if (activeMetric === 'ram') {
        return { system: history.ramTotal, axon: history.ramAxon, ceiling: 100 };
      }
      return { system: history.gpuTotal, axon: history.gpuAxon, ceiling: 100 };
    }

    if (activeMetric === 'cpu') {
      return { system: null, axon: browserHistory.cpuThread, ceiling: 100 };
    }
    if (activeMetric === 'ram') {
      return { system: null, axon: browserHistory.ramPercent, ceiling: 100 };
    }
    const fpsCeiling = Math.max(60, ...browserHistory.fps);
    return { system: null, axon: browserHistory.fps, ceiling: fpsCeiling };
  }, [hasDesktopTelemetry, activeMetric, history, browserHistory]);

  if (!enabled) return null;

  const { dotClass, labelKey } = pickHealthTone(
    snapshot,
    hasDesktopTelemetry,
    browserThreadLoadPercent,
    browserFps,
  );

  const highGpuOrCpu = Boolean(
    hasDesktopTelemetry
      ? snapshot && (snapshot.cpu.systemPercent >= 85 || (snapshot.gpu.systemPercent ?? 0) >= 85)
      : (browserFps !== null && browserFps < 40) || (browserThreadLoadPercent !== null && browserThreadLoadPercent >= 35),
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

  const browserHeapPct =
    browserHeapUsedBytes !== null && browserHeapLimitBytes && browserHeapLimitBytes > 0
      ? Math.min(100, (browserHeapUsedBytes / browserHeapLimitBytes) * 100)
      : null;
  const browserFpsCeiling = Math.max(60, ...browserHistory.fps, browserFps ?? 60);
  const browserFpsBarPct =
    browserFps !== null ? Math.min(100, Math.round((browserFps / browserFpsCeiling) * 100)) : null;

  const containerClass =
    variant === 'sidebar'
      ? `hidden desktop:block relative px-2.5 pt-2 pb-1.5 border-b border-beam/[0.07] ${className}`
      : variant === 'floating'
        ? `fixed bottom-3 right-3 z-40 ${className}`
        : `relative flex items-center titlebar-no-drag ${className}`;

  const popoverPositionClass =
    variant === 'sidebar'
      ? 'bottom-full left-0 mb-2'
      : variant === 'floating'
        ? 'bottom-8 right-0'
        : 'top-7 right-0';

  return (
    <div ref={rootRef} className={containerClass} data-resource-monitor="true">
      <button
        type="button"
        onClick={togglePopover}
        aria-expanded={popoverOpen}
        data-resource-monitor-pill="true"
        className={`px-2.5 rounded-full bg-white/[0.045] hover:bg-white/[0.085] border border-white/[0.08] transition-colors flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-txt-secondary cursor-pointer ${
          variant === 'sidebar' ? 'w-full h-6 justify-between' : 'h-[22px]'
        }`}
      >
        <span className="sr-only">{t('settings:monitor.title')}</span>
        <span className="flex items-center gap-2 min-w-0">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
          {hasDesktopTelemetry ? (
            snapshot ? (
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <span>
                  <span className="text-txt-tertiary">CPU</span>{' '}
                  <span className="text-txt-primary">{Math.round(snapshot.cpu.systemPercent)}%</span>
                  <span className="text-sky-300/90 hidden desktop:inline">/{formatCompactPct(snapshot.cpu.axonPercent)}</span>
                </span>
                <span className="text-white/20" aria-hidden="true">·</span>
                <span>
                  <span className="text-txt-tertiary">RAM</span>{' '}
                  <span className="text-txt-primary">{Math.round(snapshot.ram.systemPercent)}%</span>
                  <span className="text-sky-300/90 hidden desktop:inline">/{formatCompactPct(snapshot.ram.axonPercent)}</span>
                </span>
                <span className="text-white/20 hidden desktop:inline" aria-hidden="true">·</span>
                <span className="hidden desktop:inline">
                  <span className="text-txt-tertiary">GPU</span>{' '}
                  <span className="text-txt-primary">{gpuDisplayPct}</span>
                  {snapshot.gpu.available && (
                    <span className="text-emerald-300/90 hidden desktop:inline">/{gpuAxonPct}</span>
                  )}
                </span>
              </span>
            ) : (
              <span className="text-txt-tertiary">{t('settings:monitor.sampling')}</span>
            )
          ) : (
            <span className="flex items-center gap-1.5 whitespace-nowrap truncate">
              <span>
                <span className="text-txt-tertiary">UI</span>{' '}
                <span className="text-sky-300">{formatCompactPct(browserThreadLoadPercent)}</span>
              </span>
              {browserHeapUsedBytes !== null && (
                <>
                  <span className="text-white/20" aria-hidden="true">·</span>
                  <span>
                    <span className="text-txt-tertiary">JS</span>{' '}
                    <span className="text-txt-primary">
                      {browserHeapPct !== null
                        ? formatCompactPct(browserHeapPct)
                        : formatMbOrGb(browserHeapUsedBytes)}
                    </span>
                  </span>
                </>
              )}
              <span className="text-white/20" aria-hidden="true">·</span>
              <span>
                <span className="text-txt-tertiary">FPS</span>{' '}
                <span className="text-emerald-300">{browserFps !== null ? `${browserFps}` : '—'}</span>
              </span>
            </span>
          )}
        </span>
        {variant === 'sidebar' && (
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            className={`shrink-0 text-txt-tertiary transition-transform ${popoverOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          >
            <path d="M6 15l6-6 6 6" />
          </svg>
        )}
      </button>

      {popoverOpen && (
        <div
          role="dialog"
          aria-label={t('settings:monitor.title')}
          data-resource-monitor-popover="true"
          className={`absolute ${popoverPositionClass} w-[336px] max-w-[calc(100*var(--app-vw)-24px)] rounded-xl border border-white/[0.1] bg-[#0c0e18]/95 backdrop-blur-xl shadow-[0_24px_60px_-14px_rgba(0,0,0,0.88),0_0_28px_-12px_rgba(56,189,248,0.28)] p-3.5 z-[300] space-y-3 text-left`}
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
                {hasDesktopTelemetry
                  ? (snapshot?.gpu.adapterName ?? t('settings:monitor.legend'))
                  : (browserGpuRenderer ?? t('settings:monitor.browser.subtitle'))}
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
                <MetricRow
                  label={t('settings:monitor.metrics.cpu')}
                  systemPercent={snapshot.cpu.systemPercent}
                  axonPercent={snapshot.cpu.axonPercent}
                  detailLine={t('settings:monitor.details.cpu', { cores: snapshot.cpu.cores })}
                  selected={activeMetric === 'cpu'}
                  onSelect={() => setActiveMetric('cpu')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
                <MetricRow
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
                <MetricRow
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

              {/* Dual-series live trend chart */}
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
                    values={sparklineData.system ?? []}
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
            <>
              <div className="space-y-1.5">
                <MetricRow
                  label={t('settings:monitor.browser.cpuLabel')}
                  systemPercent={null}
                  axonPercent={browserThreadLoadPercent}
                  primaryRight={formatCompactPct(browserThreadLoadPercent)}
                  detailLine={t('settings:monitor.browser.cpuDetail', {
                    cores: browserCores ?? '—',
                  })}
                  selected={activeMetric === 'cpu'}
                  onSelect={() => setActiveMetric('cpu')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
                <MetricRow
                  label={t('settings:monitor.metrics.ram')}
                  systemPercent={null}
                  axonPercent={browserHeapPct}
                  primaryRight={
                    browserHeapPct !== null
                      ? `${formatCompactPct(browserHeapPct)} · ${formatMbOrGb(browserHeapUsedBytes)}`
                      : formatMbOrGb(browserHeapUsedBytes)
                  }
                  detailLine={
                    browserHeapUsedBytes !== null
                      ? t('settings:monitor.browser.ramDetail', {
                          used: formatMbOrGb(browserHeapUsedBytes),
                          limit: formatMbOrGb(browserHeapLimitBytes),
                          device: browserDeviceMemoryGb ? `${browserDeviceMemoryGb} GB` : '—',
                        })
                      : t('settings:monitor.browser.ramUnavailable')
                  }
                  selected={activeMetric === 'ram'}
                  onSelect={() => setActiveMetric('ram')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
                <MetricRow
                  label={t('settings:monitor.browser.gpuLabel')}
                  systemPercent={null}
                  axonPercent={browserFpsBarPct}
                  primaryRight={browserFps !== null ? `${browserFps} fps` : '—'}
                  detailLine={
                    browserGpuRenderer
                      ? t('settings:monitor.browser.gpuDetail', {
                          renderer:
                            browserHardwareAccelerated === false
                              ? t('settings:monitor.browser.gpuSoftware')
                              : browserGpuRenderer,
                          frameTime: browserFrameTimeMs ?? '—',
                        })
                      : t('settings:monitor.browser.gpuUnavailable')
                  }
                  selected={activeMetric === 'gpu'}
                  onSelect={() => setActiveMetric('gpu')}
                  totalLabel={t('settings:monitor.systemShort')}
                  axonLabel={t('common:appName')}
                />
              </div>

              <div className="space-y-1">
                <div className="text-[10px] text-txt-tertiary">
                  {t('settings:monitor.browser.trendTitle', {
                    metric: activeMetric === 'gpu' ? 'FPS' : activeMetric.toUpperCase(),
                  })}
                </div>
                <TelemetrySparkline
                  values={sparklineData.axon}
                  ceiling={sparklineData.ceiling}
                  ariaLabel={`${activeMetric.toUpperCase()} ${t('common:appName')}`}
                  colorClass="text-sky-400"
                />
              </div>

              <div className="rounded-lg bg-white/[0.03] border border-white/[0.05] px-2.5 py-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-txt-secondary leading-snug">
                    {highGpuOrCpu
                      ? t('settings:monitor.browser.tipSlow', {
                          thread: formatCompactPct(browserThreadLoadPercent),
                          fps: browserFps ?? '—',
                        })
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
                </div>
                <div className="pt-1.5 border-t border-white/[0.05] flex items-center justify-between gap-2">
                  <p className="text-[10.5px] text-txt-tertiary leading-snug">
                    {t('settings:monitor.browser.note')}
                  </p>
                  <a
                    href="/download"
                    className="shrink-0 px-2 py-1 rounded-md text-[10px] font-medium bg-white/[0.06] text-txt-primary hover:bg-white/[0.11] transition-colors whitespace-nowrap"
                  >
                    {t('settings:monitor.browser.downloadCta')}
                  </a>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
