#!/usr/bin/env node
/**
 * Post-build invariant gate for Axon web bundles and distribution feeds.
 *
 * Complements `scripts/check-precache-size.mjs` (which checks bundle size only)
 * by enforcing security, privacy, and update-safety invariants on the built
 * artifacts:
 *   1. `packages/web/dist/sw.js` MUST NOT call unconditional `self.skipWaiting()`
 *      (only message-gated `SKIP_WAITING` is allowed so active calls, Watch Party,
 *      recordings, and transfers are never dropped mid-session).
 *   2. `packages/web/dist/sw.js` precache manifest MUST NOT include excluded
 *      assets (`index.html`, `DesktopDownloadPanel*`, `version.json`,
 *      `camera-effects/`).
 *   3. `packages/web/dist/sw.js` `navigateFallbackDenylist` MUST exclude
 *      `/api`, `/ws`, `/uploads`, and `/desktop`.
 *   4. `packages/web/dist/version.json` MUST exist and carry valid `version`,
 *      `buildId`, and ISO-8601 `builtAt` matching the monorepo release version.
 *   5. Optional feed checks (`--desktop-dir <dir>` or `--check-feeds`):
 *      validates `latest.yml`, `latest-portable.yml`, `latest-mac.yml`, and
 *      `latest-server.json` whenever present.
 *
 * Usage:
 *   node scripts/check-build-invariants.mjs
 *   node scripts/check-build-invariants.mjs --dist packages/web/dist
 *   node scripts/check-build-invariants.mjs --desktop-dir data/desktop [--strict-versions] [--no-verify-files]
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const FORBIDDEN_PRECACHE_PATTERNS = [
  { name: 'index.html', re: /(?:^|\/)index\.html$/i },
  { name: 'DesktopDownloadPanel', re: /(?:^|\/)DesktopDownloadPanel[^/]*$/i },
  { name: 'version.json', re: /(?:^|\/)version\.json$/i },
  { name: 'camera-effects/', re: /(?:^|\/)camera-effects\//i },
  { name: 'mascot/live25d/', re: /(?:^|\/)mascot\/live25d\//i },
];

export const REQUIRED_DENYLIST_PREFIXES = ['api', 'ws', 'uploads', 'desktop'];

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

function sha256HexFile(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function sha512Base64File(filePath) {
  return createHash('sha512').update(readFileSync(filePath)).digest('base64');
}

/**
 * Parse precache URLs from Workbox's `precacheAndRoute([...])` call.
 * Accepts both quoted (`url:"..."`) and single-quoted variants.
 */
