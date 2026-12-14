import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getElectronAPI } from '../../../platform/platform';
import { useUIStore } from '../../../stores/uiStore';
import { ServerOwnerPanelModal } from './ServerOwnerPanelModal';

const DEFAULT_OWNER_PANEL_PORT = 8095;

interface OwnerPanelCardProps {
  /** Renders only the compact directional trigger button (for inline hints such as UpdatesPanel). */
  compact?: boolean;
}

/**
 * Integrated Server Panel (Owner Panel) entry point.
 *
 * Works everywhere — VPS, Docker, web browsers, mobile, and portable Windows
 * servers — by opening the authenticated in-app Server Owner Panel modal
 * backed by `/api/admin/server-panel` and `/api/admin/backups`.
 *
 * When running on the Windows host PC of a local portable installation, it
 * also detects the standalone loopback host panel (`127.0.0.1:<port>`) and
 * offers a secondary button for host-outside-Docker controls (WSL/power/tunnel).
 * Never presents a dead `127.0.0.1:8095` link on a remote VPS.
 */
export function OwnerPanelCard({ compact = false }: OwnerPanelCardProps) {
  const { t } = useTranslation(['admin']);
  const electronApi = getElectronAPI();
  const openBridge = electronApi?.ownerPanel?.open;
  const detectBridge = electronApi?.ownerPanel?.detect;

  const [status, setStatus] = useState<OwnerPanelStatus | null>(null);
  const [openingLocal, setOpeningLocal] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => {
    if (!detectBridge) return;
    let active = true;
    void detectBridge()
      .then((res) => {
        if (active && res && typeof res.port === 'number') {
          setStatus(res);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [detectBridge]);

  const port = status?.port ?? DEFAULT_OWNER_PANEL_PORT;
  const localUrl = `http://127.0.0.1:${port}`;
  const detectedLocalHost = Boolean(status?.available && (status.running || status.hasLauncher));

  const handleOpenLocalHost = useCallback(async () => {
    if (!openBridge || openingLocal) return;
    setOpeningLocal(true);
    try {
      const result = await openBridge();
      if (!result?.ok) {
        useUIStore.getState().addToast(t('admin:ownerPanel.openFailed', { url: localUrl }), 'warning', 7000);
      }
    } catch {
      useUIStore.getState().addToast(t('admin:ownerPanel.openFailed', { url: localUrl }), 'warning', 7000);
    } finally {
      setOpeningLocal(false);
    }
  }, [openBridge, openingLocal, t, localUrl]);

  const primaryButton = (
    <button
      type="button"
      onClick={() => setPanelOpen(true)}
      className={
        compact
          ? 'inline-flex items-center gap-1.5 mt-2 min-h-[36px] px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-txt-primary transition-colors'
          : 'btn-primary min-h-[38px] px-3.5 py-2 text-sm inline-flex items-center gap-1.5'
      }
    >
      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z" />
      </svg>
      <span>{t('admin:ownerPanel.openButton')}</span>
    </button>
  );

  if (compact) {
    return (
      <>
        {primaryButton}
        {panelOpen && (
          <ServerOwnerPanelModal
            onClose={() => setPanelOpen(false)}
            localHostDetected={detectedLocalHost}
            localHostPort={port}
            onOpenLocalHost={detectedLocalHost ? () => void handleOpenLocalHost() : undefined}
          />
        )}
      </>
    );
  }

  const badgeText = detectedLocalHost
    ? (status?.running
      ? t('admin:ownerPanel.status.running', { port })
      : t('admin:ownerPanel.status.available', { port }))
    : t('admin:ownerPanel.status.integrated');

  return (
    <div data-testid="owner-panel-card">
      <div className="label-caps text-txt-tertiary mb-1.5">{t('admin:ownerPanel.sectionLabel')}</div>
      <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-medium text-txt-primary">{t('admin:ownerPanel.title')}</div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-status-online/15 text-status-online">
            <span className="w-1.5 h-1.5 rounded-full bg-status-online" />
            {badgeText}
          </span>
        </div>

        <p className="text-xs text-txt-tertiary leading-relaxed">
          {t('admin:ownerPanel.description')}
        </p>

        <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
          {primaryButton}
          {detectedLocalHost && typeof openBridge === 'function' && (
            <button
              type="button"
              onClick={() => void handleOpenLocalHost()}
              disabled={openingLocal}
              className="px-3 py-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-txt-primary inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <span>
                {openingLocal
                  ? t('admin:ownerPanel.openingButton')
                  : t('admin:ownerPanel.openLocalHostButton', { port })}
              </span>
            </button>
          )}
          <span className="text-xs text-txt-tertiary">
            {detectedLocalHost && status?.hasLauncher
              ? t('admin:ownerPanel.launcherHint')
              : t('admin:ownerPanel.integratedHint')}
          </span>
        </div>
      </div>

      {panelOpen && (
        <ServerOwnerPanelModal
          onClose={() => setPanelOpen(false)}
          localHostDetected={detectedLocalHost}
          localHostPort={port}
          onOpenLocalHost={detectedLocalHost ? () => void handleOpenLocalHost() : undefined}
        />
      )}
    </div>
  );
}
