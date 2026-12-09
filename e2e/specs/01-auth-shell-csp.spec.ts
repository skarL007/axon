import { expect, test } from '@playwright/test';
import {
  attachErrorAndCspWatchers,
  ensureAccount,
  loginInBrowser,
} from '../helpers/axonFixtures.js';

test.describe('Auth, App Shell & Runtime CSP', () => {
  test('renders login page with zero console/pageerror and zero CSP violations', async ({ page }) => {
    const watchers = await attachErrorAndCspWatchers(page);
    await page.goto('/login');

    await expect(page.locator('input[type="password"]').first()).toBeVisible();
    await expect(page.locator('button[type="submit"]').first()).toBeVisible();

    // Invalid login shows feedback without crashing the app shell.
    await page.locator('input[autocomplete="username"], input[name="username"], input[type="text"]').first().fill('nonexistent_e2e_user');
    await page.locator('input[type="password"]').first().fill('wrong_password_123');
    await page.locator('button[type="submit"]').first().click();
    await expect(page).toHaveURL(/\/login/);

    await watchers.assertClean();
  });

  test('signs in, persists session across reload, and keeps horizontal scroll clean', async ({ page, request }) => {
    const account = await ensureAccount(request, 'pw_auth');
    test.skip(!account, 'Closed registration without E2E_USER/E2E_PASS or E2E_INVITE_TOKEN');
    if (!account) return;

    const watchers = await attachErrorAndCspWatchers(page);
    await loginInBrowser(page, account.username, account.password);

    // Reload must preserve authenticated session (does not bounce back to /login).
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page).not.toHaveURL(/\/login/);

    // Verify no accidental horizontal overflow on desktop or mobile viewports.
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflowPx).toBeLessThanOrEqual(2);

    await watchers.assertClean();
  });
});
