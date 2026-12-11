import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getElectronAPI } from '../../../platform/platform';
import { useUIStore } from '../../../stores/uiStore';

const DEFAULT_OWNER_PANEL_PORT = 8095;

interface OwnerPanelCardProps {
  /** Renders only the compact directional trigger button (for inline hints such as UpdatesPanel). */
  compact?: boolean;
}

/**
 * Directional shortcut to the standalone Axon Servidor Owner Panel (127.0.0.1:8095).
 *
 * Security model: the Owner Panel lives outside Docker on loopback only, so
 * this card never forwards tokens or embeds it in an iframe. On the Electron
 * desktop app matching the host instance, it triggers the local `--painel`
 * shortcut via IPC; elsewhere it offers a plain external loopback link.
 */
export function OwnerPanelCard({ compact = false }: OwnerPanelCardProps) {
  const { t } = useTranslation(['admin']);
  const electronApi = getElectronAPI();
  const openBridge = electronApi?.ownerPanel?.open;
  const detectBridge = electronApi?.ownerPanel?.detect;

  const [status, setStatus] = useState<OwnerPanelStatus | null>(null);
  const [opening, setOpening] = useState(false);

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
  const detected = Boolean(status?.available && (status.running || status.hasLauncher));
  const hasDesktopBridge = typeof openBridge === 'function';

  const handleDesktopOpen = useCallback(async () => {
    if (!openBridge || opening) return;
    setOpening(true);
    try {
      const result = await openBridge();
      if (!result?.ok) {
        useUIStore.getState().addToast(t('admin:ownerPanel.openFailed', { url: localUrl }), 'warning', 7000);
      }
    } catch {
      useUIStore.getState().addToast(t('admin:ownerPanel.openFailed', { url: localUrl }), 'warning', 7000);
    } finally {
      setOpening(false);
    }
  }, [openBridge, opening, t, localUrl]);

  const trigger = hasDesktopBridge ? (
    <button
      type="button"
      onClick={() => void handleDesktopOpen()}
      disabled={opening}
      className={
        compact
          ? 'inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-txt-primary transition-colors disabled:opacity-50'
          : 'btn-primary px-3.5 py-1.5 text-sm inline-flex items-center gap-1.5 disabled:opacity-50'
      }
    >
      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
      </svg>
      <span>{opening ? t('admin:ownerPanel.openingButton') : t('admin:ownerPanel.openButton')}</span>
    </button>
  ) : (
    <a
      href={localUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={
        compact
          ? 'inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-txt-primary transition-colors no-underline'
          : 'btn-primary px-3.5 py-1.5 text-sm inline-flex items-center gap-1.5 no-underline'
      }
    >
      <span>{t('admin:ownerPanel.openButton')}</span>
      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
      </svg>
    </a>
  );

  if (compact) return trigger;

  const badgeText = detected
    ? (status?.running
      ? t('admin:ownerPanel.status.running', { port })
      : t('admin:ownerPanel.status.available', { port }))
    : t('admin:ownerPanel.status.hostOnly', { port });

  return (
    <div data-testid="owner-panel-card">
      <div className="label-caps text-txt-tertiary mb-1.5">{t('admin:ownerPanel.sectionLabel')}</div>
      <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-medium text-txt-primary">{t('admin:ownerPanel.title')}</div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full ${
              detected
                ? 'bg-status-online/15 text-status-online'
                : 'bg-white/[0.06] text-txt-tertiary'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${detected ? 'bg-status-online' : 'bg-txt-tertiary'}`} />
            {badgeText}
          </span>
        </div>

        <p className="text-xs text-txt-tertiary leading-relaxed">
          {t('admin:ownerPanel.description')}
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-0.5">
          {trigger}
          <span className="text-xs text-txt-tertiary">
            {detected && status?.hasLauncher
              ? t('admin:ownerPanel.launcherHint')
              : t('admin:ownerPanel.hostHint')}
          </span>
        </div>
      </div>
    </div>
  );
}
