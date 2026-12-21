#!/usr/bin/env node
/**
 * Post-deploy QA & Smoke Gate for Axon (VPS Docker isolated stack or local staging).
 *
 * Zero external dependencies — runs on Node 22/24 ESM directly (no package.json
 * so monorepo version-consistency discovery stays unaffected).
 *
 * Non-destructive by default (read-only probes). Authenticated checks (tus
 * upload behind proxy, WS ready, Range/416) run only when
 * QA_AUTH_TOKEN / --auth-token or QA_USER + QA_PASS are supplied; tokens and
 * passwords are NEVER printed.
 *
 * Usage:
 *   node scripts/qa-vps.mjs --url https://chat.example.com
 *   node scripts/qa-vps.mjs --url http://127.0.0.1:8130 --allow-http --expect-version 1.8.3
 *   QA_AUTH_TOKEN=... node scripts/qa-vps.mjs --url https://chat.example.com --json /tmp/qa-report.json
 *   node scripts/qa-vps.mjs --url https://chat.example.com --docker-host local --container axon
 *
 * Exit codes:
 *   0 = all blocking checks passed
 *   1 = one or more blocking checks failed (trigger rollback / block promotion)
 *   2 = invalid CLI arguments
 */
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateServiceWorker, validateVersionJson, validateServerFeedJson } from './check-build-invariants.mjs';

function parseArgs(argv) {
  const opts = {
    url: process.env.QA_URL || '',
    livekitUrl: process.env.QA_LIVEKIT_URL || '',
    authToken: process.env.QA_AUTH_TOKEN || '',
    qaUser: process.env.QA_USER || '',
    qaPass: process.env.QA_PASS || '',
    expectVersion: process.env.QA_EXPECT_VERSION || '',
    expectCommit: process.env.QA_EXPECT_COMMIT || '',
    allowHttp: false,
    allowOpenRegistration: false,
    requireWebDist: false,
    requireDesktopFeeds: false,
    dockerHost: '',
    container: 'axon',
    livekitContainer: 'axon-livekit',
    jsonOut: '',
    timeoutMs: 12_000,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--livekit-url' && argv[i + 1]) opts.livekitUrl = argv[++i];
    else if (a === '--auth-token' && argv[i + 1]) opts.authToken = argv[++i];
    else if (a === '--qa-user' && argv[i + 1]) opts.qaUser = argv[++i];
    else if (a === '--qa-pass' && argv[i + 1]) opts.qaPass = argv[++i];
    else if (a === '--expect-version' && argv[i + 1]) opts.expectVersion = argv[++i];
    else if (a === '--expect-commit' && argv[i + 1]) opts.expectCommit = argv[++i];
    else if (a === '--allow-http') opts.allowHttp = true;
    else if (a === '--allow-open-registration') opts.allowOpenRegistration = true;
    else if (a === '--require-web-dist') opts.requireWebDist = true;
    else if (a === '--require-desktop-feeds') opts.requireDesktopFeeds = true;
    else if (a === '--docker-host' && argv[i + 1]) opts.dockerHost = argv[++i];
    else if (a === '--container' && argv[i + 1]) opts.container = argv[++i];
    else if (a === '--livekit-container' && argv[i + 1]) opts.livekitContainer = argv[++i];
    else if (a === '--json' && argv[i + 1]) opts.jsonOut = argv[++i];
    else if (a === '--timeout' && argv[i + 1]) opts.timeoutMs = Number(argv[++i]) || 12_000;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/qa-vps.mjs --url <https://host> [options]');
      process.exit(0);
    }
  }
  if (!opts.url) {
    console.error('Error: --url <base-url> (or QA_URL env) is required.');
    process.exit(2);
  }
  opts.url = opts.url.replace(/\/+$/, '');
  return opts;
}

function parseCsp(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 0) out[tokens[0]] = tokens.slice(1);
  }
  return out;
}

function hasNoStore(header) {
  const v = String(header || '').toLowerCase();
  return v.includes('no-store') || v.includes('no-cache');
}

