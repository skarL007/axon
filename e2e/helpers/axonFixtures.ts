import crypto from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';

export interface PageWatchers {
  pageErrors: string[];
  cspViolations: Array<{ directive: string; blockedUri: string }>;
  server5xx: Array<{ url: string; status: number }>;
  assertClean: () => Promise<void>;
}

/**
 * Attach global runtime & CSP watchers to a Playwright page.
 * Collects uncaught exceptions (`pageerror`), real browser
 * `securitypolicyviolation` events, and unexpected HTTP 5xx API responses.
 */
export async function attachErrorAndCspWatchers(page: Page): Promise<PageWatchers> {
  const pageErrors: string[] = [];
  const server5xx: Array<{ url: string; status: number }> = [];

  await page.addInitScript(() => {
    const bag: Array<{ directive: string; blockedUri: string }> = [];
    (window as unknown as { __axonCspViolations?: typeof bag }).__axonCspViolations = bag;
    window.addEventListener('securitypolicyviolation', (ev) => {
      bag.push({
        directive: ev.violatedDirective || ev.effectiveDirective || 'unknown',
        blockedUri: ev.blockedURI || '',
      });
    });
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  page.on('response', (res) => {
    if (res.status() >= 500 && res.url().includes('/api/')) {
      server5xx.push({ url: res.url(), status: res.status() });
    }
  });

  return {
    pageErrors,
    cspViolations: [],
    server5xx,
    async assertClean() {
      const violations = await page.evaluate(() => {
        const w = window as unknown as {
          __axonCspViolations?: Array<{ directive: string; blockedUri: string }>;
        };
        return w.__axonCspViolations ?? [];
      });
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s): ${pageErrors.join(' | ')}`);
      }
      if (violations.length > 0) {
        throw new Error(`CSP violation(s): ${JSON.stringify(violations)}`);
      }
      if (server5xx.length > 0) {
        throw new Error(`Unexpected 5xx API response(s): ${JSON.stringify(server5xx)}`);
      }
    },
  };
}

export interface E2eAccount {
  id: string;
  username: string;
  password: string;
  token: string;
}

/**
 * Register a fresh account over HTTP API (requires open registration or an
 * invite token via `E2E_INVITE_TOKEN`). Returns null if registration is closed
 * and no invite token was supplied.
 */
export async function tryRegisterViaApi(
  request: APIRequestContext,
  prefix = 'pw',
): Promise<E2eAccount | null> {
  const suffix = crypto.randomBytes(4).toString('hex');
  const username = `${prefix}_${suffix}`;
  const password = `PwStrong_${suffix}!`;
  const inviteToken = process.env.E2E_INVITE_TOKEN?.trim() || undefined;

  const res = await request.post('/api/auth/register', {
    data: { username, password, displayName: username, inviteToken },
  });
  if (res.status() === 403) return null;
  if (!res.ok()) {
    throw new Error(`Register failed (${res.status()}): ${await res.text()}`);
  }
  const body = await res.json() as { token: string; user: { id: string } };
  return { id: body.user.id, username, password, token: body.token };
}

/**
 * Resolve an authenticated E2E account either from `E2E_USER`/`E2E_PASS` env
 * vars or by registering a fresh account on an open test server.
 */
export async function ensureAccount(
  request: APIRequestContext,
  prefix = 'pw',
): Promise<E2eAccount | null> {
  const envUser = process.env.E2E_USER?.trim();
  const envPass = process.env.E2E_PASS?.trim();
  if (envUser && envPass && prefix.startsWith('pw')) {
    const res = await request.post('/api/auth/login', {
      data: { username: envUser, password: envPass },
    });
    if (!res.ok()) {
      throw new Error(`E2E_USER login failed (${res.status()})`);
    }
    const body = await res.json() as { token: string; user: { id: string } };
    return { id: body.user.id, username: envUser, password: envPass, token: body.token };
  }
  return tryRegisterViaApi(request, prefix);
}

/** Sign into the Axon web UI via the standard login form. */
export async function loginInBrowser(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"], input[name="username"], input[type="text"]').first().fill(username);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15_000 });
}

/**
 * Intercept YouTube IFrame API requests with a fast, deterministic in-page stub
 * so Watch Party browser tests never depend on external network/YouTube embeds.
 */
export async function installDeterministicYouTubeStub(page: Page): Promise<void> {
  const stubJs = `
    (function () {
      const instances = [];
      window.__axonYtInstances = instances;
      class StubYTPlayer {
        constructor(mount, options) {
          this._mount = typeof mount === 'string' ? document.getElementById(mount) : mount;
          this._options = options || {};
          this._videoId = options?.videoId || '';
          this._time = 0;
          this._duration = 120;
          this._rate = 1;
          this._vol = 100;
          this._muted = false;
          this._state = 5; // CUED
          this._destroyed = false;
          this.loadCalls = [];
          if (this._mount) {
            this._mount.setAttribute('data-yt-stub-video', this._videoId);
          }
          instances.push(this);
          setTimeout(() => {
            if (!this._destroyed && this._options.events?.onReady) {
              this._options.events.onReady({ target: this });
            }
          }, 20);
        }
        _guard() { if (this._destroyed) throw new TypeError('StubYTPlayer destroyed'); }
        playVideo() { this._guard(); this._state = 1; this._emitState(1); }
        pauseVideo() { this._guard(); this._state = 2; this._emitState(2); }
        seekTo(sec) { this._guard(); this._time = Number(sec) || 0; }
        loadVideoById(arg) {
          this._guard();
          const id = typeof arg === 'string' ? arg : arg.videoId;
          const start = typeof arg === 'string' ? 0 : (arg.startSeconds || 0);
          this._videoId = id;
          this._time = start;
          this.loadCalls.push({ id, start, mode: 'load' });
          if (this._mount) this._mount.setAttribute('data-yt-stub-video', id);
          this._state = 1;
          this._emitState(1);
        }
        cueVideoById(arg) {
          this._guard();
          const id = typeof arg === 'string' ? arg : arg.videoId;
          const start = typeof arg === 'string' ? 0 : (arg.startSeconds || 0);
          this._videoId = id;
          this._time = start;
          this.loadCalls.push({ id, start, mode: 'cue' });
          if (this._mount) this._mount.setAttribute('data-yt-stub-video', id);
          this._state = 5;
          this._emitState(5);
        }
        getCurrentTime() { this._guard(); return this._time; }
        getDuration() { this._guard(); return this._duration; }
        getPlayerState() { this._guard(); return this._state; }
        setPlaybackRate(r) { this._guard(); this._rate = r; }
        getPlaybackRate() { this._guard(); return this._rate; }
        setVolume(v) { this._guard(); this._vol = v; }
        getVolume() { this._guard(); return this._vol; }
        mute() { this._guard(); this._muted = true; }
        unMute() { this._guard(); this._muted = false; }
        isMuted() { this._guard(); return this._muted; }
        getVideoData() { this._guard(); return { video_id: this._videoId, title: 'Stub ' + this._videoId }; }
        destroy() { this._destroyed = true; }
        _emitState(st) {
          this._state = st;
          if (this._options.events?.onStateChange) {
            this._options.events.onStateChange({ target: this, data: st });
          }
        }
      }
      window.YT = {
        Player: StubYTPlayer,
        PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
      };
      if (typeof window.onYouTubeIframeAPIReady === 'function') {
        window.onYouTubeIframeAPIReady();
      }
    })();
  `;

  await page.route('https://www.youtube.com/iframe_api*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: stubJs,
    });
  });

  await page.route('https://i.ytimg.com/**', async (route) => {
    await route.fulfill({ status: 204, body: '' });
  });
}
