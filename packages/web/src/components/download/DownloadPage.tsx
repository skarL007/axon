import React, { type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AuthShell } from '../auth/AuthShell';
import { AppDownloadCard } from './AppDownloadCard';
import { SourceCodeLink } from '../ui/SourceCodeLink';
import { useHomeInstanceInfo } from '../../hooks/useHomeInstanceInfo';

/**
 * /download: the desktop app, reachable without signing in, so the link can be
 * sent to someone before they have an account and the desktop app can open it
 * when it cannot update itself. Stands on the same stage as the sign-in pages.
 */
export function DownloadPage(): JSX.Element {
  const { t } = useTranslation('settings');
  const instanceInfo = useHomeInstanceInfo();
  return (
    <AuthShell
      after={(
        <Link
          to="/"
          className="mt-6 text-sm text-txt-secondary hover:text-txt-primary transition-colors"
        >
          {t('appDownload.openWeb')}
        </Link>
      )}
    >
      <AppDownloadCard headingLevel="h1" />
      {/* AGPL § 13: source offer for anonymous visitors on /download. */}
      {instanceInfo?.sourceCodeUrl && (
        <div className="mt-7 pt-4 border-t border-beam/[0.06] flex justify-center">
          <SourceCodeLink
            sourceCodeUrl={instanceInfo.sourceCodeUrl}
            version={instanceInfo.version}
            commit={instanceInfo.commit}
          />
        </div>
      )}
    </AuthShell>
  );
}
