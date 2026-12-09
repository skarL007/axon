import React, { useEffect, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormatters } from '../../i18n/formatters';
import {
  buildGitHubReleaseFallback,
  fetchAxonMacRelease,
  fetchAxonRelease,
  fetchAxonServerRelease,
  GITHUB_RELEASES_LATEST_URL,
  primaryMacBuild,
  type AxonMacBuild,
  type AxonMacRelease,
  type AxonRelease,
  type AxonServerRelease,
} from '../../platform/axonDownload';
import { detectDesktopPlatform, type DetectedPlatform } from '../../platform/desktopDownload';
import { useHomeInstanceInfo } from '../../hooks/useHomeInstanceInfo';

function downloadLinkAttrs(url: string): { target?: '_blank'; rel?: 'noopener noreferrer'; download?: boolean } {
  return /^https?:\/\//i.test(url)
    ? { target: '_blank', rel: 'noopener noreferrer' }
    : { download: true };
}

interface Feeds {
  windows: AxonRelease | null;
  mac: AxonMacRelease | null;
  server: AxonServerRelease | null;
  platform: DetectedPlatform;
}

type State = { phase: 'loading' } | ({ phase: 'ready' } & Feeds);

const DOWNLOAD_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14" />
  </svg>
);

const MAC_LABEL = {
  arm64: 'appDownload.macArm',
  x64: 'appDownload.macIntel',
  universal: 'appDownload.macUniversal',
} as const satisfies Record<AxonMacBuild['arch'], string>;

/**
 * The ways to run Axon: the Windows and Mac builds this instance serves (the
 * same builds installed apps update to) and the browser. The visitor's own
 * platform comes first. Used by the public /download page and by the Desktop
 * tab of the settings in the browser.
 */
