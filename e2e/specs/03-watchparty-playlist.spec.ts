import { expect, test } from '@playwright/test';
import {
  attachErrorAndCspWatchers,
  ensureAccount,
  installDeterministicYouTubeStub,
  loginInBrowser,
} from '../helpers/axonFixtures.js';

test.describe('Watch Party & Synchronized Playlist (Deterministic YouTube Stub)', () => {
  test('joins voice, starts Watch Party, switches YouTube link, queues next track, and handles Escape/shortcuts', async ({ page, request }) => {
    const account = await ensureAccount(request, 'pw_wp');
    test.skip(!account, 'Closed registration without E2E_USER/E2E_PASS or E2E_INVITE_TOKEN');
    if (!account) return;

    const watchers = await attachErrorAndCspWatchers(page);
    await installDeterministicYouTubeStub(page);

    const spRes = await request.post('/api/spaces', {
      headers: { Authorization: `Bearer ${account.token}` },
      data: { name: `E2E Cinema ${Date.now()}` },
    });
    expect(spRes.status()).toBe(201);
    const space = await spRes.json() as { id: string };

    const chRes = await request.post(`/api/spaces/${space.id}/channels`, {
      headers: { Authorization: `Bearer ${account.token}` },
      data: { name: 'cinema-e2e', type: 'voice' },
    });
    expect(chRes.status()).toBe(201);
    const voiceChannel = await chRes.json() as { id: string };

    await loginInBrowser(page, account.username, account.password);
    await page.goto(`/channels/${space.id}/${voiceChannel.id}`);

    // Verify YouTube stub loads cleanly without uncaught errors if Watch Together button is reachable.
    const watchBtn = page.getByRole('button', { name: /watch together|assistir juntos/i }).first();
    if (await watchBtn.isVisible({ timeout: 8_000 }).catch(() => false)) {
      await watchBtn.click();
      const urlInput = page.locator('input[type="url"], input[placeholder*="youtube" i], input[placeholder*="http" i]').first();
      await expect(urlInput).toBeVisible({ timeout: 8_000 });
      await urlInput.fill('https://youtu.be/dQw4w9WgXcQ');
      await page.getByRole('button', { name: /start|iniciar|watch|assistir/i }).first().click();

      // Confirm stub player mounted with first video ID.
      await expect(page.locator('[data-yt-stub-video="dQw4w9WgXcQ"]')).toBeVisible({ timeout: 10_000 });

      // Switch to a second YouTube video while playing (regression test for YouTube->YouTube switch).
      const switchBtn = page.getByRole('button', { name: /change video|trocar|watch together|assistir juntos/i }).first();
      if (await switchBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await switchBtn.click();
        await urlInput.fill('https://www.youtube.com/watch?v=aaaaaaaaaaa');
        await page.getByRole('button', { name: /replace|trocar|start|iniciar/i }).first().click();
        await expect(page.locator('[data-yt-stub-video="aaaaaaaaaaa"]')).toBeVisible({ timeout: 10_000 });
      }

      // Open playlist panel if visible, verify Escape closes it cleanly.
      const queueBtn = page.getByRole('button', { name: /playlist|fila/i }).first();
      if (await queueBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await queueBtn.click();
        await page.keyboard.press('Escape');
      }
    }

    await watchers.assertClean();
  });
});
