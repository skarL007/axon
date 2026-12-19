import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api/client';
import { useFormatters } from '../../../i18n/formatters';
import { useUIStore } from '../../../stores/uiStore';
import { OfflineQrCode } from '../../ui/OfflineQrCode';
import type {
  AdminServerPanelSnapshot,
  AdminUser,
  InstanceStreamingLimits,
  InstanceUpdateStatus,
  InviteLinkSummary,
} from '@backspace/shared';

type PanelTab = 'overview' | 'people' | 'network' | 'storage' | 'diagnostics';

interface ServerOwnerPanelModalProps {
  onClose: () => void;
  localHostDetected?: boolean;
  localHostPort?: number;
  onOpenLocalHost?: () => void;
}

interface QualityPreset {
  id: 'eco' | 'balanced' | 'ultra';
  maxResolution: number;
  maxFramerate: number;
  maxBitrateKbps: number;
  allowedResolutions: Array<number | 'native'>;
  allowedFramerates: number[];
}

const QUALITY_PRESETS: readonly QualityPreset[] = [
  {
    id: 'eco',
    maxResolution: 720,
    maxFramerate: 30,
    maxBitrateKbps: 2500,
    allowedResolutions: [480, 720],
    allowedFramerates: [15, 30],
  },
  {
    id: 'balanced',
    maxResolution: 1080,
    maxFramerate: 60,
    maxBitrateKbps: 6000,
    allowedResolutions: [480, 720, 1080],
    allowedFramerates: [15, 30, 60],
  },
  {
    id: 'ultra',
    maxResolution: 2160,
    maxFramerate: 60,
    maxBitrateKbps: 15000,
    allowedResolutions: [480, 720, 1080, 1440, 2160, 'native'],
    allowedFramerates: [15, 30, 60],
  },
];

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