function rawRequest(targetUrl, { method = 'GET', rawPath = null, headers = {}, body = null, timeoutMs = 12_000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const transport = u.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: rawPath ?? `${u.pathname}${u.search}`,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            bodyBuffer: buf,
            bodyText: buf.toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

function inspectTlsCert(hostname, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect(
      {
        host: hostname,
        port: Number(port) || 443,
        servername: hostname,
        ALPNProtocols: ['h2', 'http/1.1'],
        rejectUnauthorized: true,
        timeout: timeoutMs,
      },
      () => {
        const cert = sock.getPeerCertificate();
        const protocol = sock.getProtocol();
        const alpn = sock.alpnProtocol || 'http/1.1';
        sock.end();
        if (!cert || !cert.valid_to) {
          reject(new Error('No peer TLS certificate presented'));
          return;
        }
        const expiresAt = Date.parse(cert.valid_to);
        const daysRemaining = Math.floor((expiresAt - Date.now()) / (1000 * 60 * 60 * 24));
        resolve({ subject: cert.subject?.CN ?? '', validTo: cert.valid_to, daysRemaining, protocol, alpn });
      },
    );
    sock.on('timeout', () => {
      sock.destroy();
      reject(new Error('TLS handshake timed out'));
    });
    sock.on('error', reject);
  });
}

function tusMeta(fields) {
  return Object.entries(fields)
    .map(([k, v]) => `${k} ${Buffer.from(v, 'utf8').toString('base64')}`)
    .join(',');
}

