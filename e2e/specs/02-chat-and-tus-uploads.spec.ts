import { expect, test } from '@playwright/test';
import {
  attachErrorAndCspWatchers,
  ensureAccount,
  loginInBrowser,
} from '../helpers/axonFixtures.js';

test.describe('Chat & tus File Uploads', () => {
  test('sends a real message and uploads an accented PT-BR file via tus without 415/errors', async ({ page, request }) => {
    const account = await ensureAccount(request, 'pw_chat');
    test.skip(!account, 'Closed registration without E2E_USER/E2E_PASS or E2E_INVITE_TOKEN');
    if (!account) return;

    const watchers = await attachErrorAndCspWatchers(page);

    // Provision a space + text channel via API so the UI opens straight into a live chat room.
    const spRes = await request.post('/api/spaces', {
      headers: { Authorization: `Bearer ${account.token}` },
      data: { name: `E2E Chat ${Date.now()}` },
    });
    expect(spRes.status()).toBe(201);
    const space = await spRes.json() as { id: string };

    const detailsRes = await request.get(`/api/spaces/${space.id}`, {
      headers: { Authorization: `Bearer ${account.token}` },
    });
    const details = await detailsRes.json() as { channels: Array<{ id: string; type: string }> };
    const textChannel = details.channels.find((c) => c.type === 'text');
    expect(textChannel).toBeTruthy();

    await loginInBrowser(page, account.username, account.password);
    await page.goto(`/channels/${space.id}/${textChannel!.id}`);

    const composer = page.locator('textarea, [contenteditable="true"]').first();
    await expect(composer).toBeVisible({ timeout: 15_000 });

    const marker = `e2e-msg-${Date.now()}`;
    await composer.fill(marker);
    await composer.press('Enter');
    await expect(page.getByText(marker)).toBeVisible({ timeout: 10_000 });

    // Real file upload via hidden file input with Portuguese accented filename.
    const fileInput = page.locator('input[type="file"]').first();
    if (await fileInput.count()) {
      const tusCreatePromise = page.waitForResponse(
        (res) => res.url().includes('/api/files') && res.request().method() === 'POST',
        { timeout: 15_000 },
      );
      const tusPatchPromise = page.waitForResponse(
        (res) => res.url().includes('/api/files/') && res.request().method() === 'PATCH' && res.status() === 200,
        { timeout: 15_000 },
      );

      await fileInput.setInputFiles({
        name: 'Relatório ação.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Conteúdo de verificação E2E com acentuação.', 'utf8'),
      });

      const tusCreate = await tusCreatePromise;
      expect(tusCreate.status()).toBe(201);
      expect(tusCreate.status()).not.toBe(415);

      const tusPatch = await tusPatchPromise;
      expect(tusPatch.status()).toBe(200);

      await composer.press('Enter');
      await expect(page.getByText('Relatório ação.txt')).toBeVisible({ timeout: 15_000 });
    }

    await watchers.assertClean();
  });
});
