import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { getDb, getRawDb, closeDatabase } from './db/index.js';
import { checkFfmpeg } from './utils/thumbnail.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { spaceRoutes } from './routes/spaces.js';
import { channelRoutes } from './routes/channels.js';
import { messageRoutes } from './routes/messages.js';
import { uploadRoutes } from './routes/uploads.js';
import { spaceProfileRoutes } from './routes/spaceProfile.js';
import { filesRoutes } from './routes/files.js';
import { dmRoutes } from './routes/dm.js';
import { livekitRoutes } from './routes/livekit.js';
import { socialRoutes } from './routes/social.js';
import { settingsRoutes } from './routes/settings.js';
import { utilRoutes } from './routes/utils.js';
import { instanceRoutes } from './routes/instance.js';
import { invitesRoutes } from './routes/invites.js';
import { exploreRoutes } from './routes/explore.js';
import { directoryRoutes } from './routes/directory.js';
import { searchRoutes } from './routes/search.js';
import { spaceEventRoutes } from './routes/spaceEvents.js';
import { adminRoutes } from './routes/admin.js';
import { adminUpdateRoutes } from './routes/adminUpdates.js';
import { adminTelemetryRoutes } from './routes/adminTelemetry.js';
import { gifRoutes } from './routes/gif.js';
import { federationRoutes } from './routes/federation.js';
import { cspReportRoutes } from './routes/cspReport.js';
import { soundboardRoutes } from './routes/soundboard.js';
import { emojiRoutes } from './routes/emojis.js';
import { buildCspHeaderValue, CSP_REPORT_GROUP, CSP_REPORT_PATH } from './utils/csp.js';
import {
  buildTrustProxyOption,
  createLoggerConfig,
  registerEmptyBodyParser,
  registerGlobalErrorHandler,
  registerHttpsHardening,
} from './utils/serverHardening.js';
import { startFederationWorkers, stopFederationWorkers } from './utils/federationWorker.js';
import { startBackupWorker, stopBackupWorker } from './utils/backupWorker.js';
import { startTelemetryReporter, stopTelemetryReporter } from './telemetry/reporter.js';
import { startDirectoryPinger, stopDirectoryPinger } from './directory/pinger.js';
import { errorBody } from './utils/httpErrors.js';
import './utils/federationRollback.js'; // Side-effect: registers rollback callbacks for outbox terminal failures.
import { registerCallRelayHooks } from './ws/events.js';
import { registerWatchPartyHooks } from './ws/watchParty.js';
import { resetStalePresenceOnBoot } from './utils/presenceBoot.js';

import { registerWebSocket, connectionManager } from './ws/handler.js';
import { startSpaceEventReminders, stopSpaceEventReminders } from './utils/spaceEventReminders.js';
import path from 'path';
import fs from 'fs';

