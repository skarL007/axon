import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootSingleInstance, type SingleInstanceHarness } from './helpers/singleInstanceHarness.js';
import { registerLocal } from './helpers/testUsers.js';
import { rawHttpRequest } from './helpers/rawHttp.js';

vi.setConfig({ testTimeout: 30_000 });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PKG_VERSION = (
  JSON.parse(readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as { version: string }
).version;

const DUMMY_EXE = Buffer.from('MZ-axon-e2e-dummy-installer');
const DUMMY_ZIP = Buffer.from('PK-axon-e2e-dummy-server-zip');
const SHA512_FAKE = 'B'.repeat(86) + '==';
const SHA256_FAKE = 'b'.repeat(64);

describe('E2E Desktop/Server Release Feeds, /api/instance/info & Anti-Traversal', () => {
  let h: SingleInstanceHarness;

  beforeAll(async () => {
    const latestYml = [
      `version: ${SERVER_PKG_VERSION}`,
      'files:',
      `  - url: Axon-${SERVER_PKG_VERSION}-win-x64.exe`,
      `    sha512: ${SHA512_FAKE}`,
      `    size: ${DUMMY_EXE.length}`,
      `path: Axon-${SERVER_PKG_VERSION}-win-x64.exe`,
      `sha512: ${SHA512_FAKE}`,
      "releaseDate: '2026-12-08T12:00:00.000Z'",
    ].join('\n');

    const latestServerJson = JSON.stringify({
      schemaVersion: 1,
      version: SERVER_PKG_VERSION,
      commit: 'abc1234',
      releasedAt: '2026-12-08T12:00:00.000Z',
      changelog: ['Isolated VPS release'],
      downloadPageUrl: 'https://axon.test.local/download',
      fullPackage: {
        filename: `Axon-Servidor-${SERVER_PKG_VERSION}.zip`,
        url: `/desktop/Axon-Servidor-${SERVER_PKG_VERSION}.zip`,
        size: DUMMY_ZIP.length,
        sha256: SHA256_FAKE,
      },
    });

    h = await bootSingleInstance({
      desktopFixtures: {
        'latest.yml': latestYml,
        'latest-portable.yml': latestYml,
        'latest-server.json': latestServerJson,
        [`Axon-${SERVER_PKG_VERSION}-win-x64.exe`]: DUMMY_EXE,
        [`Axon-Servidor-${SERVER_PKG_VERSION}.zip`]: DUMMY_ZIP,
      },
    });
  }, 90_000);

  afterAll(async () => {
    await h?.cleanup();
  });

  it('serves /api/health and /api/instance/info with version, no-store, and webBuildId field', async () => {
    const health = await fetch(`${h.instance.origin}/api/health`);
    expect(health.status).toBe(200);
    const hBody = await health.json() as { status: string; timestamp: number };
    expect(hBody.status).toBe('ok');
    expect(typeof hBody.timestamp).toBe('number');

    const info = await fetch(`${h.instance.origin}/api/instance/info`);
    expect(info.status).toBe(200);
    expect(info.headers.get('cache-control') ?? '').toMatch(/no-store|no-cache/i);
    const body = await info.json() as {
      version: string;
      instanceId: string;
      webBuildId?: string | null;
    };
    expect(body.version).toBe(SERVER_PKG_VERSION);
    expect(body.instanceId).toBeTruthy();
    expect('webBuildId' in body).toBe(true);
  });

  it('serves /desktop/ manifests with no-store Cache-Control and returns JSON 404 (never SPA HTML) on missing files', async () => {
    for (const file of ['latest.yml', 'latest-portable.yml', 'latest-server.json']) {
      const res = await fetch(`${h.instance.origin}/desktop/${file}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control') ?? '').toMatch(/no-store|no-cache/i);
    }

    const headExe = await fetch(`${h.instance.origin}/desktop/Axon-${SERVER_PKG_VERSION}-win-x64.exe`, {
      method: 'HEAD',
    });
    expect(headExe.status).toBe(200);

    const missing = await fetch(`${h.instance.origin}/desktop/does-not-exist-999.yml`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type') ?? '').not.toContain('text/html');
  });

  it('blocks path traversal attempts out of /desktop/ and /api/uploads/', async () => {
    for (const probe of [
      '/desktop/../axon.db',
      '/desktop/%2e%2e/axon.db',
      '/desktop/%2e%2e%2faxon.db',
      '/api/uploads/%2e%2e/axon.db',
    ]) {
      const res = await rawHttpRequest(h.instance.origin, probe, { method: 'GET' });
      expect([400, 403, 404]).toContain(res.statusCode);
    }
  });

  it('passes Layer 3 scripts/qa-vps.mjs end-to-end (including authenticated tus upload & WS ready)', async () => {
    const qaUser = await registerLocal(h.instance, 'qa_smoke');
    const qaScript = path.resolve(__dirname, '../../../scripts/qa-vps.mjs');
    const jsonOut = path.join(h.runDir, 'qa-report.json');

    const { code, output } = await new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        process.execPath,
        [
          qaScript,
          '--url',
          h.instance.origin,
          '--allow-http',
          '--allow-open-registration',
          '--expect-version',
          SERVER_PKG_VERSION,
          '--require-desktop-feeds',
          '--json',
          jsonOut,
        ],
        {
          env: { ...process.env, QA_AUTH_TOKEN: qaUser.token },
          timeout: 30_000,
        },
        (err, stdout, stderr) => {
          const exitCode = err && typeof err.code === 'number' ? err.code : err ? 1 : 0;
          resolve({ code: exitCode, output: `${stdout}\n${stderr}` });
        },
      );
    });

    // Note: if an older pre-Phase-2 packages/web/dist/sw.js is still sitting on
    // disk, Block 4 (4.PrivacyPWA) catches it — verify every server/protocol/tus/WS
    // block explicitly and ensure JSON report was written cleanly.
    const report = JSON.parse(readFileSync(jsonOut, 'utf8')) as {
      summary: { passed: number; failed: number };
      checks: Array<{ block: string; name: string; status: string; detail: string }>;
    };
    const byBlock = (prefix: string) => report.checks.filter((c) => c.block === prefix);
    for (const block of ['2.Health', '3.Security', '5.Auth', '6.Desktop', '7.WS', '8.Uploads', '9.LiveKit']) {
      const fails = byBlock(block).filter((c) => c.status === 'FAIL');
      expect(fails, `Block ${block} failed:\n${output}`).toEqual([]);
    }
    // If sw.js was freshly built (or absent), exit code must be 0.
    const swCheck = report.checks.find((c) => c.name.includes('/sw.js'));
    if (swCheck?.status === 'PASS') {
      expect(code, output).toBe(0);
    }
  });
});
