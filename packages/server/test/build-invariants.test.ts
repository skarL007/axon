import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveTestRunRoot } from './helpers/twoInstanceHarness.js';
// @ts-expect-error -- plain ESM CLI script with exported pure validators
import { validateServiceWorker, validateVersionJson, validateServerFeedJson, validateDesktopFeeds } from '../../../scripts/check-build-invariants.mjs';

const VALID_SW = [
  'define(["./workbox-1234"],function(s){"use strict";',
  'importScripts("sw-rollover.js"),',
  'self.addEventListener("message",e=>{e.data&&"SKIP_WAITING"===e.data.type&&self.skipWaiting()}),',
  's.clientsClaim(),',
  's.precacheAndRoute([{url:"sw-rollover.js",revision:"abc"},{url:"assets/index-123.js",revision:null}]),',
  's.cleanupOutdatedCaches(),',
  's.registerRoute(({request:s,url:e})=>"navigate"===s.mode&&![/^\\/api/,/^\\/ws/,/^\\/uploads/,/^\\/desktop/].some(s=>s.test(e.pathname)),new s.NetworkFirst({cacheName:"axon-html-nav",networkTimeoutSeconds:4}),"GET")});',
].join('');

describe('check-build-invariants (Layer 0)', () => {
  it('accepts a compliant prompt-mode NetworkFirst sw.js without private chunks or precached index.html', () => {
    const res = validateServiceWorker(VALID_SW);
    expect(res.errors).toEqual([]);
    expect(res.precacheCount).toBe(2);
  });

  it('rejects Cache-First NavigationRoute or precached index.html (1-F5 update regression guard)', () => {
    const cacheFirstSw = VALID_SW
      .replace('{url:"sw-rollover.js",revision:"abc"}', '{url:"index.html",revision:"abc"}')
      .replace(
        's.registerRoute(({request:s,url:e})=>"navigate"===s.mode&&![/^\\/api/,/^\\/ws/,/^\\/uploads/,/^\\/desktop/].some(s=>s.test(e.pathname)),new s.NetworkFirst({cacheName:"axon-html-nav",networkTimeoutSeconds:4}),"GET")',
        's.registerRoute(new s.NavigationRoute(s.createHandlerBoundToURL("/index.html"),{denylist:[/^\\/api/,/^\\/ws/,/^\\/uploads/,/^\\/desktop/]}))',
      );
    const res = validateServiceWorker(cacheFirstSw);
    expect(res.errors.some((e: string) => /index\.html/i.test(e))).toBe(true);
    expect(res.errors.some((e: string) => /NetworkFirst/i.test(e))).toBe(true);
  });

  it('rejects unconditional self.skipWaiting() (C1 regression guard)', () => {
    const buggySw = VALID_SW.replace(
      'self.addEventListener("message",e=>{e.data&&"SKIP_WAITING"===e.data.type&&self.skipWaiting()}),',
      'self.skipWaiting(),',
    );
    const res = validateServiceWorker(buggySw);
    expect(res.errors.some((e: string) => /Unconditional skipWaiting/i.test(e))).toBe(true);
  });

  it('rejects DesktopDownloadPanel, camera-effects assets, and version.json in sw.js precache (C2 regression guard)', () => {
    const leakedSw = VALID_SW.replace(
      '{url:"assets/index-123.js",revision:null}',
      [
        '{url:"assets/DesktopDownloadPanel-abc.js",revision:null}',
        '{url:"camera-effects/model.tflite",revision:"1"}',
        '{url:"version.json",revision:"1"}',
      ].join(','),
    );
    const res = validateServiceWorker(leakedSw);
    expect(res.errors.length).toBeGreaterThanOrEqual(3);
    expect(res.errors.some((e: string) => e.includes('DesktopDownloadPanel'))).toBe(true);
    expect(res.errors.some((e: string) => e.includes('camera-effects/'))).toBe(true);
    expect(res.errors.some((e: string) => e.includes('version.json'))).toBe(true);
  });

  it('rejects missing /desktop in the NetworkFirst navigation exclusion list (A5 regression guard)', () => {
    const oldDenySw = VALID_SW.replace(
      '[/^\\/api/,/^\\/ws/,/^\\/uploads/,/^\\/desktop/]',
      '[/^\\/api/,/^\\/ws/,/^\\/uploads/]',
    );
    const res = validateServiceWorker(oldDenySw);
    expect(res.errors.some((e: string) => e.includes('/desktop'))).toBe(true);
  });

  it('validates version.json shape and lockstep version', () => {
    const ok = validateVersionJson(
      JSON.stringify({ version: '1.8.1', buildId: 'a1b2c3d4e5f6', builtAt: '2026-12-08T12:00:00.000Z' }),
      '1.8.1',
    );
    expect(ok.errors).toEqual([]);

    const mismatch = validateVersionJson(
      JSON.stringify({ version: '1.8.0', buildId: 'bad!', builtAt: 'not-a-date' }),
      '1.8.1',
    );
    expect(mismatch.errors.length).toBe(3);
  });

  it('validates latest-server.json contract and desktop feed directories', () => {
    const root = resolveTestRunRoot();
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(path.join(root, 'feeds-'));
    try {
      const dummyExe = Buffer.from('MZ-dummy-exe-bytes');
      const dummyZip = Buffer.from('PK-dummy-server-zip');
      const dummyMig = Buffer.from('PK-dummy-migration-zip');
      writeFileSync(path.join(dir, 'Axon-1.8.1-win-x64.exe'), dummyExe);
      writeFileSync(path.join(dir, 'Axon-1.8.1-win-x64-portable.exe'), dummyExe);
      writeFileSync(path.join(dir, 'Axon-Servidor-1.8.1.zip'), dummyZip);
      writeFileSync(path.join(dir, 'Migrar-Axon-Servidor.zip'), dummyMig);

      const sha512 = createHash('sha512').update(dummyExe).digest('base64');
      const zipSha256 = createHash('sha256').update(dummyZip).digest('hex');
      const migSha256 = createHash('sha256').update(dummyMig).digest('hex');

      writeFileSync(
        path.join(dir, 'latest.yml'),
        `version: 1.8.1\nfiles:\n  - url: Axon-1.8.1-win-x64.exe\n    sha512: ${sha512}\n    size: ${dummyExe.length}\npath: Axon-1.8.1-win-x64.exe\nsha512: ${sha512}\n`,
      );
      writeFileSync(
        path.join(dir, 'latest-portable.yml'),
        `version: 1.8.1\nfiles:\n  - url: Axon-1.8.1-win-x64-portable.exe\n    sha512: ${sha512}\n    size: ${dummyExe.length}\npath: Axon-1.8.1-win-x64-portable.exe\nsha512: ${sha512}\n`,
      );

      const serverFeed = JSON.stringify({
        schemaVersion: 1,
        version: '1.8.1',
        commit: 'deadbee',
        releasedAt: '2026-12-08T12:00:00.000Z',
        changelog: ['Security & QA'],
        downloadPageUrl: 'https://chat.axon.example/download',
        fullPackage: {
          filename: 'Axon-Servidor-1.8.1.zip',
          url: 'https://chat.axon.example/desktop/Axon-Servidor-1.8.1.zip',
          size: dummyZip.length,
          sha256: zipSha256,
        },
        migrationPackage: {
          filename: 'Migrar-Axon-Servidor.zip',
          url: 'https://chat.axon.example/desktop/Migrar-Axon-Servidor.zip',
          size: dummyMig.length,
          sha256: migSha256,
        },
      });
      writeFileSync(path.join(dir, 'latest-server.json'), serverFeed);

      expect(validateServerFeedJson(serverFeed, { feedDir: dir, verifyFiles: true }).errors).toEqual([]);
      const dirRes = validateDesktopFeeds(dir, { verifyFiles: true, strictVersions: true });
      expect(dirRes.errors).toEqual([]);
      expect(dirRes.checked).toBe(3);

      // Bad sha256 fails cleanly
      const bad = validateServerFeedJson(serverFeed.replace(zipSha256, 'short'));
      expect(bad.errors.some((e: string) => e.includes('sha256'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
