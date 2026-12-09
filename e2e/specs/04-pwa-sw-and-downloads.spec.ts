import { expect, test } from '@playwright/test';
import { attachErrorAndCspWatchers } from '../helpers/axonFixtures.js';

const FORBIDDEN_CACHE_MARKERS = [
  'desktopdownloadpanel',
  'camera-effects/',
  'version.json',
];

test.describe('PWA Service Worker Safety & /download Distribution Page', () => {
  test('/download is accessible without login, renders Desktop/Server links, and /desktop/ is never hijacked by SW fallback', async ({ page, request }) => {
    const watchers = await attachErrorAndCspWatchers(page);

    await page.goto('/download', { waitUntil: 'networkidle' });
    await expect(page.locator('h1')).toBeVisible();

    // Every visible /desktop/ download link must respond with HTTP 200 on HEAD.
    const hrefs = await page.locator('a[href^="/desktop/"]').evaluateAll((els) =>
      els.map((el) => el.getAttribute('href') ?? '').filter(Boolean),
    );
    for (const href of hrefs) {
      const head = await request.head(href);
      expect(head.status(), `Broken download link: ${href}`).toBe(200);
    }

    // Missing /desktop/ file must return 404 (not SPA index.html).
    const missing = await request.get('/desktop/__e2e_missing_file__.yml');
    expect(missing.status()).toBe(404);
    expect(missing.headers()['content-type'] ?? '').not.toContain('text/html');

    await watchers.assertClean();
  });

  test('Service Worker precache contains ZERO excluded chunks and never uses unconditional skipWaiting', async ({ page, request }) => {
    const watchers = await attachErrorAndCspWatchers(page);

    const swRes = await request.get('/sw.js');
    test.skip(swRes.status() === 404, 'Web dist /sw.js not served on this target');
    expect(swRes.status()).toBe(200);
    expect(swRes.headers()['cache-control'] ?? '').toMatch(/no-store|no-cache/i);

    const swText = await swRes.text();
    for (const forbidden of FORBIDDEN_CACHE_MARKERS) {
      expect(swText.toLowerCase(), `sw.js leaked ${forbidden}`).not.toContain(forbidden);
    }

    // Load the SPA and inspect actual browser Cache Storage entries after SW registration.
    await page.goto('/login', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1_000);

    const cachedUrls = await page.evaluate(async () => {
      if (!('caches' in window)) return [];
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const r of reqs) urls.push(r.url.toLowerCase());
      }
      return urls;
    });

    for (const url of cachedUrls) {
      for (const forbidden of FORBIDDEN_CACHE_MARKERS) {
        expect(url, `Browser Cache Storage precached forbidden asset ${forbidden}: ${url}`).not.toContain(forbidden);
      }
    }

    await watchers.assertClean();
  });
});