async function runQa(opts) {
  const results = [];
  const startedAt = Date.now();
  const baseUrl = new URL(opts.url);

  async function check(block, name, fn, { blocking = true } = {}) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      results.push({ block, name, status: 'PASS', blocking, ms: Date.now() - t0, detail: detail || '' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ block, name, status: blocking ? 'FAIL' : 'WARN', blocking, ms: Date.now() - t0, detail: msg });
    }
  }

  function skip(block, name, reason) {
    results.push({ block, name, status: 'SKIP', blocking: false, ms: 0, detail: reason });
  }

  const fetchTimed = async (relPath, init = {}) => {
    const url = relPath.startsWith('http') ? relPath : `${opts.url}${relPath}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
    try {
      return await fetch(url, {
        redirect: 'manual',
        signal: ac.signal,
        ...init,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  // ── Block 1: TLS & Transport ───────────────────────────────────────────────
  if (baseUrl.protocol === 'https:') {
    await check('1.TLS', 'Valid TLS certificate (>= 14 days remaining)', async () => {
      const info = await inspectTlsCert(baseUrl.hostname, baseUrl.port || 443, opts.timeoutMs);
      if (info.daysRemaining < 14) {
        throw new Error(`Certificate expires in ${info.daysRemaining}d (${info.validTo})`);
      }
      return `${info.protocol} / ALPN=${info.alpn} / CN=${info.subject} / ${info.daysRemaining}d left`;
    });

    await check('1.TLS', 'HSTS header on HTTPS response', async () => {
      const res = await fetchTimed('/api/health');
      const hsts = res.headers.get('strict-transport-security');
      if (!hsts || !/max-age=\d+/i.test(hsts)) {
        throw new Error(`Missing or invalid Strict-Transport-Security: ${hsts ?? '(absent)'}`);
      }
      return hsts;
    }, { blocking: false });

    await check('1.TLS', 'HTTP redirects to HTTPS', async () => {
      const httpUrl = `http://${baseUrl.hostname}/api/health`;
      const res = await fetchTimed(httpUrl);
      if (![301, 302, 307, 308].includes(res.status)) {
        throw new Error(`Expected 301/308 redirect from HTTP, got ${res.status}`);
      }
      const loc = res.headers.get('location') || '';
      if (!loc.startsWith('https://')) {
        throw new Error(`HTTP redirect target is not HTTPS: ${loc}`);
      }
      return `${res.status} -> ${loc}`;
    }, { blocking: false });
  } else if (opts.allowHttp) {
    skip('1.TLS', 'TLS checks', `HTTP target allowed via --allow-http (${opts.url})`);
  } else {
    results.push({
      block: '1.TLS',
      name: 'HTTPS required',
      status: 'FAIL',
      blocking: true,
      ms: 0,
      detail: `Target is plain HTTP (${opts.url}); pass --allow-http for loopback/staging`,
    });
  }

  // ── Block 2: Health & Instance Info ────────────────────────────────────────
  let instanceInfo = null;
  await check('2.Health', 'GET /api/health returns 200 ok quickly', async () => {
    const t0 = Date.now();
    const res = await fetchTimed('/api/health');
    const elapsed = Date.now() - t0;
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body?.status !== 'ok') throw new Error(`Unexpected body: ${JSON.stringify(body)}`);
    return `200 ok in ${elapsed}ms`;
  });

  await check('2.Health', 'GET /api/instance/info metadata, no-store, version & privacy posture', async () => {
    const res = await fetchTimed('/api/instance/info');
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const cc = res.headers.get('cache-control') || '';
    if (!hasNoStore(cc)) throw new Error(`Missing no-store Cache-Control: "${cc}"`);
    instanceInfo = await res.json();
    if (opts.expectVersion && instanceInfo.version !== opts.expectVersion) {
      throw new Error(`version=${instanceInfo.version}, expected ${opts.expectVersion}`);
    }
    if (opts.expectCommit && instanceInfo.commit !== opts.expectCommit) {
      throw new Error(`commit=${instanceInfo.commit}, expected ${opts.expectCommit}`);
    }
    if (!opts.allowOpenRegistration) {
      if (instanceInfo.registrationOpen !== false) {
        throw new Error('registrationOpen is true on private instance (pass --allow-open-registration if intended)');
      }
      if (instanceInfo.federatedRegistrationOpen !== false) {
        throw new Error('federatedRegistrationOpen is true on private instance');
      }
    }
    return `v${instanceInfo.version} commit=${instanceInfo.commit ?? 'null'} webBuildId=${instanceInfo.webBuildId ?? 'null'}`;
  });

  // ── Block 3: Security Headers, CSP & CORS ──────────────────────────────────
  await check('3.Security', 'Enforcing CSP & hardened static headers on /api/instance/info', async () => {
    const res = await fetchTimed('/api/instance/info');
    const cspRaw = res.headers.get('content-security-policy');
    if (!cspRaw) throw new Error('Missing Content-Security-Policy header');
    if (res.headers.get('content-security-policy-report-only')) {
      throw new Error('Unexpected Content-Security-Policy-Report-Only header');
    }
    const csp = parseCsp(cspRaw);
    if (!csp['object-src']?.includes("'none'")) throw new Error("CSP missing object-src 'none'");
    if (!csp['frame-ancestors']?.includes("'none'")) throw new Error("CSP missing frame-ancestors 'none'");
    if (!csp['base-uri']?.includes("'self'")) throw new Error("CSP missing base-uri 'self'");
    if (csp['script-src']?.includes("'unsafe-inline'")) throw new Error("CSP script-src permits 'unsafe-inline'");
    if (res.headers.get('x-content-type-options') !== 'nosniff') throw new Error('Missing X-Content-Type-Options: nosniff');
    if ((res.headers.get('x-frame-options') || '').toUpperCase() !== 'DENY') throw new Error('Missing X-Frame-Options: DENY');
    if (res.headers.get('cross-origin-resource-policy') !== 'cross-origin') {
      throw new Error(`Unexpected CORP: ${res.headers.get('cross-origin-resource-policy')}`);
    }
    return 'CSP enforcing + nosniff + DENY + CORP cross-origin';
  });

  await check('3.Security', 'CORS never grants Access-Control-Allow-Credentials to foreign origins', async () => {
    const res = await fetchTimed('/api/instance/info', { headers: { Origin: 'https://evil.example' } });
    if (res.headers.get('access-control-allow-credentials') !== null) {
      throw new Error(`Dangerous Access-Control-Allow-Credentials=${res.headers.get('access-control-allow-credentials')}`);
    }
    return 'no credentialed CORS';
  });

  await check('3.Security', 'POST /api/csp-report accepts violation report with 204', async () => {
    const res = await fetchTimed('/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': { 'violated-directive': 'img-src', 'blocked-uri': 'https://qa.invalid' } }),
    });
    if (res.status !== 204) throw new Error(`Expected 204, got ${res.status}`);
    return '204';
  });

  // ── Block 4: PWA sw.js & version.json ──────────────────────────────────────
  await check('4.PrivacyPWA', 'PWA /sw.js and /version.json satisfy no-store, no skipWaiting, no excluded chunks', async () => {
    const swRes = await fetchTimed('/sw.js');
    if (swRes.status === 404 && !opts.requireWebDist) {
      return 'web dist not served on this endpoint (sw.js=404)';
    }
    if (swRes.status !== 200) throw new Error(`GET /sw.js returned ${swRes.status}`);
    const swCc = swRes.headers.get('cache-control') || '';
    if (!hasNoStore(swCc)) throw new Error(`/sw.js missing no-store Cache-Control: "${swCc}"`);
    const swSource = await swRes.text();
    const swEval = validateServiceWorker(swSource);
    if (swEval.errors.length > 0) {
      throw new Error(swEval.errors.join(' | '));
    }

    const vRes = await fetchTimed('/version.json');
    if (vRes.status !== 200) throw new Error(`GET /version.json returned ${vRes.status}`);
    const vCc = vRes.headers.get('cache-control') || '';
    if (!hasNoStore(vCc)) throw new Error(`/version.json missing no-store Cache-Control: "${vCc}"`);
    const vEval = validateVersionJson(await vRes.text(), instanceInfo?.version ?? null);
    if (vEval.errors.length > 0) throw new Error(vEval.errors.join(' | '));
    if (instanceInfo?.webBuildId && vEval.data?.buildId && instanceInfo.webBuildId !== vEval.data.buildId) {
      throw new Error(`webBuildId mismatch: instance/info=${instanceInfo.webBuildId} vs version.json=${vEval.data.buildId}`);
    }
    return `sw.js OK (${swEval.precacheCount} precached), version.json buildId=${vEval.data?.buildId}`;
  });

  // ── Block 5: Auth Boundary & Closed Registration ───────────────────────────
  await check('5.Auth', 'Closed registration, invalid login sanitization & protected endpoints return 401/403', async () => {
    if (!opts.allowOpenRegistration) {
      const reg = await fetchTimed('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: `qa_probe_${Date.now()}`, password: 'NotARealPassword123!' }),
      });
      if (![403, 429].includes(reg.status)) {
        throw new Error(`Expected 403 on closed registration, got ${reg.status}`);
      }
    }

    const badLogin = await fetchTimed('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'nonexistent_qa_user_xyz', password: 'wrongpassword' }),
    });
    if (![401, 429].includes(badLogin.status)) {
      throw new Error(`Expected 401 on invalid login, got ${badLogin.status}`);
    }
    const loginText = await badLogin.text();
    if (/stack|at\s+\w+\s+\(|sqlite/i.test(loginText)) {
      throw new Error('Error response leaked internal stack/sqlite details');
    }

    for (const priv of ['/api/users/@me', '/api/spaces', '/api/admin/users']) {
      const r = await fetchTimed(priv);
      if (r.status !== 401) throw new Error(`Protected route ${priv} returned ${r.status} without auth`);
    }
    return 'registration closed + 401 boundaries enforced';
  });

  // ── Block 6: Desktop Feeds, /download & Path Traversal ─────────────────────
  await check('6.Desktop', '/download page, /desktop/ 404 JSON, anti-traversal & feed integrity', async () => {
    const missing = await fetchTimed('/desktop/__qa_nonexistent_feed__.yml');
    if (missing.status !== 404) throw new Error(`Missing desktop feed returned ${missing.status}, expected 404`);
    const missingCt = missing.headers.get('content-type') || '';
    if (missingCt.includes('text/html')) {
      throw new Error('Missing /desktop/* route fell back to SPA text/html instead of 404 JSON');
    }

    // Pass rawPath verbatim so WHATWG URL normalization does not collapse %2e%2e client-side.
    const trav = await rawRequest(opts.url, {
      rawPath: '/desktop/%2e%2e/backspace.db',
      timeoutMs: opts.timeoutMs,
    });
    if (![400, 403, 404].includes(trav.status) || trav.bodyText.includes('SQLite format 3')) {
      throw new Error(`Path traversal probe returned ${trav.status}`);
    }

    const dl = await fetchTimed('/download');
    if (dl.status === 200) {
      const ct = dl.headers.get('content-type') || '';
      if (!ct.includes('text/html')) throw new Error(`/download returned non-HTML content-type: ${ct}`);
    } else if (opts.requireWebDist) {
      throw new Error(`GET /download returned ${dl.status}`);
    }

    const checkedFeeds = [];
    for (const name of ['latest.yml', 'latest-portable.yml', 'latest-mac.yml']) {
      const res = await fetchTimed(`/desktop/${name}`);
      if (res.status === 404) continue;
      if (res.status !== 200) throw new Error(`/desktop/${name} returned ${res.status}`);
      const cc = res.headers.get('cache-control') || '';
      if (!hasNoStore(cc)) throw new Error(`/desktop/${name} missing no-store/no-cache Cache-Control: "${cc}"`);
      const text = await res.text();
      const mPath = /^path:\s*['"]?([^\s'"]+)/m.exec(text);
      if (!mPath?.[1]) throw new Error(`/desktop/${name} missing path: field`);
      const head = await fetchTimed(`/desktop/${encodeURIComponent(mPath[1])}`, { method: 'HEAD' });
      if (head.status !== 200) throw new Error(`/desktop/${name} artifact ${mPath[1]} HEAD returned ${head.status}`);
      checkedFeeds.push(name);
    }

    const srvRes = await fetchTimed('/desktop/latest-server.json');
    if (srvRes.status === 200) {
      const cc = srvRes.headers.get('cache-control') || '';
      if (!hasNoStore(cc)) throw new Error(`/desktop/latest-server.json missing no-store Cache-Control: "${cc}"`);
      const srvEval = validateServerFeedJson(await srvRes.text());
      if (srvEval.errors.length > 0) throw new Error(srvEval.errors.join(' | '));
      checkedFeeds.push('latest-server.json');
    } else if (srvRes.status !== 404) {
      throw new Error(`/desktop/latest-server.json returned ${srvRes.status}`);
    }

    if (opts.requireDesktopFeeds && checkedFeeds.length === 0) {
      throw new Error('No desktop/server release feeds present under /desktop/');
    }
    return `404 JSON + anti-traversal OK; feeds=[${checkedFeeds.join(', ') || 'none'}]`;
  });

  // Resolve auth token if QA_USER + QA_PASS supplied without QA_AUTH_TOKEN
  let token = opts.authToken;
  if (!token && opts.qaUser && opts.qaPass) {
    await check('7.WS', 'Authenticate QA account for authenticated probes', async () => {
      const res = await fetchTimed('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: opts.qaUser, password: opts.qaPass }),
      });
      if (res.status !== 200) throw new Error(`QA login failed: HTTP ${res.status}`);
      const json = await res.json();
      if (!json?.token) throw new Error('QA login response missing token');
      token = json.token;
      return 'authenticated';
    });
  }

  // ── Block 7: Real WebSocket (/ws) ──────────────────────────────────────────
  await check('7.WS', 'WebSocket /ws upgrades and rejects invalid auth cleanly', async () => {
    const wsUrl = `${opts.url.replace(/^http/, 'ws')}/ws`;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('WS invalid-auth probe timed out'));
      }, 6_000);
      const ws = new WebSocket(wsUrl);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token: 'invalid.qa.jwt' }));
      });
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'error') {
          clearTimeout(timer);
          ws.close();
          resolve();
        } else if (msg.type === 'ready') {
          clearTimeout(timer);
          ws.close();
          reject(new Error('SECURITY BUG: invalid JWT received WS ready'));
        }
      });
      ws.addEventListener('close', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`WS connection failed to ${wsUrl}`));
      });
    });
    return 'WS upgrade OK + invalid token rejected';
  });

  if (token) {
    await check('7.WS', 'Authenticated WebSocket receives ready event', async () => {
      const wsUrl = `${opts.url.replace(/^http/, 'ws')}/ws`;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          try { ws.close(); } catch { /* ignore */ }
          reject(new Error('Timed out waiting for WS ready'));
        }, 6_000);
        const ws = new WebSocket(wsUrl);
        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token }));
        });
        ws.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'ready') {
            clearTimeout(timer);
            ws.close();
            resolve();
          } else if (msg.type === 'error') {
            clearTimeout(timer);
            ws.close();
            reject(new Error(`WS auth error: ${msg.message || msg.code || 'unknown'}`));
          }
        });
        ws.addEventListener('error', () => {
          clearTimeout(timer);
          reject(new Error('Authenticated WS error'));
        });
      });
      return 'auth -> ready OK';
    });

    // ── Block 8: Real tus Upload Behind Proxy + Range/416 ──────────────────
    await check('8.Uploads', 'tus POST (no Content-Type) + PATCH + Range/416 + RFC 5987 + sandbox CSP', async () => {
      const payload = Buffer.from('axon-vps-qa-upload-verification!', 'utf8'); // 32 bytes
      const createRes = await rawRequest(`${opts.url}/api/files/`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'tus-resumable': '1.0.0',
          'upload-length': String(payload.length),
          'upload-metadata': tusMeta({ filename: 'qa-verificação.txt', filetype: 'text/plain' }),
          'transfer-encoding': 'chunked',
        },
        timeoutMs: opts.timeoutMs,
      });
      if (createRes.status !== 201) {
        throw new Error(`POST /api/files/ without Content-Type returned ${createRes.status} (expected 201, never 415)`);
      }
      const loc = String(createRes.headers.location || '');
      if (!/^\/api\/files\/[A-Za-z0-9_-]+$/.test(loc)) {
        throw new Error(`Expected relative Location /api/files/<id>, got "${loc}"`);
      }

      const patchRes = await rawRequest(`${opts.url}${loc}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${token}`,
          'tus-resumable': '1.0.0',
          'upload-offset': '0',
          'content-type': 'application/offset+octet-stream',
          'content-length': String(payload.length),
        },
        body: payload,
        timeoutMs: opts.timeoutMs,
      });
      if (patchRes.status !== 200) {
        throw new Error(`PATCH ${loc} returned ${patchRes.status}: ${patchRes.bodyText.slice(0, 200)}`);
      }
      const att = JSON.parse(patchRes.bodyText);
      if (!att?.filename) throw new Error('Final PATCH did not return attachment filename');

      const dlRes = await fetchTimed(`/api/uploads/${encodeURIComponent(att.filename)}`);
      if (dlRes.status !== 200) throw new Error(`GET /api/uploads/${att.filename} returned ${dlRes.status}`);
      const dlCsp = dlRes.headers.get('content-security-policy') || '';
      if (!dlCsp.includes("default-src 'none'")) {
        throw new Error(`Upload response missing sandbox CSP default-src 'none': "${dlCsp}"`);
      }
      const disp = dlRes.headers.get('content-disposition') || '';
      if (!disp.includes("filename*=UTF-8''")) {
        throw new Error(`Upload Content-Disposition missing RFC 5987 filename*=UTF-8'': "${disp}"`);
      }

      const rangeOk = await fetchTimed(`/api/uploads/${encodeURIComponent(att.filename)}`, {
        headers: { Range: 'bytes=0-7' },
      });
      if (rangeOk.status !== 206) throw new Error(`Valid Range returned ${rangeOk.status}, expected 206`);
      const part = Buffer.from(await rangeOk.arrayBuffer());
      if (part.length !== 8) throw new Error(`Range 0-7 returned ${part.length} bytes`);

      const rangeBad = await fetchTimed(`/api/uploads/${encodeURIComponent(att.filename)}`, {
        headers: { Range: 'bytes=999999-' },
      });
      if (rangeBad.status !== 416) throw new Error(`Out-of-bounds Range returned ${rangeBad.status}, expected 416`);

      return `tus 201+200, sandbox CSP, RFC5987, 206 & 416 OK (id=${att.id})`;
    });
  } else {
    skip('8.Uploads', 'Authenticated tus upload & WS ready', 'no QA_AUTH_TOKEN / QA_USER provided (read-only mode)');
  }

  // ── Block 9: LiveKit & Voice ───────────────────────────────────────────────
  await check('9.LiveKit', 'POST /api/livekit/token requires authentication (401)', async () => {
    const res = await fetchTimed('/api/livekit/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'qa-probe' }),
    });
    if (res.status !== 401) throw new Error(`Expected 401, got ${res.status}`);
    return '401';
  });

  if (opts.livekitUrl) {
    await check('9.LiveKit', `LiveKit endpoint reachable (${opts.livekitUrl})`, async () => {
      const httpLk = opts.livekitUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
      const res = await fetchTimed(httpLk);
      if (res.status >= 500) throw new Error(`LiveKit returned HTTP ${res.status}`);
      return `HTTP ${res.status}`;
    });
  } else {
    skip('9.LiveKit', 'LiveKit public endpoint reachability', 'pass --livekit-url to probe');
  }

  // ── Block 10: Docker Hardening & SQLite Integrity (local VPS mode) ─────────
  if (opts.dockerHost === 'local') {
    await check('10.Docker', `Container "${opts.container}" healthy, non-root, cap_drop ALL, no-new-privileges, memory limit`, async () => {
      const raw = execFileSync('docker', ['inspect', opts.container], { encoding: 'utf8', timeout: 8_000 });
      const info = JSON.parse(raw)[0];
      if (!info) throw new Error(`Container ${opts.container} not found`);
      const health = info.State?.Health?.Status ?? info.State?.Status;
      if (health !== 'healthy' && health !== 'running') throw new Error(`Unhealthy state: ${health}`);
      if (info.State?.OOMKilled) throw new Error('Container was OOMKilled');
      if ((info.RestartCount ?? 0) > 0) throw new Error(`Container has RestartCount=${info.RestartCount}`);
      const user = String(info.Config?.User || '');
      if (!user || user === 'root' || user === '0' || user === '0:0') {
        throw new Error(`Container running as root/unset user: "${user}"`);
      }
      const capDrop = info.HostConfig?.CapDrop || [];
      if (!capDrop.some((c) => String(c).toUpperCase() === 'ALL')) {
        throw new Error(`CapDrop missing ALL: ${JSON.stringify(capDrop)}`);
      }
      const secOpt = info.HostConfig?.SecurityOpt || [];
      if (!secOpt.some((s) => String(s).includes('no-new-privileges'))) {
        throw new Error(`SecurityOpt missing no-new-privileges: ${JSON.stringify(secOpt)}`);
      }
      if (!info.HostConfig?.Memory || info.HostConfig.Memory <= 0) {
        throw new Error('Container missing memory limit');
      }
      return `status=${health} user=${user} memLimit=${Math.round(info.HostConfig.Memory / (1024 * 1024))}MiB`;
    });

    await check('10.Docker', 'Host disk free space > 15% on /', async () => {
      const df = execFileSync('df', ['-P', '/'], { encoding: 'utf8', timeout: 5_000 });
      const line = df.trim().split('\n').pop() || '';
      const pctMatch = /(\d+)%/.exec(line);
      if (!pctMatch) throw new Error(`Could not parse df output: ${line}`);
      const usedPct = Number(pctMatch[1]);
      if (usedPct >= 85) throw new Error(`Root filesystem usage critical: ${usedPct}%`);
      return `root disk used=${usedPct}%`;
    });

    const dbCandidate = '/opt/axon-isolated/data/backspace.db';
    if (existsSync(dbCandidate)) {
      await check('10.Docker', 'SQLite read-only PRAGMA integrity_check on isolated DB', async () => {
        const out = execFileSync(
          'python3',
          [
            '-c',
            "import pathlib, sqlite3, sys; c = sqlite3.connect(f'{pathlib.Path(sys.argv[1]).resolve().as_uri()}?mode=ro', uri=True); print(c.execute('PRAGMA integrity_check').fetchone()[0])",
            dbCandidate,
          ],
          { encoding: 'utf8', timeout: 10_000 },
        ).trim();
        if (out !== 'ok') throw new Error(`integrity_check returned: ${out}`);
        return 'ok';
      });
    }
  } else {
    skip('10.Docker', 'Container hardening & SQLite integrity', 'pass --docker-host local on the VPS to run');
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const warned = results.filter((r) => r.status === 'WARN').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;

  const report = {
    target: opts.url,
    timestamp: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    summary: { passed, failed, warned, skipped, ok: failed === 0 },
    checks: results,
  };

  for (const r of results) {
    const icon = r.status === 'PASS' ? 'PASS' : r.status === 'FAIL' ? 'FAIL' : r.status === 'WARN' ? 'WARN' : 'SKIP';
    console.log(`[${icon}] [${r.block}] ${r.name} (${r.ms}ms)${r.detail ? ` — ${r.detail}` : ''}`);
  }
  console.log(`\nQA Summary: ${passed} passed, ${failed} failed, ${warned} warned, ${skipped} skipped (${report.durationMs}ms)`);

  if (opts.jsonOut) {
    writeFileSync(path.resolve(opts.jsonOut), JSON.stringify(report, null, 2));
    console.log(`JSON report written to ${path.resolve(opts.jsonOut)}`);
  }

  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  runQa(opts).catch((err) => {
    console.error(`[qa-vps] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
