import React, { type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AuthShell } from '../auth/AuthShell';
import { AppDownloadCard } from './AppDownloadCard';

/**
 * /download: the desktop app, reachable without signing in, so the link can be
 * sent to someone before they have an account and the desktop app can open it
 * when it cannot update itself. Stands on the same stage as the sign-in pages.
 */
export function DownloadPage(): JSX.Element {
  const { t } = useTranslation('settings');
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
    </AuthShell>
  );
}