export function AppDownloadCard(props: { headingLevel?: 'h1' | 'h2' }): JSX.Element {
  const { headingLevel = 'h2' } = props;
  const { t } = useTranslation('settings');
  const f = useFormatters();
  const instanceInfo = useHomeInstanceInfo();
  const [state, setState] = useState<State>({ phase: 'loading' });

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchAxonRelease(),
      fetchAxonMacRelease(),
      fetchAxonServerRelease(),
      detectDesktopPlatform(window.navigator),
    ]).then(([windows, mac, server, platform]) => {
      if (active) setState({ phase: 'ready', windows, mac, server, platform });
    });
    return () => {
      active = false;
    };
  }, []);

  const Heading = headingLevel;

  const windowsBlock = (release: AxonRelease, primary: boolean): JSX.Element => (
    <div key="windows" className="space-y-3">
      <div className={primary ? 'rounded-2xl border border-accent-primary/30 bg-white/[0.05] p-4' : 'rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4'}>
        <p className="mb-2 label-caps text-txt-tertiary">{t('appDownload.windowsTitle')}</p>
        <a
          href={release.installerUrl}
          {...downloadLinkAttrs(release.installerUrl)}
          className={primary
            ? 'btn-primary inline-flex items-center justify-center gap-2 w-full px-4 py-2.5 text-sm rounded-lg'
            : 'inline-flex items-center gap-2 text-sm font-medium text-txt-link hover:text-txt-primary transition-colors'}
        >
          {DOWNLOAD_ICON}
          {t('appDownload.installer')}
        </a>
        <p className="mt-2 text-xs text-txt-tertiary">
          {t('appDownload.installerNote')}
          {' · '}
          {t('appDownload.version', { version: release.version })}
          {release.installerSize !== null && <>{' · '}{f.formatBytes(release.installerSize)}</>}
        </p>
        {release.portableUrl && (
          <div className="mt-3 border-t border-white/[0.06] pt-3">
            <a
              href={release.portableUrl}
              {...downloadLinkAttrs(release.portableUrl)}
              className="inline-flex items-center gap-2 text-sm font-medium text-txt-link hover:text-txt-primary transition-colors"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="7" y="3" width="10" height="18" rx="2" />
                <path d="M10 7h4M12 15v2" />
              </svg>
              {t('appDownload.portable')}
            </a>
            <p className="mt-1.5 text-xs text-txt-tertiary text-pretty">
              {t('appDownload.portableNote')}
              {release.portableSize !== null && <>{' · '}{f.formatBytes(release.portableSize)}</>}
            </p>
            {release.portableUpdaterUrl && (
              <p className="mt-2 text-xs text-txt-tertiary text-pretty">
                <a
                  href={release.portableUpdaterUrl}
                  {...downloadLinkAttrs(release.portableUpdaterUrl)}
                  className="font-medium text-txt-link hover:text-txt-primary transition-colors"
                >
                  {t('appDownload.portableUpdater')}
                </a>
                {' · '}
                {t('appDownload.portableUpdaterNote')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );

  const macBlock = (release: AxonMacRelease | null, primary: boolean, arch: DetectedPlatform['arch']): JSX.Element => {
    const box = primary ? 'rounded-2xl border border-accent-primary/30 bg-white/[0.05] p-4' : 'rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4';
    if (!release) {
      return (
        <div key="mac" className={box}>
          <p className="mb-2 label-caps text-txt-tertiary">{t('appDownload.macTitle')}</p>
          <p className="text-sm text-txt-secondary text-pretty">{t('appDownload.macPending')}</p>
        </div>
      );
    }
    const main = primaryMacBuild(release, arch === 'arm64' || arch === 'x64' ? arch : null);
    const others = release.builds.filter(build => build !== main);
    return (
      <div key="mac" className={box}>
        <p className="mb-2 label-caps text-txt-tertiary">{t('appDownload.macTitle')}</p>
        <a
          href={main.url}
          download
          className={primary
            ? 'btn-primary inline-flex items-center justify-center gap-2 w-full px-4 py-2.5 text-sm rounded-lg'
            : 'inline-flex items-center gap-2 text-sm font-medium text-txt-link hover:text-txt-primary transition-colors'}
        >
          {DOWNLOAD_ICON}
          {t(MAC_LABEL[main.arch])}
        </a>
        <p className="mt-2 text-xs text-txt-tertiary">
          {t('appDownload.version', { version: release.version })}
          {main.size !== null && <>{' · '}{f.formatBytes(main.size)}</>}
          {others.map(build => (
            <React.Fragment key={build.arch}>
              {' · '}
              <a href={build.url} download className="text-txt-link hover:text-txt-primary transition-colors">
                {t(MAC_LABEL[build.arch])}
              </a>
            </React.Fragment>
          ))}
        </p>
        <p className="mt-2 text-xs text-txt-tertiary text-pretty">{t('appDownload.macNote')}</p>
      </div>
    );
  };

  let blocks: JSX.Element[] = [];
  const hasAnyLocalFeed = state.phase === 'ready' && Boolean(state.windows || state.mac || state.server);
  const githubFallback = state.phase === 'ready' && !hasAnyLocalFeed
    ? buildGitHubReleaseFallback(instanceInfo?.version)
    : null;
  const hasLocalDesktop = state.phase === 'ready' && Boolean(state.windows || state.mac);
  const effectiveServer = state.phase === 'ready' ? (state.server ?? githubFallback?.server ?? null) : null;

  if (state.phase === 'ready' && hasLocalDesktop) {
    const onMac = state.platform.os === 'mac';
    const windows = state.windows ? windowsBlock(state.windows, !onMac) : null;
    // Off a Mac the visitor's own CPU says nothing about the Mac they mean, so
    // the Apple silicon build, what nearly every Mac sold now runs, leads.
    const mac = macBlock(state.mac, onMac, onMac ? state.platform.arch : 'arm64');
    blocks = (onMac ? [mac, windows] : [windows, mac]).filter((block): block is JSX.Element => block !== null);
  } else if (githubFallback) {
    blocks = [windowsBlock(githubFallback.windows, true)];
  }

  return (
    <section aria-labelledby="app-download-title" className="space-y-5">
      <div>
        <Heading id="app-download-title" className="font-display text-2xl leading-tight font-semibold text-txt-primary">
          {t('appDownload.title')}
        </Heading>
        <p className="mt-2 text-sm text-txt-secondary text-pretty">{t('appDownload.lead')}</p>
      </div>

      {state.phase === 'loading' && (
        <p className="text-sm text-txt-tertiary" role="status">{t('appDownload.loading')}</p>
      )}

      {blocks.length > 0 && <div className="space-y-3">{blocks}</div>}

      {state.phase === 'ready' && !hasLocalDesktop && !githubFallback && (
        <div className="rounded-2xl border border-accent-primary/30 bg-white/[0.05] p-4">
          <p className="mb-2 label-caps text-txt-tertiary">{t('appDownload.githubReleasesTitle')}</p>
          <a
            href={GITHUB_RELEASES_LATEST_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary inline-flex items-center justify-center gap-2 w-full px-4 py-2.5 text-sm rounded-lg"
          >
            {DOWNLOAD_ICON}
            {t('appDownload.githubReleasesAction')}
          </a>
          <p className="mt-2 text-xs text-txt-tertiary text-pretty">{t('appDownload.githubReleasesNote')}</p>
        </div>
      )}

      {effectiveServer && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
          <p className="mb-2 label-caps text-txt-tertiary">
            {t('appDownload.serverTitle')}
          </p>
          <a
            href={effectiveServer.downloadUrl}
            {...downloadLinkAttrs(effectiveServer.downloadUrl)}
            className="inline-flex items-center gap-2 text-sm font-medium text-txt-link hover:text-txt-primary transition-colors"
          >
            {DOWNLOAD_ICON}
            {t('appDownload.serverDownload')}
          </a>
          <p className="mt-2 text-xs text-txt-tertiary">
            {t('appDownload.version', { version: effectiveServer.version })}
            {effectiveServer.size !== null && <>{' · '}{f.formatBytes(effectiveServer.size)}</>}
          </p>
          <p className="mt-2 text-xs text-txt-tertiary text-pretty">{t('appDownload.serverNote')}</p>
          <p className="mt-1.5 text-xs text-txt-tertiary text-pretty">{t('appDownload.serverAutoUpdateNote')}</p>
          {effectiveServer.changelog.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-txt-tertiary">
              {effectiveServer.changelog.slice(0, 3).map((item, idx) => (
                <li key={idx} className="text-pretty">{item}</li>
              ))}
            </ul>
          )}
          {effectiveServer.migrationPackage && (
            <p className="mt-3 border-t border-white/[0.06] pt-3 text-xs text-txt-tertiary text-pretty">
              {t('appDownload.serverMigrationLead')}{' '}
              <a
                href={effectiveServer.migrationPackage.downloadUrl}
                {...downloadLinkAttrs(effectiveServer.migrationPackage.downloadUrl)}
                className="font-medium text-txt-link hover:text-txt-primary transition-colors"
              >
                {t('appDownload.serverMigrationLink')}
              </a>
              {effectiveServer.migrationPackage.size !== null && (
                <>{' · '}{f.formatBytes(effectiveServer.migrationPackage.size)}</>
              )}
            </p>
          )}
        </div>
      )}

      {githubFallback && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
          <p className="mb-2 label-caps text-txt-tertiary">{t('appDownload.githubReleasesTitle')}</p>
          <a
            href={githubFallback.releasePageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 text-sm font-medium text-txt-link hover:text-txt-primary transition-colors"
          >
            {DOWNLOAD_ICON}
            {t('appDownload.githubReleasesAction')}
          </a>
          <p className="mt-2 text-xs text-txt-tertiary text-pretty">{t('appDownload.githubReleasesNote')}</p>
        </div>
      )}

      <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
        <p className="mb-1 label-caps text-txt-tertiary">{t('appDownload.browserTitle')}</p>
        <p className="text-xs text-txt-tertiary text-pretty">{t('appDownload.browserNote')}</p>
      </div>
    </section>
  );
}
