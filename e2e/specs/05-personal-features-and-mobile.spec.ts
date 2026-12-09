import { expect, test } from '@playwright/test';
import {
  attachErrorAndCspWatchers,
  ensureAccount,
  loginInBrowser,
} from '../helpers/axonFixtures.js';

test.describe('Mobile Layouts & Reduced Motion', () => {
  test('unauthenticated login screen renders cleanly with zero horizontal overflow', async ({ page }) => {
    const watchers = await attachErrorAndCspWatchers(page);

    await page.goto('/login', { waitUntil: 'networkidle' });
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflowPx).toBeLessThanOrEqual(2);

    await watchers.assertClean();
  });

  test('authenticated shell respects data-motion="reduced" with no overflow on mobile/landscape', async ({ page, request }) => {
    const account = await ensureAccount(request, 'pw_priv');
    test.skip(!account, 'Closed registration without E2E_USER/E2E_PASS or E2E_INVITE_TOKEN');
    if (!account) return;

    const watchers = await attachErrorAndCspWatchers(page);

    await loginInBrowser(page, account.username, account.password);
    await page.waitForLoadState('networkidle');

    // Reduced-motion toggle via root attribute must not throw or overflow viewport on mobile/landscape.
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-motion', 'reduced');
    });
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflowPx).toBeLessThanOrEqual(2);

    await watchers.assertClean();
  });
});