export function extractPrecacheUrls(swSource) {
  const call = /precacheAndRoute\(\[(.*?)\]/s.exec(swSource);
  if (!call) {
    throw new Error('sw.js has no precacheAndRoute([...]) call');
  }
  return [...call[1].matchAll(/url:\s*["']([^"']+)["']/g)].map((m) => m[1]);
}

/**
 * Detect unconditional `skipWaiting()` calls in Workbox's generated `sw.js`.
 * A prompt-mode worker may only invoke `self.skipWaiting()` inside an explicit
 * `SKIP_WAITING` message listener.
 */
export function findUnconditionalSkipWaiting(swSource) {
  const violations = [];
  const re = /\bskipWaiting\s*\(/g;
  let match;
  while ((match = re.exec(swSource)) !== null) {
    const start = Math.max(0, match.index - 160);
    const contextBefore = swSource.slice(start, match.index);
    const guardedByMessage = /SKIP_WAITING/.test(contextBefore);
    if (!guardedByMessage) {
      const snippet = swSource.slice(Math.max(0, match.index - 40), match.index + 30);
      violations.push(`Unconditional skipWaiting() near: ${snippet}`);
    }
  }
  return violations;
}

/**
 * Verify that HTML navigations use NetworkFirst (never Cache-First precache
 * NavigationRoute, which would block 1-F5 updates) and exclude every required
 * non-SPA prefix (`/api`, `/ws`, `/uploads`, `/desktop`).
 */
export function checkNavigateFallbackDenylist(swSource) {
  const errors = [];

  // Forbid Cache-First NavigationRoute bound to precached /index.html.
  if (/createHandlerBoundToURL\s*\(\s*["']\/?index\.html["']\s*\)/.test(swSource)) {
    errors.push('sw.js uses Cache-First NavigationRoute for index.html (breaks 1-F5 updates; use NetworkFirst)');
  }

  // Require NetworkFirst navigation route with mode === "navigate" and excluded prefixes.
  const navRoute = /registerRoute\s*\(([\s\S]*?NetworkFirst\s*\(\s*\{[\s\S]*?\}\s*\))/.exec(swSource);
  if (!navRoute) {
    errors.push('sw.js is missing a NetworkFirst navigation route (required for 1-F5 updates)');
    return errors;
  }

  const routeBody = navRoute[1];
  if (!/(?:["']navigate["']\s*===\s*[\w$.]+\.mode|[\w$.]+\.mode\s*===\s*["']navigate["'])/.test(routeBody)) {
    errors.push('NetworkFirst route in sw.js does not gate on request.mode === "navigate"');
  }
  if (!/cacheName\s*:\s*["']axon-html-nav["']/.test(routeBody)) {
    errors.push('NetworkFirst navigation route in sw.js is missing cacheName "axon-html-nav"');
  }

  for (const prefix of REQUIRED_DENYLIST_PREFIXES) {
    const pattern = new RegExp(`\\/\\^\\\\\\/${prefix}\\b`);
    if (!pattern.test(routeBody)) {
      errors.push(`NetworkFirst navigation exclusion list is missing /^\\/${prefix}/`);
    }
  }
  return errors;
}

/**
 * Validate `sw.js` source against all safety and privacy invariants.
 */
export function validateServiceWorker(swSource) {
  const errors = [];
  let urls = [];
  try {
    urls = extractPrecacheUrls(swSource);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  for (const v of findUnconditionalSkipWaiting(swSource)) {
    errors.push(v);
  }

  for (const url of urls) {
    const normalized = url.replace(/^\/+/, '');
    for (const rule of FORBIDDEN_PRECACHE_PATTERNS) {
      if (rule.re.test(normalized)) {
        errors.push(`Forbidden asset in sw.js precache (${rule.name}): ${url}`);
      }
    }
  }

  for (const err of checkNavigateFallbackDenylist(swSource)) {
    errors.push(err);
  }

  return { errors, precacheCount: urls.length };
}

/**
 * Validate `dist/sw-rollover.js` (if present): any `skipWaiting()` call must be
 * guarded by a marker cache check (`caches.has(...)`), and `activate` must
 * persist that marker cache so browsers do not trigger unprompted mid-call
 * takeovers on subsequent updates.
 */
export function validateSwRollover(rolloverSource) {
  const errors = [];
  const skipRe = /\bskipWaiting\s*\(/g;
  let match;
  while ((match = skipRe.exec(rolloverSource)) !== null) {
    const start = Math.max(0, match.index - 320);
    const contextBefore = rolloverSource.slice(start, match.index);
    const guardedByMarkerCache = /\bcaches\.has\s*\(/.test(contextBefore);
    if (!guardedByMarkerCache) {
      const snippet = rolloverSource.slice(Math.max(0, match.index - 40), match.index + 30);
      errors.push(`sw-rollover.js skipWaiting() is not guarded by caches.has(...) marker check near: ${snippet}`);
    }
  }
  const hasActivateMarker =
    /addEventListener\s*\(\s*["']activate["'][\s\S]*?\bcaches\.open\s*\(/.test(rolloverSource);
  if (!hasActivateMarker) {
    errors.push('sw-rollover.js is missing an activate listener that writes the protocol marker cache');
  }
  return { errors };
}

/**
 * Validate `packages/web/dist/version.json` payload.
 */
export function validateVersionJson(rawText, expectedVersion = null) {
  const errors = [];
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return { errors: [`version.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`], data: null };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { errors: ['version.json must be a JSON object'], data: null };
  }
  if (typeof parsed.version !== 'string' || !SEMVER_RE.test(parsed.version)) {
    errors.push(`version.json invalid "version": ${JSON.stringify(parsed.version)}`);
  } else if (expectedVersion && parsed.version !== expectedVersion) {
    errors.push(`version.json version "${parsed.version}" disagrees with package.json "${expectedVersion}"`);
  }
  if (typeof parsed.buildId !== 'string' || !/^[a-f0-9]{8,64}$/i.test(parsed.buildId)) {
    errors.push(`version.json invalid "buildId": ${JSON.stringify(parsed.buildId)}`);
  }
  if (typeof parsed.builtAt !== 'string' || Number.isNaN(Date.parse(parsed.builtAt))) {
    errors.push(`version.json invalid ISO-8601 "builtAt": ${JSON.stringify(parsed.builtAt)}`);
  }
  return { errors, data: parsed };
}

function readYamlField(yml, key) {
  const match = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm').exec(yml);
  return match?.[1] ? match[1].replace(/^['"]|['"]$/g, '') : null;
}

function validateArtifactRef(label, ref, feedDir, verifyFiles, errors) {
  if (!ref || typeof ref !== 'object') {
    errors.push(`${label}: must be an object`);
    return;
  }
  if (typeof ref.filename !== 'string' || !/^[\w.-]+$/.test(ref.filename)) {
    errors.push(`${label}.filename invalid: ${JSON.stringify(ref.filename)}`);
  }
  if (typeof ref.url !== 'string' || !/^https?:\/\/|^\/desktop\//.test(ref.url)) {
    errors.push(`${label}.url invalid: ${JSON.stringify(ref.url)}`);
  }
  if (typeof ref.size !== 'number' || !Number.isInteger(ref.size) || ref.size <= 0) {
    errors.push(`${label}.size must be a positive integer, got ${JSON.stringify(ref.size)}`);
  }
  if (typeof ref.sha256 !== 'string' || !SHA256_RE.test(ref.sha256)) {
    errors.push(`${label}.sha256 must be 64-char hex, got ${JSON.stringify(ref.sha256)}`);
  }
  if (verifyFiles && feedDir && typeof ref.filename === 'string' && /^[\w.-]+$/.test(ref.filename)) {
    const target = path.join(feedDir, ref.filename);
    if (!existsSync(target)) {
      errors.push(`${label}: referenced file missing on disk: ${ref.filename}`);
    } else {
      if (typeof ref.size === 'number') {
        const actualSize = statSync(target).size;
        if (actualSize !== ref.size) {
          errors.push(`${label}: size mismatch for ${ref.filename} (feed=${ref.size}, disk=${actualSize})`);
        }
      }
      if (typeof ref.sha256 === 'string' && SHA256_RE.test(ref.sha256)) {
        const actualSha256 = sha256HexFile(target);
        if (actualSha256.toLowerCase() !== ref.sha256.toLowerCase()) {
          errors.push(`${label}: sha256 mismatch for ${ref.filename} (feed=${ref.sha256}, disk=${actualSha256})`);
        }
      }
    }
  }
}

/**
 * Validate `/desktop/latest-server.json` contract.
 */
export function validateServerFeedJson(rawText, opts = {}) {
  const { feedDir = null, verifyFiles = false } = opts;
  const errors = [];
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    return { errors: [`latest-server.json invalid JSON: ${err instanceof Error ? err.message : String(err)}`], version: null };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { errors: ['latest-server.json must be a JSON object'], version: null };
  }
  if (data.schemaVersion !== 1) {
    errors.push(`latest-server.json schemaVersion must be 1, got ${JSON.stringify(data.schemaVersion)}`);
  }
  if (typeof data.version !== 'string' || !SEMVER_RE.test(data.version)) {
    errors.push(`latest-server.json invalid version: ${JSON.stringify(data.version)}`);
  }
  if (typeof data.commit !== 'string' || data.commit.trim().length < 4) {
    errors.push(`latest-server.json invalid commit: ${JSON.stringify(data.commit)}`);
  }
  if (typeof data.releasedAt !== 'string' || Number.isNaN(Date.parse(data.releasedAt))) {
    errors.push(`latest-server.json invalid releasedAt: ${JSON.stringify(data.releasedAt)}`);
  }
  if (!data.fullPackage && !data.appUpdate) {
    errors.push('latest-server.json must provide at least one of fullPackage or appUpdate');
  }
  if (data.fullPackage) {
    validateArtifactRef('latest-server.json fullPackage', data.fullPackage, feedDir, verifyFiles, errors);
  }
  if (data.appUpdate) {
    validateArtifactRef('latest-server.json appUpdate', data.appUpdate, feedDir, verifyFiles, errors);
    if (data.appUpdate.scripts) {
      validateArtifactRef('latest-server.json appUpdate.scripts', data.appUpdate.scripts, feedDir, verifyFiles, errors);
    }
    if (data.appUpdate.source) {
      validateArtifactRef('latest-server.json appUpdate.source', data.appUpdate.source, feedDir, verifyFiles, errors);
    }
  }
  if (data.webDelta) {
    validateArtifactRef('latest-server.json webDelta', data.webDelta, feedDir, verifyFiles, errors);
    if (!Array.isArray(data.webDelta.compatibleServerCommits) || data.webDelta.compatibleServerCommits.length === 0) {
      errors.push('latest-server.json webDelta.compatibleServerCommits must be a non-empty array');
    }
  }
  if (data.migrationPackage) {
    validateArtifactRef('latest-server.json migrationPackage', data.migrationPackage, feedDir, verifyFiles, errors);
  }
  return { errors, version: typeof data.version === 'string' ? data.version : null };
}

/**
 * Validate `latest.yml`, `latest-portable.yml`, `latest-mac.yml`, and
 * `latest-server.json` inside a desktop release directory (when present).
 */
export function validateDesktopFeeds(feedDir, opts = {}) {
  const { verifyFiles = true, strictVersions = false } = opts;
  const errors = [];
  const warnings = [];
  const versions = {};

  if (!existsSync(feedDir)) {
    return { errors, warnings, versions, checked: 0 };
  }

  let checked = 0;

  for (const name of ['latest.yml', 'latest-portable.yml']) {
    const full = path.join(feedDir, name);
    if (!existsSync(full)) continue;
    checked++;
    const yml = readFileSync(full, 'utf8');
    const version = readYamlField(yml, 'version');
    const artifact = readYamlField(yml, 'path');
    const sha512 = readYamlField(yml, 'sha512');
    if (!version || !SEMVER_RE.test(version)) {
      errors.push(`${name}: invalid or missing version`);
    } else {
      versions[name] = version;
    }
    if (!artifact || !/^[\w.-]+\.exe$/.test(artifact)) {
      errors.push(`${name}: invalid or missing .exe path (${JSON.stringify(artifact)})`);
    }
    if (!sha512 || sha512.length < 40) {
      errors.push(`${name}: missing or truncated top-level sha512`);
    }
    if (verifyFiles && artifact && /^[\w.-]+\.exe$/.test(artifact)) {
      const target = path.join(feedDir, artifact);
      if (!existsSync(target)) {
        errors.push(`${name}: referenced artifact missing on disk: ${artifact}`);
      } else {
        const sizeMatch = /^\s*size:\s*(\d+)\s*$/m.exec(yml);
        if (sizeMatch?.[1]) {
          const expectedSize = Number(sizeMatch[1]);
          const actualSize = statSync(target).size;
          if (actualSize !== expectedSize) {
            errors.push(`${name}: size mismatch for ${artifact} (yml=${expectedSize}, disk=${actualSize})`);
          }
        }
        if (sha512 && sha512.length >= 40) {
          const actualSha512 = sha512Base64File(target);
          if (actualSha512 !== sha512) {
            errors.push(`${name}: sha512 mismatch for ${artifact} (yml=${sha512}, disk=${actualSha512})`);
          }
        }
      }
    }
  }

  const macPath = path.join(feedDir, 'latest-mac.yml');
  if (existsSync(macPath)) {
    checked++;
    const yml = readFileSync(macPath, 'utf8');
    const version = readYamlField(yml, 'version');
    if (!version || !SEMVER_RE.test(version)) {
      errors.push('latest-mac.yml: invalid or missing version');
    } else {
      versions['latest-mac.yml'] = version;
    }
    const entries = [...yml.matchAll(/^\s*-\s+url:\s*['"]?([^\s'"]+)/gm)].map((m) => m[1]);
    if (entries.length === 0) {
      errors.push('latest-mac.yml: no artifact entries found under files:');
    }
    for (const file of entries) {
      if (!/^[\w.-]+\.(?:dmg|zip)$/.test(file)) {
        errors.push(`latest-mac.yml: invalid artifact name ${file}`);
      } else if (verifyFiles && !existsSync(path.join(feedDir, file))) {
        errors.push(`latest-mac.yml: referenced artifact missing on disk: ${file}`);
      }
    }
  }

  const serverFeedPath = path.join(feedDir, 'latest-server.json');
  if (existsSync(serverFeedPath)) {
    checked++;
    const res = validateServerFeedJson(readFileSync(serverFeedPath, 'utf8'), { feedDir, verifyFiles });
    errors.push(...res.errors);
    if (res.version) versions['latest-server.json'] = res.version;
  }

  const distinctVersions = [...new Set(Object.values(versions))];
  if (distinctVersions.length > 1) {
    const msg = `Feed versions differ across manifests: ${JSON.stringify(versions)}`;
    if (strictVersions) errors.push(msg);
    else warnings.push(msg);
  }

  return { errors, warnings, versions, checked };
}

function parseCliArgs(argv) {
  const opts = {
    distDir: path.join(ROOT, 'packages/web/dist'),
    desktopDir: null,
    checkFeeds: false,
    strictVersions: false,
    verifyFiles: true,
    allowMissingVersionJson: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dist' && argv[i + 1]) opts.distDir = path.resolve(argv[++i]);
    else if (arg === '--desktop-dir' && argv[i + 1]) {
      opts.desktopDir = path.resolve(argv[++i]);
      opts.checkFeeds = true;
    } else if (arg === '--check-feeds') {
      opts.checkFeeds = true;
      opts.desktopDir ??= path.join(ROOT, 'data/desktop');
    } else if (arg === '--strict-versions') opts.strictVersions = true;
    else if (arg === '--no-verify-files') opts.verifyFiles = false;
    else if (arg === '--allow-missing-version-json') opts.allowMissingVersionJson = true;
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const rootPkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const expectedVersion = typeof rootPkg.version === 'string' ? rootPkg.version : null;

  const errors = [];
  const warnings = [];

  const swPath = path.join(opts.distDir, 'sw.js');
  if (!existsSync(swPath)) {
    errors.push(`${path.relative(ROOT, swPath)} not found; run web build first`);
  } else {
    const swRes = validateServiceWorker(readFileSync(swPath, 'utf8'));
    errors.push(...swRes.errors);
    console.log(`[build-invariants] sw.js checked (${swRes.precacheCount} precached entries).`);
  }

  const swRolloverPath = path.join(opts.distDir, 'sw-rollover.js');
  if (existsSync(swRolloverPath)) {
    const rolloverRes = validateSwRollover(readFileSync(swRolloverPath, 'utf8'));
    errors.push(...rolloverRes.errors);
    console.log('[build-invariants] sw-rollover.js checked.');
  }

  const versionJsonPath = path.join(opts.distDir, 'version.json');
  if (!existsSync(versionJsonPath)) {
    if (!opts.allowMissingVersionJson) {
      errors.push(`${path.relative(ROOT, versionJsonPath)} not found; Vite build must emit dist/version.json`);
    } else {
      warnings.push(`${path.relative(ROOT, versionJsonPath)} not found (skipped by --allow-missing-version-json)`);
    }
  } else {
    const vRes = validateVersionJson(readFileSync(versionJsonPath, 'utf8'), expectedVersion);
    errors.push(...vRes.errors);
    if (vRes.data) {
      console.log(`[build-invariants] version.json OK (v${vRes.data.version}, buildId=${vRes.data.buildId}).`);
      const indexHtmlPath = path.join(opts.distDir, 'index.html');
      if (existsSync(indexHtmlPath)) {
        const html = readFileSync(indexHtmlPath, 'utf8');
        const metaMatch = /<meta\s+name=["']axon-build-id["']\s+content=["']([a-f0-9]{8,64})["']/i.exec(html);
        if (!metaMatch) {
          errors.push('dist/index.html is missing <meta name="axon-build-id" content="...">');
        } else if (metaMatch[1] !== vRes.data.buildId) {
          errors.push(`dist/index.html axon-build-id (${metaMatch[1]}) disagrees with version.json (${vRes.data.buildId})`);
        }
      }
    }
  }

  if (opts.checkFeeds && opts.desktopDir) {
    const fRes = validateDesktopFeeds(opts.desktopDir, {
      verifyFiles: opts.verifyFiles,
      strictVersions: opts.strictVersions,
    });
    errors.push(...fRes.errors);
    warnings.push(...fRes.warnings);
    console.log(`[build-invariants] desktop feeds checked (${fRes.checked} manifest(s) in ${opts.desktopDir}).`);
  }

  for (const w of warnings) {
    console.warn(`[build-invariants] WARN: ${w}`);
  }

  if (errors.length > 0) {
    console.error(`\n[build-invariants] FAILED (${errors.length} violation(s)):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log('[build-invariants] OK');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