function Sparkline({ values, color }: { values: number[]; color: string }) {
  const points = useMemo(() => {
    const data = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
    const max = Math.max(100, ...data);
    return data
      .map((v, i) => {
        const x = (i / Math.max(1, data.length - 1)) * 120;
        const y = 26 - (Math.min(max, Math.max(0, v)) / max) * 22;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [values]);

  return (
    <svg viewBox="0 0 120 28" className="w-full h-7 overflow-visible" aria-hidden="true">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

export function ServerOwnerPanelModal({
  onClose,
  localHostDetected = false,
  localHostPort = 8095,
  onOpenLocalHost,
}: ServerOwnerPanelModalProps) {
  const { t } = useTranslation(['admin', 'common']);
  const { formatDateTime } = useFormatters();
  const [tab, setTab] = useState<PanelTab>('overview');
  const [snapshot, setSnapshot] = useState<AdminServerPanelSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [memHistory, setMemHistory] = useState<number[]>([]);

  // People & Invites state
  const [invites, setInvites] = useState<InviteLinkSummary[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [inviteName, setInviteName] = useState('');
  const [inviteMaxUses, setInviteMaxUses] = useState('5');
  const [inviteDays, setInviteDays] = useState('7');
  const [inviteAllowGuest, setInviteAllowGuest] = useState(true);
  const [creatingInvite, setCreatingInvite] = useState(false);

  // Network & Quality state
  const [streaming, setStreaming] = useState<InstanceStreamingLimits | null>(null);
  const [savingQuality, setSavingQuality] = useState<string | null>(null);
  const [togglingReg, setTogglingReg] = useState(false);

  // Backups & Updates state
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<InstanceUpdateStatus | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  // QR dialog
  const [qrModal, setQrModal] = useState<{ title: string; url: string } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (qrModal) setQrModal(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, qrModal]);

  const fetching = useRef(false);
  const fetchSnapshot = useCallback(async (silent = false) => {
    if (fetching.current || (silent && document.hidden)) return;
    fetching.current = true;
    if (!silent) setLoading(true);
    try {
      const data = await api.admin.serverPanel();
      if (!mountedRef.current) return;
      setSnapshot(data);
      setError(null);
      setCpuHistory((prev) => [...prev.slice(-19), data.resources.cpuPercent]);
      setMemHistory((prev) => [...prev.slice(-19), data.resources.memoryPercent]);
    } catch {
      if (!mountedRef.current) return;
      setError(t('admin:serverPanelModal.loadFailed'));
    } finally {
      fetching.current = false;
      if (mountedRef.current && !silent) setLoading(false);
    }
  }, [t]);

  const fetchPeople = useCallback(async () => {
    try {
      const [invRes, usrRes] = await Promise.all([
        api.invites.list('active'),
        api.admin.listUsers({ page: 1, pageSize: 15 }),
      ]);
      if (!mountedRef.current) return;
      setInvites(invRes.invites);
      setUsers(usrRes.users);
    } catch {
      // Handled silently; main snapshot still shows counts
    }
  }, []);

  const fetchStreaming = useCallback(async () => {
    try {
      const limits = await api.settings.getStreaming();
      if (mountedRef.current) setStreaming(limits);
    } catch {
      // ignore
    }
  }, []);

  const fetchUpdates = useCallback(async (refresh = false) => {
    setCheckingUpdate(true);
    try {
      const status = await api.admin.updateStatus(refresh);
      if (mountedRef.current) setUpdateStatus(status);
    } catch {
      // ignore
    } finally {
      if (mountedRef.current) setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    void fetchSnapshot(false);
    const id = window.setInterval(() => {
      void fetchSnapshot(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [fetchSnapshot]);

  useEffect(() => {
    if (tab === 'people') void fetchPeople();
    if (tab === 'network') void fetchStreaming();
    if (tab === 'storage') void fetchUpdates(false);
  }, [tab, fetchPeople, fetchStreaming, fetchUpdates]);

  const publicUrl = useMemo(() => {
    if (snapshot?.publicOrigin) return snapshot.publicOrigin;
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      return window.location.origin;
    }
    return '';
  }, [snapshot?.publicOrigin]);

  const copyText = useCallback(async (text: string, toastMessage: string) => {
    try {
      await navigator.clipboard.writeText(text);
      useUIStore.getState().addToast(toastMessage, 'success', 3000);
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.copyFailed'), 'warning', 3500);
    }
  }, [t]);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingInvite) return;
    setCreatingInvite(true);
    try {
      const parsedUses = parseInt(inviteMaxUses, 10);
      const parsedDays = parseInt(inviteDays, 10);
      const created = await api.invites.create({
        name: inviteName.trim() || t('admin:serverPanelModal.people.defaultInviteName'),
        maxUses: Number.isFinite(parsedUses) && parsedUses > 0 ? parsedUses : null,
        expiresAt: Number.isFinite(parsedDays) && parsedDays > 0 ? Date.now() + parsedDays * 86400 * 1000 : null,
        allowGuest: inviteAllowGuest,
      });
      setInviteName('');
      setInvites((prev) => [created, ...prev]);
      void fetchSnapshot(true);
      await copyText(created.url, t('admin:serverPanelModal.people.inviteCreatedCopied'));
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.people.inviteCreateFailed'), 'warning', 4000);
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (id: string) => {
    try {
      await api.invites.revoke(id);
      setInvites((prev) => prev.filter((i) => i.id !== id));
      void fetchSnapshot(true);
      useUIStore.getState().addToast(t('admin:serverPanelModal.people.inviteRevoked'), 'success', 3000);
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.actionFailed'), 'warning', 3500);
    }
  };

  const handleApplyPreset = async (preset: QualityPreset) => {
    setSavingQuality(preset.id);
    try {
      const updated = await api.settings.updateStreaming({
        maxResolution: preset.maxResolution,
        maxFramerate: preset.maxFramerate,
        maxBitrateKbps: preset.maxBitrateKbps,
        allowedResolutions: preset.allowedResolutions,
        allowedFramerates: preset.allowedFramerates,
      });
      setStreaming(updated);
      useUIStore.getState().addToast(t('admin:serverPanelModal.network.qualitySaved'), 'success', 3000);
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.actionFailed'), 'warning', 3500);
    } finally {
      setSavingQuality(null);
    }
  };

  const handleToggleRegistration = async () => {
    if (!snapshot || togglingReg) return;
    setTogglingReg(true);
    try {
      await api.settings.updateInstance({ registrationOpen: !snapshot.registrationOpen });
      await fetchSnapshot(true);
      useUIStore.getState().addToast(t('admin:serverPanelModal.network.registrationSaved'), 'success', 3000);
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.actionFailed'), 'warning', 3500);
    } finally {
      setTogglingReg(false);
    }
  };

  const handleCreateBackup = async () => {
    if (creatingBackup) return;
    setCreatingBackup(true);
    try {
      const res = await api.admin.createBackup();
      setSnapshot((prev) => (prev ? { ...prev, backups: res.backups } : prev));
      useUIStore.getState().addToast(t('admin:serverPanelModal.storage.backupCreated'), 'success', 3500);
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.storage.backupFailed'), 'warning', 4000);
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDownloadBackup = async (filename: string) => {
    setDownloadingBackup(filename);
    try {
      const blob = await api.admin.downloadBackup(filename);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      useUIStore.getState().addToast(t('admin:serverPanelModal.actionFailed'), 'warning', 3500);
    } finally {
      setDownloadingBackup(null);
    }
  };

  const handleCopyDiagnostics = () => {
    if (!snapshot) return;
    const report = [
      `Axon Server Diagnostics`,
      `Version: v${snapshot.version}${snapshot.commit ? ` (${snapshot.commit.slice(0, 8)})` : ''}`,
      `Instance: ${snapshot.instanceName}`,
      `Origin: ${publicUrl || 'local'}`,
      `Platform: ${snapshot.platform} · Node ${snapshot.nodeVersion}`,
      `Uptime: ${formatUptime(snapshot.uptimeSeconds)}`,
      `CPU: ${snapshot.resources.cpuPercent}% (${snapshot.resources.cpuCores} cores, load ${snapshot.resources.loadAvg1m})`,
      `Memory: ${formatBytes(snapshot.resources.memoryUsedBytes)} / ${formatBytes(snapshot.resources.memoryTotalBytes)} (${snapshot.resources.memoryPercent}%)`,
      `Database: ${formatBytes(snapshot.resources.dbBytes)} · Uploads: ${formatBytes(snapshot.resources.uploadsBytes)} (${snapshot.resources.uploadFileCount} files)`,
      `Activity: ${snapshot.activity.onlineUsers} online · ${snapshot.activity.activeVoiceUsers} in voice (${snapshot.activity.activeVoiceRooms} rooms) · ${snapshot.activity.totalUsers} users`,
      `Services: API=${snapshot.services.api}, SQLite=${snapshot.services.database}, LiveKit=${snapshot.services.livekit}, Storage=${snapshot.services.storage}`,
    ].join('\n');
    void copyText(report, t('admin:serverPanelModal.diagnostics.copied'));
  };

  const activePresetId = useMemo(() => {
    if (!streaming) return null;
    if (streaming.maxResolution <= 720 && streaming.maxBitrateKbps <= 3000) return 'eco';
    if (streaming.maxResolution >= 2160 || streaming.maxBitrateKbps >= 12000) return 'ultra';
    return 'balanced';
  }, [streaming]);

  const navItems: Array<{ id: PanelTab; label: string }> = [
    { id: 'overview', label: t('admin:serverPanelModal.tabs.overview') },
    { id: 'people', label: t('admin:serverPanelModal.tabs.people') },
    { id: 'network', label: t('admin:serverPanelModal.tabs.network') },
    { id: 'storage', label: t('admin:serverPanelModal.tabs.storage') },
    { id: 'diagnostics', label: t('admin:serverPanelModal.tabs.diagnostics') },
  ];

  const modalContent = (
    <div
      data-testid="server-owner-panel-modal"
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/75 backdrop-blur-sm px-3 desktop:px-6"
      style={{
        paddingTop: 'max(0.75rem, var(--safe-top))',
        paddingBottom: 'max(0.75rem, var(--safe-bottom))',
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t('admin:serverPanelModal.title')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex flex-col desktop:flex-row w-full max-w-[1060px] h-[min(calc(92*var(--app-vh)),760px)] max-h-full desktop:h-[min(calc(86*var(--app-vh)),740px)] rounded-2xl border border-white/[0.10] bg-[#090d16] text-slate-100 shadow-[0_32px_90px_-24px_rgba(0,0,0,0.92)] overflow-hidden">
        {/* Top glowing hairline */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-[12%] right-[12%] h-px bg-gradient-to-r from-transparent via-cyan-400/75 to-transparent z-20"
        />

        {/* Sidebar */}
        <aside className="w-full desktop:w-[216px] wide:w-[236px] shrink-0 border-b desktop:border-b-0 desktop:border-r border-white/[0.08] bg-[#070a12] p-3 desktop:p-4 flex flex-col justify-between gap-2 desktop:gap-4">
          <div className="space-y-2 desktop:space-y-4">
            <div className="flex items-center justify-between desktop:justify-start gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src="/brand/axon-emblem.webp?v=1"
                  alt=""
                  className="w-7 h-7 desktop:w-8 desktop:h-8 rounded-lg object-contain shrink-0 drop-shadow-[0_0_10px_rgba(56,189,248,0.4)]"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold tracking-wide text-white truncate">
                      {snapshot?.instanceName ?? 'Axon'}
                    </span>
                    <span className="desktop:hidden inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/[0.10] px-2 py-0.5 text-[10px] font-semibold text-emerald-300 shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      {snapshot ? `v${snapshot.version}` : t('admin:serverPanelModal.statusOnline')}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {t('admin:serverPanelModal.subtitle')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="desktop:hidden w-10 h-10 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] shrink-0"
                aria-label={t('common:actions.close')}
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="hidden desktop:block rounded-xl border border-emerald-400/25 bg-emerald-500/[0.08] px-3 py-2.5 space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
                <span>{t('admin:serverPanelModal.statusOnline')}</span>
                {snapshot && (
                  <span className="ml-auto font-mono text-[10px] text-emerald-200/80">
                    v{snapshot.version}
                  </span>
                )}
              </div>
              {snapshot && (
                <div className="text-[11px] text-slate-300/85">
                  {t('admin:serverPanelModal.uptimeLabel', { uptime: formatUptime(snapshot.uptimeSeconds) })}
                </div>
              )}
            </div>

            <nav
              aria-label={t('admin:serverPanelModal.title')}
              className="flex desktop:flex-col gap-1 overflow-x-auto desktop:overflow-visible no-scrollbar"
            >
              {navItems.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-panel-tab={item.id}
                    onClick={() => setTab(item.id)}
                    className={`shrink-0 whitespace-nowrap desktop:whitespace-normal text-left px-3 py-2 min-h-[40px] rounded-lg text-xs font-medium transition-colors ${
                      active
                        ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/30'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05] border border-transparent'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="hidden desktop:flex flex-col gap-2 pt-3 border-t border-white/[0.06]">
            {localHostDetected && onOpenLocalHost && (
              <button
                type="button"
                onClick={onOpenLocalHost}
                className="w-full text-left px-3 py-2 rounded-lg border border-white/[0.10] bg-white/[0.04] hover:bg-white/[0.08] text-[11px] font-medium text-slate-200 transition-colors"
              >
                {t('admin:ownerPanel.openLocalHostButton', { port: localHostPort })}
              </button>
            )}
            <div className="text-[11px] text-slate-400 truncate">
              {publicUrl || t('admin:serverPanelModal.integratedBadge')}
            </div>
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <header className="flex items-center justify-between gap-3 px-4 py-2.5 desktop:px-5 desktop:py-3.5 border-b border-white/[0.08] bg-[#0b101c]/90 shrink-0">
            <div className="min-w-0">
              <h2 className="text-sm desktop:text-base font-bold text-white truncate">
                {navItems.find((n) => n.id === tab)?.label}
              </h2>
              <p className="hidden desktop:block text-xs text-slate-400 truncate">
                {t('admin:serverPanelModal.headerHint')}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void fetchSnapshot(false)}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/[0.10] bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-slate-200 transition-colors"
              >
                {t('admin:serverPanelModal.refresh')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="hidden desktop:inline-flex items-center justify-center w-10 h-10 wide:w-8 wide:h-8 rounded-lg border border-white/[0.10] bg-white/[0.04] hover:bg-white/[0.10] text-slate-300 hover:text-white transition-colors"
                aria-label={t('common:actions.close')}
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </header>

          <main className="flex-1 overflow-y-auto p-3.5 desktop:p-5 space-y-4">
            {loading && !snapshot ? (
              <div className="py-16 text-center text-sm text-slate-400">
                {t('admin:serverPanelModal.loading')}
              </div>
            ) : error && !snapshot ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
                {error}
              </div>
            ) : snapshot ? (
              <>
                {tab === 'overview' && (
                  <div className="space-y-4">
                    {/* Public link & call activity hero */}
                    <div className="rounded-xl border border-cyan-400/20 bg-gradient-to-br from-[#0f172a] to-[#0b1220] p-4 flex flex-col desktop:flex-row desktop:items-center justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <div className="text-[11px] uppercase tracking-wider font-semibold text-cyan-300/90">
                          {t('admin:serverPanelModal.overview.serverAddress')}
                        </div>
                        <div className="font-mono text-sm text-white truncate">
                          {publicUrl}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-400" />
                            {t('admin:serverPanelModal.overview.onlineCount', { n: snapshot.activity.onlineUsers })}
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-cyan-400" />
                            {t('admin:serverPanelModal.overview.voiceCount', { n: snapshot.activity.activeVoiceUsers })}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void copyText(publicUrl, t('admin:serverPanelModal.overview.linkCopied'))}
                          className="min-h-[36px] px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold transition-colors"
                        >
                          {t('admin:serverPanelModal.overview.copyLink')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setQrModal({ title: snapshot.instanceName, url: publicUrl })}
                          className="min-h-[36px] px-3 py-2 rounded-lg border border-white/[0.12] bg-white/[0.05] hover:bg-white/[0.10] text-xs font-semibold text-slate-100 transition-colors"
                        >
                          {t('admin:serverPanelModal.overview.qrCode')}
                        </button>
                      </div>
                    </div>

                    {/* 4 live telemetry cards */}
                    <div className="grid grid-cols-1 desktop:grid-cols-2 wide:grid-cols-4 gap-3">
                      <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-3.5 space-y-2 min-w-0">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="truncate">{t('admin:serverPanelModal.overview.memory')}</span>
                          <span className="font-mono text-cyan-300 font-semibold shrink-0">
                            {snapshot.resources.memoryPercent.toFixed(0)}%
                          </span>
                        </div>
                        <div className="text-sm font-bold text-white">
                          {formatBytes(snapshot.resources.memoryUsedBytes)}
                          <span className="text-xs font-normal text-slate-400">
                            {' / '}
                            {formatBytes(snapshot.resources.memoryTotalBytes)}
                          </span>
                        </div>
                        <Sparkline values={memHistory} color="#22d3ee" />
                        <div className="text-[11px] text-slate-400">
                          {t('admin:serverPanelModal.overview.processRss', { size: formatBytes(snapshot.resources.processRssBytes) })}
                        </div>
                      </div>

                      <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-3.5 space-y-2 min-w-0">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="truncate">{t('admin:serverPanelModal.overview.cpu')}</span>
                          <span className="font-mono text-violet-300 font-semibold shrink-0">
                            {snapshot.resources.cpuPercent.toFixed(1)}%
                          </span>
                        </div>
                        <div className="text-sm font-bold text-white">
                          {t('admin:serverPanelModal.overview.cpuCores', { n: snapshot.resources.cpuCores })}
                        </div>
                        <Sparkline values={cpuHistory} color="#a78bfa" />
                        <div className="text-[11px] text-slate-400">
                          {t('admin:serverPanelModal.overview.loadAvg', { value: snapshot.resources.loadAvg1m.toFixed(2) })}
                        </div>
                      </div>

                      <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-3.5 space-y-2 min-w-0">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="truncate">{t('admin:serverPanelModal.overview.disk')}</span>
                          <span className="font-mono text-emerald-300 font-semibold shrink-0">
                            {snapshot.resources.diskUsedPercent !== null
                              ? `${snapshot.resources.diskUsedPercent.toFixed(0)}%`
                              : t('admin:serverPanelModal.diagnostics.healthy')}
                          </span>
                        </div>
                        <div className="text-sm font-bold text-white">
                          {snapshot.resources.diskFreeBytes !== null
                            ? t('admin:serverPanelModal.overview.diskFree', { size: formatBytes(snapshot.resources.diskFreeBytes) })
                            : formatBytes(snapshot.resources.dbBytes + snapshot.resources.uploadsBytes)}
                        </div>
                        <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden mt-3">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400"
                            style={{ width: `${Math.min(100, Math.max(4, snapshot.resources.diskUsedPercent ?? 12))}%` }}
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {t('admin:serverPanelModal.overview.dbAndUploads', {
                            db: formatBytes(snapshot.resources.dbBytes),
                            uploads: formatBytes(snapshot.resources.uploadsBytes),
                          })}
                        </div>
                      </div>

                      <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-3.5 space-y-2 min-w-0">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="truncate">{t('admin:serverPanelModal.overview.community')}</span>
                          <span className="font-mono text-sky-300 font-semibold shrink-0">
                            {snapshot.activity.activeInvites}
                          </span>
                        </div>
                        <div className="text-sm font-bold text-white">
                          {t('admin:serverPanelModal.overview.totalUsers', { n: snapshot.activity.totalUsers })}
                        </div>
                        <div className="text-[11px] text-slate-300 space-y-0.5 pt-1">
                          <div>{t('admin:serverPanelModal.overview.spacesMessages', {
                            spaces: snapshot.activity.totalSpaces,
                            messages: snapshot.activity.totalMessages,
                          })}</div>
                          <div className="text-slate-400">
                            {t('admin:serverPanelModal.overview.guestsInvites', {
                              guests: snapshot.activity.guestUsers,
                              guestInvites: snapshot.activity.guestInvites,
                            })}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Quick jump cards */}
                    <div className="grid grid-cols-1 desktop:grid-cols-2 wide:grid-cols-3 gap-3">
                      <button
                        type="button"
                        onClick={() => setTab('people')}
                        className="text-left rounded-xl border border-white/[0.08] bg-[#0d1322] hover:border-cyan-400/35 hover:bg-[#10182b] p-3.5 transition-colors"
                      >
                        <div className="text-xs font-bold text-white">{t('admin:serverPanelModal.overview.quickInviteTitle')}</div>
                        <div className="text-[11px] text-slate-400 mt-1">{t('admin:serverPanelModal.overview.quickInviteDesc')}</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab('network')}
                        className="text-left rounded-xl border border-white/[0.08] bg-[#0d1322] hover:border-cyan-400/35 hover:bg-[#10182b] p-3.5 transition-colors"
                      >
                        <div className="text-xs font-bold text-white">{t('admin:serverPanelModal.overview.quickQualityTitle')}</div>
                        <div className="text-[11px] text-slate-400 mt-1">{t('admin:serverPanelModal.overview.quickQualityDesc')}</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab('storage')}
                        className="text-left rounded-xl border border-white/[0.08] bg-[#0d1322] hover:border-cyan-400/35 hover:bg-[#10182b] p-3.5 transition-colors"
                      >
                        <div className="text-xs font-bold text-white">{t('admin:serverPanelModal.overview.quickBackupTitle')}</div>
                        <div className="text-[11px] text-slate-400 mt-1">{t('admin:serverPanelModal.overview.quickBackupDesc')}</div>
                      </button>
                    </div>
                  </div>
                )}

                {tab === 'people' && (
                  <div className="space-y-4">
                    <form
                      onSubmit={(e) => void handleCreateInvite(e)}
                      className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-bold text-white">{t('admin:serverPanelModal.people.createTitle')}</div>
                        <span className="text-[11px] text-slate-400">{t('admin:serverPanelModal.people.worksEvenClosed')}</span>
                      </div>

                      <div className="grid grid-cols-1 desktop:grid-cols-2 wide:grid-cols-3 gap-3">
                        <label className="space-y-1">
                          <span className="text-[11px] text-slate-400">{t('admin:serverPanelModal.people.inviteName')}</span>
                          <input
                            type="text"
                            value={inviteName}
                            onChange={(e) => setInviteName(e.target.value)}
                            placeholder={t('admin:serverPanelModal.people.inviteNamePlaceholder')}
                            className="w-full rounded-lg border border-white/[0.10] bg-[#070b14] px-3 py-2 text-xs text-white focus:border-cyan-400/60 focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-slate-400">{t('admin:serverPanelModal.people.maxUses')}</span>
                          <input
                            type="number"
                            min={1}
                            max={1000}
                            value={inviteMaxUses}
                            onChange={(e) => setInviteMaxUses(e.target.value)}
                            className="w-full rounded-lg border border-white/[0.10] bg-[#070b14] px-3 py-2 text-xs text-white focus:border-cyan-400/60 focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-slate-400">{t('admin:serverPanelModal.people.validDays')}</span>
                          <input
                            type="number"
                            min={1}
                            max={365}
                            value={inviteDays}
                            onChange={(e) => setInviteDays(e.target.value)}
                            className="w-full rounded-lg border border-white/[0.10] bg-[#070b14] px-3 py-2 text-xs text-white focus:border-cyan-400/60 focus:outline-none"
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={inviteAllowGuest}
                            onChange={(e) => setInviteAllowGuest(e.target.checked)}
                            className="h-4 w-4 rounded accent-cyan-400"
                          />
                          <span>
                            <span className="block text-xs font-semibold text-white">
                              {t('admin:serverPanelModal.people.allowGuestLabel')}
                            </span>
                            <span className="block text-[11px] text-slate-400">
                              {t('admin:serverPanelModal.people.allowGuestDesc')}
                            </span>
                          </span>
                        </label>

                        <button
                          type="submit"
                          disabled={creatingInvite}
                          className="min-h-[36px] px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold transition-colors disabled:opacity-50"
                        >
                          {creatingInvite
                            ? t('admin:serverPanelModal.people.creating')
                            : t('admin:serverPanelModal.people.createButton')}
                        </button>
                      </div>
                    </form>

                    {/* Active invites list */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="text-sm font-bold text-white">
                          {t('admin:serverPanelModal.people.activeInvites', { n: invites.length })}
                        </div>
                      </div>
                      {invites.length === 0 ? (
                        <div className="text-xs text-slate-400 py-2">
                          {t('admin:serverPanelModal.people.noInvites')}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {invites.map((inv) => (
                            <div
                              key={inv.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#090e1a] px-3 py-2.5"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-semibold text-white truncate">{inv.name}</span>
                                  {inv.allowGuest && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-400/25">
                                      {t('admin:serverPanelModal.people.guestBadge')}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-400 mt-0.5">
                                  {t('admin:serverPanelModal.people.usesMeta', {
                                    used: inv.usedCount,
                                    max: inv.maxUses ?? '∞',
                                  })}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void copyText(inv.url, t('admin:serverPanelModal.people.inviteCopied'))}
                                  className="min-h-[36px] px-3 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[11px] font-medium text-white"
                                >
                                  {t('admin:serverPanelModal.overview.copyLink')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setQrModal({ title: inv.name, url: inv.url })}
                                  className="min-h-[36px] px-3 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[11px] font-medium text-white"
                                >
                                  {t('admin:serverPanelModal.overview.qrCode')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRevokeInvite(inv.id)}
                                  className="min-h-[36px] px-3 py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-medium text-rose-300"
                                >
                                  {t('admin:serverPanelModal.people.revoke')}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Recent accounts summary */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-2.5">
                      <div className="text-sm font-bold text-white">
                        {t('admin:serverPanelModal.people.accountsSummary', {
                          total: snapshot.activity.totalUsers,
                          admins: snapshot.activity.adminUsers,
                          guests: snapshot.activity.guestUsers,
                        })}
                      </div>
                      <div className="grid grid-cols-1 desktop:grid-cols-2 gap-2">
                        {users.slice(0, 8).map((u) => (
                          <div
                            key={u.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-[#090e1a] px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-white truncate">{u.displayName || u.username}</div>
                              <div className="text-[11px] text-slate-400 truncate">@{u.username}</div>
                            </div>
                            {u.isAdmin && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300">
                                {t('admin:serverPanelModal.people.adminBadge')}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {tab === 'network' && (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-3">
                      <div className="text-sm font-bold text-white">{t('admin:serverPanelModal.network.connectivityTitle')}</div>
                      <div className="grid grid-cols-1 desktop:grid-cols-2 gap-3 text-xs">
                        <div className="rounded-lg border border-white/[0.06] bg-[#090e1a] p-3 space-y-1">
                          <div className="text-slate-400">{t('admin:serverPanelModal.overview.serverAddress')}</div>
                          <div className="font-mono text-white truncate">{publicUrl}</div>
                        </div>
                        <div className="rounded-lg border border-white/[0.06] bg-[#090e1a] p-3 space-y-1">
                          <div className="text-slate-400">{t('admin:serverPanelModal.network.livekitLabel')}</div>
                          <div className="flex items-center gap-2 font-mono text-white truncate">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                snapshot.services.livekit === 'ok' ? 'bg-emerald-400' : 'bg-amber-400'
                              }`}
                            />
                            <span className="truncate">
                              {snapshot.services.livekitUrl || t('admin:serverPanelModal.network.livekitUnconfigured')}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 rounded-lg border border-white/[0.06] bg-[#090e1a] px-3.5 py-2.5">
                        <div>
                          <div className="text-xs font-semibold text-white">
                            {t('admin:serverPanelModal.network.registrationTitle')}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {snapshot.registrationOpen
                              ? t('admin:serverPanelModal.network.registrationOpenDesc')
                              : t('admin:serverPanelModal.network.registrationClosedDesc')}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={togglingReg}
                          onClick={() => void handleToggleRegistration()}
                          className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                            snapshot.registrationOpen
                              ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/30'
                              : 'bg-white/[0.08] text-slate-200 border border-white/[0.12] hover:bg-white/[0.14]'
                          }`}
                        >
                          {snapshot.registrationOpen
                            ? t('admin:serverPanelModal.network.registrationOpenBadge')
                            : t('admin:serverPanelModal.network.registrationClosedBadge')}
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-3">
                      <div>
                        <div className="text-sm font-bold text-white">{t('admin:serverPanelModal.network.qualityTitle')}</div>
                        <div className="text-xs text-slate-400 mt-0.5">{t('admin:serverPanelModal.network.qualityDesc')}</div>
                      </div>
                      <div className="grid grid-cols-1 wide:grid-cols-3 gap-3">
                        {QUALITY_PRESETS.map((preset) => {
                          const selected = activePresetId === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={savingQuality !== null}
                              onClick={() => void handleApplyPreset(preset)}
                              className={`text-left rounded-xl border p-3.5 transition-colors ${
                                selected
                                  ? 'border-cyan-400/60 bg-cyan-500/12'
                                  : 'border-white/[0.08] bg-[#090e1a] hover:border-white/[0.20]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-white">
                                  {t(`admin:serverPanelModal.network.presets.${preset.id}.title`)}
                                </span>
                                {selected && (
                                  <span className="text-[10px] font-semibold text-cyan-300">
                                    {t('admin:serverPanelModal.network.activePreset')}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400 mt-1">
                                {t(`admin:serverPanelModal.network.presets.${preset.id}.desc`)}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {tab === 'storage' && (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-sm font-bold text-white">{t('admin:serverPanelModal.storage.backupsTitle')}</div>
                          <div className="text-xs text-slate-400 mt-0.5">{t('admin:serverPanelModal.storage.backupsDesc')}</div>
                        </div>
                        <button
                          type="button"
                          disabled={creatingBackup}
                          onClick={() => void handleCreateBackup()}
                          className="min-h-[36px] px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold transition-colors disabled:opacity-50"
                        >
                          {creatingBackup
                            ? t('admin:serverPanelModal.storage.creatingBackup')
                            : t('admin:serverPanelModal.storage.createBackupButton')}
                        </button>
                      </div>

                      {snapshot.backups.length === 0 ? (
                        <div className="text-xs text-slate-400 py-2">
                          {t('admin:serverPanelModal.storage.noBackups')}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {snapshot.backups.map((b) => (
                            <div
                              key={b.filename}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#090e1a] px-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="font-mono text-xs text-white truncate">{b.filename}</div>
                                <div className="text-[11px] text-slate-400">
                                  {formatBytes(b.bytes)} · {formatDateTime(b.createdAt)}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={downloadingBackup === b.filename}
                                onClick={() => void handleDownloadBackup(b.filename)}
                                className="min-h-[36px] px-3 py-1.5 rounded-md bg-white/[0.08] hover:bg-white/[0.15] text-[11px] font-semibold text-white disabled:opacity-50"
                              >
                                {downloadingBackup === b.filename
                                  ? t('admin:serverPanelModal.storage.downloading')
                                  : t('admin:serverPanelModal.storage.downloadButton')}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="text-sm font-bold text-white">{t('admin:serverPanelModal.storage.updatesTitle')}</div>
                        <div className="text-xs text-slate-300">
                          {t('admin:serverPanelModal.storage.currentVersion', { version: `v${snapshot.version}` })}
                          {updateStatus?.latest?.version && (
                            <span className="ml-2 text-cyan-300">
                              · {t('admin:serverPanelModal.storage.latestVersion', { version: `v${updateStatus.latest.version}` })}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={checkingUpdate}
                        onClick={() => void fetchUpdates(true)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-white disabled:opacity-50"
                      >
                        {checkingUpdate
                          ? t('admin:serverPanelModal.storage.checkingUpdates')
                          : t('admin:serverPanelModal.storage.checkUpdatesButton')}
                      </button>
                    </div>
                  </div>
                )}

                {tab === 'diagnostics' && (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-bold text-white">{t('admin:serverPanelModal.diagnostics.servicesTitle')}</div>
                        <button
                          type="button"
                          onClick={handleCopyDiagnostics}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/30 text-xs font-semibold text-cyan-200"
                        >
                          {t('admin:serverPanelModal.diagnostics.copyButton')}
                        </button>
                      </div>

                      <div className="grid grid-cols-1 desktop:grid-cols-2 gap-2.5 text-xs">
                        {[
                          { label: t('admin:serverPanelModal.diagnostics.api'), ok: snapshot.services.api === 'ok' },
                          { label: t('admin:serverPanelModal.diagnostics.database'), ok: snapshot.services.database === 'ok' },
                          { label: t('admin:serverPanelModal.diagnostics.livekit'), ok: snapshot.services.livekit === 'ok' },
                          { label: t('admin:serverPanelModal.diagnostics.storage'), ok: snapshot.services.storage === 'ok' },
                          { label: t('admin:serverPanelModal.diagnostics.backups'), ok: snapshot.services.backupsEnabled },
                        ].map((svc) => (
                          <div
                            key={svc.label}
                            className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#090e1a] px-3.5 py-2.5"
                          >
                            <span className="text-slate-200 font-medium">{svc.label}</span>
                            <span
                              className={`inline-flex items-center gap-1.5 font-semibold ${
                                svc.ok ? 'text-emerald-300' : 'text-amber-300'
                              }`}
                            >
                              <span className={`w-2 h-2 rounded-full ${svc.ok ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                              {svc.ok
                                ? t('admin:serverPanelModal.diagnostics.healthy')
                                : t('admin:serverPanelModal.diagnostics.inactive')}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-white/[0.08] bg-[#0e1525] p-4 space-y-2 text-xs">
                      <div className="text-sm font-bold text-white mb-2">{t('admin:serverPanelModal.diagnostics.runtimeTitle')}</div>
                      <div className="grid grid-cols-1 desktop:grid-cols-2 gap-2 text-slate-300">
                        <div>
                          <span className="text-slate-400">{t('admin:serverPanelModal.diagnostics.version')}: </span>
                          <span className="font-mono">{`v${snapshot.version}`}</span>
                        </div>
                        <div>
                          <span className="text-slate-400">{t('admin:serverPanelModal.diagnostics.commit')}: </span>
                          <span className="font-mono">{snapshot.commit ? snapshot.commit.slice(0, 10) : '—'}</span>
                        </div>
                        <div>
                          <span className="text-slate-400">{t('admin:serverPanelModal.diagnostics.platform')}: </span>
                          <span className="font-mono">{snapshot.platform}</span>
                        </div>
                        <div>
                          <span className="text-slate-400">{t('admin:serverPanelModal.diagnostics.runtime')}: </span>
                          <span className="font-mono">{`Node.js ${snapshot.nodeVersion}`}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : null}
          </main>
        </div>
      </div>

      {/* Offline QR Code overlay */}
      {qrModal && (
        <div
          className="fixed inset-0 z-[320] flex items-center justify-center bg-black/75 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setQrModal(null);
          }}
        >
          <div className="w-full max-w-[320px] rounded-2xl border border-white/[0.12] bg-[#0d1322] p-5 text-center space-y-3 shadow-2xl">
            <div className="text-sm font-bold text-white truncate">{qrModal.title}</div>
            <div className="mx-auto inline-block rounded-xl bg-white p-3">
              <OfflineQrCode value={qrModal.url} size={200} />
            </div>
            <div className="font-mono text-[11px] text-slate-400 break-all">{qrModal.url}</div>
            <button
              type="button"
              onClick={() => setQrModal(null)}
              className="w-full py-2 rounded-lg bg-white/[0.10] hover:bg-white/[0.16] text-xs font-semibold text-white"
            >
              {t('common:actions.close')}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (typeof document === 'undefined') return modalContent;
  return createPortal(modalContent, document.body);
}