async function main(): Promise<void> {
  const app = Fastify({
    // A count of trusted hops, not `true`. `request.ip` is the address the
    // nearest proxy appended rather than the left-most thing in
    // `X-Forwarded-For`, so a client cannot pick the address its rate limits
    // are counted under. `TRUSTED_PROXY_HOPS` in config.ts carries what the
    // number means and when an operator changes it.
    trustProxy: buildTrustProxyOption(config.trustedProxyHops),
    logger: createLoggerConfig(),
  });

  // Accept strictly 0-byte bodies when Content-Type is omitted (cloudflared
  // HTTP/2 -> HTTP/1.1 forwards bodyless POSTs with Transfer-Encoding: chunked)
  // while rejecting non-empty/unregistered payloads with 415.
  registerEmptyBodyParser(app);

  // Global error handler: log full details server-side and keep 5xx payloads generic.
  registerGlobalErrorHandler(app);

  // The origin is deliberately reflected rather than restricted to a peer
  // allowlist. Client federation has a browser on one instance call
  // /api/instance/info, /api/auth/register and /api/auth/login directly against
  // another instance BEFORE any server-to-server peering exists, and peering can
  // legitimately be declined by an admin while that browser connection keeps
  // working (see instanceStore.connectToRemote and docs/systems/client-federation.md).
  // An allowlist would reject the whole onboarding flow.
  //
  // Reflecting is safe here only because there is no ambient credential to ride
  // on: this API has no cookies and no HTTP auth, and the bearer token is read
  // from localStorage and attached explicitly by our own client. A cross-origin
  // page cannot obtain it and the browser will not attach it. That premise is
  // enforced by test/cors-posture.test.ts. Access-Control-Allow-Credentials is
  // therefore NOT set: it grants nothing today and would make this reflection
  // genuinely unsafe the moment a cookie appeared.
  // See docs/systems/web-security.md.
  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
    // Tus-* and Upload-* headers are required for federated tus uploads
    // (cross-origin POST/HEAD/PATCH/DELETE on /api/files/*). Without them the
    // browser preflight blocks the request before it ever reaches the server.
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Tus-Resumable',
      'Upload-Length',
      'Upload-Offset',
      'Upload-Metadata',
      'Upload-Concat',
      'Upload-Checksum',
      'X-HTTP-Method-Override',
    ],
    // Expose tus response headers so tus-js-client can read them across origins
    // (Location is the per-upload URL returned on POST; the rest are standard
    // tus protocol headers).
    exposedHeaders: [
      'Location',
      'Tus-Resumable',
      'Tus-Version',
      'Tus-Extension',
      'Tus-Max-Size',
      'Tus-Checksum-Algorithm',
      'Upload-Offset',
      'Upload-Length',
      'Upload-Metadata',
      'Upload-Expires',
    ],
  });

  // helmet supplies the static security headers. It is explicitly NOT allowed to
  // manage the CSP: the policy depends on runtime config and has to defer to
  // routes that set their own, so it is applied by the onSend hook below and
  // lives in exactly one place.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    // Managed conditionally by registerHttpsHardening below so HSTS is emitted
    // only on actual HTTPS requests (never on plain-HTTP loopback/LAN).
    strictTransportSecurity: false,
    // Federation loads avatars and attachments across origins with plain <img>
    // and <video>. helmet's default of same-origin would block all of it.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    // Not enabled: it would require CORP headers on every third-party image an
    // embed pulls in, which is not something this app controls.
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xFrameOptions: { action: 'deny' },
  });

  // Edge HTTPS enforcement behind trusted proxies (Cloudflare Tunnel / reverse proxy):
  // 308 HTTP -> HTTPS redirect (ignoring direct loopback requests without forwarding
  // headers) + Strict-Transport-Security on HTTPS responses.
  registerHttpsHardening(app, {
    trustedProxyHops: config.trustedProxyHops,
    domain: config.domain,
  });

  // The policy is built once at boot because its only input is config, which
  // does not change while the process runs.
  const cspHeaderValue = buildCspHeaderValue({ livekitUrl: config.livekit.url });
  // Enforcing since 2026-09-03. It shipped report-only first and was flipped
  // only after the observation phase in docs/systems/web-security.md section 7
  // ran on two real deployments with a violation detector validated on each.
  // `Reporting-Endpoints` and the sink below stay: an enforcing policy still
  // reports, and those reports are now the only signal that this broke a flow
  // nobody exercised.
  const cspHeaderName = 'Content-Security-Policy';
  const reportingEndpoints = `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`;

  app.addHook('onSend', (request, reply, payload, done) => {
    // A route that has already set its own policy is asserting something
    // stricter about its own response than the app policy can. routes/uploads.ts
    // sandboxes served user files under `default-src 'none'`; overwriting that
    // with the app policy would widen it. The guard and the header below now
    // carry the same name, which is why this reads as a plain "first writer
    // wins" rather than as two competing headers.
    if (!reply.getHeader('Content-Security-Policy')) {
      reply.header(cspHeaderName, cspHeaderValue);
      reply.header('Reporting-Endpoints', reportingEndpoints);
    }
    if (request.url.split('?')[0] === '/api/instance/info' && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
    done(null, payload);
  });

  const STATIC_ASSET_RATE_LIMIT_BYPASS_RE =
    /^\/(?:(?:assets|fonts|icons|brand|mascot|sounds)\/|sw\.js$|sw-rollover\.js$|workbox-[\w.-]+\.js$|manifest\.webmanifest$|version\.json$)/;

  await app.register(rateLimit, {
    max: 200,
    timeWindow: '1 minute',
    // The budget is per client address, and only per address. The limiter runs
    // on `onRequest`, while `authenticate` is a route `preHandler`, so nothing
    // has put a user on the request yet when this key is taken: a key that
    // reached for `request.userId` would read undefined on every request and
    // fall back here anyway. Stated plainly instead, because the consequence is
    // an operator's to know: everyone behind one NAT, VPN exit or corporate
    // proxy shares one 200-per-minute budget. Which address that is comes from
    // `config.trustedProxyHops`, which is what keeps a client from choosing
    // its own. See docs/systems/api.md, "Rate limiting".
    keyGenerator: (request: FastifyRequest) => request.ip,
    // Test harnesses set DISABLE_RATE_LIMITS=1 to bypass per-IP exhaustion when
    // many tests share the loopback IP. Static public web/SW precache GETs are
    // also exempted so a single Workbox precache burst never starves API/auth
    // budgets or triggers HTTP 429 during SW "Update now" reloads.
    allowList: (request: FastifyRequest) => {
      if (process.env.DISABLE_RATE_LIMITS === '1' || process.env.DISABLE_RATE_LIMITS === 'true') {
        return true;
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        const pathname = request.url.split('?')[0] ?? '/';
        if (STATIC_ASSET_RATE_LIMIT_BYPASS_RE.test(pathname)) return true;
      }
      return false;
    },
    // The shared error shape (see localization.md) plus `retryAfter` in
    // seconds; the plugin sets the Retry-After header itself. One builder
    // covers every per-route override too, so a route that tightens its own
    // limit does not need to spell the body out again.
    errorResponseBuilder: (_request, context) => ({
      ...errorBody(429, 'rate_limited'),
      retryAfter: Math.ceil(context.ttl / 1000),
    }),
  });

  // Cap WS frames to 256 KiB (file uploads go over HTTP tus `/api/files`, not WS).
  await app.register(websocket, {
    options: {
      maxPayload: 256 * 1024,
    },
  });

  // Serve built frontend in production.
  const webDistPath = path.resolve(import.meta.dirname ?? '.', '../../web/dist');
  if (fs.existsSync(webDistPath)) {
    await app.register(fastifyStatic, {
      root: webDistPath,
      prefix: '/',
      wildcard: true,
      setHeaders: (res, pathName) => {
        // Never cache index.html, service workers, manifest, or version metadata:
        // they must always be fetched fresh so updates propagate promptly.
        const normalized = pathName.replace(/\\/g, '/');
        const file = path.basename(normalized);
        if (
          file === 'index.html' ||
          file === 'sw.js' ||
          file === 'sw-rollover.js' ||
          file === 'manifest.webmanifest' ||
          file === 'version.json' ||
          file.startsWith('workbox-')
        ) {
          res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.header('Pragma', 'no-cache');
          res.header('Expires', '0');
        } else if (normalized.includes('/assets/')) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
  }

  // Desktop update feed. Registered before the SPA fallback so a missing build
  // answers 404 instead of index.html, which electron-updater would try to
  // parse as latest.yml. The feed must never be cached on the way: a stale
  // latest.yml would point at an installer whose checksum no longer matches.
  // Created when absent, so builds copied in later are served without a restart;
  // a data volume that refuses the folder only loses the feed, never the boot.
  let desktopFeed = fs.existsSync(config.desktopReleaseDir);
  if (!desktopFeed) {
    try {
      fs.mkdirSync(config.desktopReleaseDir, { recursive: true });
      desktopFeed = true;
    } catch (err) {
      console.warn(`[Desktop] No update feed: cannot create ${config.desktopReleaseDir}:`, err);
    }
  }
  if (desktopFeed) {
    await app.register(fastifyStatic, {
      root: config.desktopReleaseDir,
      prefix: '/desktop/',
      decorateReply: false,
      index: false,
      list: false,
      setHeaders: (res, pathName) => {
        const lower = path.basename(pathName).toLowerCase();
        if (lower.endsWith('.yml') || lower.endsWith('.json') || lower.endsWith('.zip')) {
          res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.header('Pragma', 'no-cache');
          res.header('Expires', '0');
        }
      },
    });
  }

  // Initialize database
  getDb();

  // Reset orphaned `users.status` rows this instance owns (native and detached
  // accounts). The previous process's in-memory disconnect timers are gone, so
  // any non-offline owned row is stale by construction. Replicated rows are
  // skipped — their status is a projection of remote presence, not local WS
  // state. Must run
  // before WS auth is accepted so the first connection broadcasts the correct
  // online transition. See utils/presenceBoot.ts.
  resetStalePresenceOnBoot();

  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(spaceRoutes);
  await app.register(soundboardRoutes);
  await app.register(emojiRoutes);
  await app.register(spaceProfileRoutes);
  await app.register(channelRoutes);
  await app.register(messageRoutes);
  await app.register(uploadRoutes);
  await app.register(filesRoutes);
  await app.register(dmRoutes);
  await app.register(livekitRoutes);
  await app.register(socialRoutes);
  await app.register(settingsRoutes);
  await app.register(utilRoutes);
  await app.register(instanceRoutes);
  await app.register(invitesRoutes);
  await app.register(exploreRoutes);
  await app.register(directoryRoutes);
  await app.register(searchRoutes);
  await app.register(spaceEventRoutes);
  await app.register(adminRoutes);
  await app.register(adminUpdateRoutes);
  await app.register(adminTelemetryRoutes);
  await app.register(gifRoutes);
  await app.register(federationRoutes);
  // Registered here rather than beside the hook above so it sits behind the
  // rate limiter. The sink is unauthenticated by design and writes a log line
  // per report, and @fastify/rate-limit only covers routes registered after it.
  await app.register(cspReportRoutes);
  await app.register(registerWebSocket);

  app.get('/api/health', async () => {
    return { status: 'ok', timestamp: Date.now() };
  });

  // SPA fallback - serve index.html for non-API routes
  if (fs.existsSync(webDistPath)) {
    app.setNotFoundHandler((request, reply) => {
      const pathname = request.url.split('?')[0] ?? '/';
      if (
        pathname.startsWith('/api/') ||
        pathname.startsWith('/ws') ||
        pathname.startsWith('/desktop/')
      ) {
        return reply.code(404).send({ error: 'Not found', statusCode: 404 });
      }
      reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
      reply.header('Pragma', 'no-cache');
      reply.header('Expires', '0');
      return reply.sendFile('index.html');
    });
  }

  try {
    await app.listen({ port: config.port, host: config.host });
    console.log(`Axon server running at http://${config.host}:${config.port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }

  // Log ffmpeg availability at startup (so admins see the warning immediately)
  checkFfmpeg();

  // Register WS-layer call relay hooks (ring-timeout fan-out).
  registerCallRelayHooks();

  // Clear a voice channel's watch party when its room closes.
  registerWatchPartyHooks();

  // Start federation background workers (outbox delivery, file download, health check,
  // storage janitor, federated-call sentinel). Skip when DISABLE_FEDERATION_WORKERS is
  // set to '1' or 'true' (matches envBool semantics in config.ts; used by integration
  // tests to keep two-instance harnesses quiet).
  const disableWorkers = process.env.DISABLE_FEDERATION_WORKERS === '1'
    || process.env.DISABLE_FEDERATION_WORKERS === 'true';
  if (disableWorkers) {
    console.log('[startup] federation workers disabled via DISABLE_FEDERATION_WORKERS');
  } else {
    startFederationWorkers();
    // The opt-in usage reporter, behind the same guard as the federation
    // workers so an integration harness starts no background timers. It sends
    // nothing at all unless an admin has switched reporting on.
    startTelemetryReporter();
  }

  startBackupWorker();

  // Scheduled-session reminders. Not behind the workers guard: it talks to
  // this instance's own sockets only, and its state is in the database, so
  // the first sweep delivers what came due while the process was down.
  startSpaceEventReminders({
    now: () => Date.now(),
    send: (userId, event) => connectionManager.sendToUser(userId, event),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  // The space directory pinger stays outside the workers guard on purpose:
  // the two-instance harness disables the workers and still needs the pinger,
  // pointed at a local stub. It has its own guard, an empty DIRECTORY_ENDPOINT.
  startDirectoryPinger();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('Shutting down...');
    const forceExitTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out; forcing exit');
      try { closeDatabase(); } catch { /* ignore */ }
      process.exit(1);
    }, 8000);
    if (typeof forceExitTimer.unref === 'function') forceExitTimer.unref();

    stopFederationWorkers();
    stopTelemetryReporter();
    stopDirectoryPinger();
    stopBackupWorker();
    stopSpaceEventReminders();
    // Close active WebSockets before app.close() so open upgrades never hang shutdown
    // and prevent the SQLite WAL checkpoint from running.
    for (const [, sockets] of connectionManager.getAllConnections()) {
      for (const ws of sockets) {
        try { ws.close(1001, 'Server shutting down'); } catch { /* ignore */ }
      }
    }
    try {
      await app.close();
    } finally {
      closeDatabase(); // checkpoints WAL — leaves a complete on-disk file
    }
    process.exit(0);
  };

  process.on('unhandledRejection', (reason) => {
    app.log.error({ err: reason }, 'Unhandled promise rejection');
  });

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
