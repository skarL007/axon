import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Resolve a pre-installed Chromium/Chrome/Edge binary without downloading any
 * browsers onto C:. Inside the official `mcr.microsoft.com/playwright` Docker
 * container on the VPS or CircleCI, `executablePath` stays undefined so
 * Playwright uses the container's bundled Chromium directly.
 */
function resolveExecutablePath(): string | undefined {
  const explicit = process.env.PLAYWRIGHT_CHROME_PATH?.trim();
  if (explicit && existsSync(explicit)) return explicit;

  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(
        process.env.LOCALAPPDATA ?? '',
        'ms-playwright',
        'chromium-1254',
        'chrome-win64',
        'chrome.exe',
      ),
    ];
    for (const c of candidates) {
      if (c && existsSync(c)) return c;
    }
  }
  return undefined;
}

const executablePath = resolveExecutablePath();
const baseURL = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8130').replace(/\/+$/, '');
const artifactsDir = process.env.E2E_ARTIFACTS_DIR?.trim()
  || path.resolve(REPO_ROOT, 'tests', 'e2e-artifacts');

export default defineConfig({
  testDir: path.join(__dirname, 'specs'),
  outputDir: artifactsDir,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(artifactsDir, 'html-report'), open: 'never' }],
  ],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === '1',
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  projects: [
    {
      name: 'desktop-chromium',
      use: {
        browserName: 'chromium',
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
      },
    },
    {
      name: 'mobile-android',
      use: {
        browserName: 'chromium',
        viewport: { width: 360, height: 800 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'mobile-iphone',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'mobile-landscape',
      use: {
        browserName: 'chromium',
        viewport: { width: 844, height: 390 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
