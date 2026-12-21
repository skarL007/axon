import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Converts a configured trusted proxy hop count into a Fastify 5 `trustProxy`
 * option. Fastify 5.12+ fails closed on bare numeric `trustProxy` values, so
 * positive hop counts are expressed as an explicit hop-bounded predicate and
 * zero returns `false`.
 */
export function buildTrustProxyOption(
  hops: number,
): false | ((address: string, hop: number) => boolean) {
  if (!Number.isInteger(hops) || hops <= 0) return false;
  return (_address: string, hop: number) => hop < hops;
}

/**
 * Scrub query parameters that carry short-lived access tickets (e.g. `?token=...`)
 * so they never appear in request logs.
 */
export function scrubSensitiveQuery(url: string | undefined): string | undefined {
  if (!url) return url;
  if (!/[?&](?:token|ticket)=/i.test(url)) return url;
  return url.replace(/([?&](?:token|ticket)=)[^&#]*/gi, '$1[REDACTED]');
}

/**
 * Pino logger options with strict redaction of auth headers, secrets, passwords,
 * tokens, and query-string tickets.
 */
export function createLoggerConfig() {
  return {
    level: 'info' as const,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-federation-signature"]',
        'req.headers["x-federation-token"]',
        '*.password',
        '*.currentPassword',
        '*.newPassword',
        '*.passwordHash',
        '*.token',
        '*.secret',
        '*.jwtSecret',
        '*.apiSecret',
      ],
      censor: '[REDACTED]',
    },
    serializers: {
      req(request: FastifyRequest) {
        return {
          method: request.method,
          url: scrubSensitiveQuery(request.url),
          hostname: request.hostname,
          remoteAddress: request.ip,
          remotePort: request.socket?.remotePort,
        };
      },
    },
  };
}

/**
 * Accept strictly 0-byte bodies when `Content-Type` is omitted (e.g. bodyless
 * `POST` requests forwarded with `Transfer-Encoding: chunked` by HTTP/2-to-HTTP/1.1
 * proxies such as cloudflared), and preserve Fastify 4 compatibility for bodyless
 * `DELETE` requests carrying `Content-Type: application/json`, while preserving
 * Fastify's 415 response for any non-empty payload lacking a `Content-Type` or any
 * unregistered `Content-Type` and 400 for empty `POST`/`PUT`/`PATCH` JSON bodies.
 */
export function registerEmptyBodyParser(app: FastifyInstance): void {
  const defaultJsonParser = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (request.method === 'DELETE' && body.length === 0) {
      done(null, undefined);
      return;
    }
    defaultJsonParser(request, body as string, done);
  });

  const create415 = (mediaType: string): Error & { statusCode: number; code: string } => {
    const err = new Error(`Unsupported Media Type: ${mediaType}`) as Error & {
      statusCode: number;
      code: string;
    };
    err.statusCode = 415;
    err.code = 'FST_ERR_CTP_INVALID_MEDIA_TYPE';
    return err;
  };

  app.addContentTypeParser('*', (request, payload, done) => {
    const rawCt = request.headers['content-type'];
    if (rawCt !== undefined && rawCt.trim() !== '') {
      done(create415(rawCt));
      return;
    }

    // Fast-fail before reading any bytes when Content-Length declares a non-empty payload.
    const rawContentLength = request.headers['content-length'];
    const contentLength = Array.isArray(rawContentLength) ? rawContentLength[0] : rawContentLength;
    if (contentLength !== undefined && contentLength.trim() !== '' && contentLength.trim() !== '0') {
      payload.pause();
      done(create415('undefined'));
      return;
    }

    let settled = false;
    const cleanup = () => {
      payload.removeListener('data', onData);
      payload.removeListener('end', onEnd);
      payload.removeListener('error', onError);
      payload.removeListener('close', onClose);
    };
    const finish = (err: Error | null, body?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      done(err, body);
    };

    const onData = (chunk: Buffer | string) => {
      if (chunk.length > 0) {
        // Immediately pause and reject on the first non-empty chunk rather than
        // draining an unbounded/slowloris body to EOF.
        payload.pause();
        finish(create415('undefined'));
      }
    };
    const onEnd = () => {
      finish(null, undefined);
    };
    const onError = (err: Error) => {
      finish(err);
    };
    const onClose = () => {
      cleanup();
    };

    payload.on('data', onData);
    payload.on('end', onEnd);
    payload.on('error', onError);
    payload.on('close', onClose);
  });
}

/**
 * Global Fastify error handler: logs full error details server-side and hides
 * internal error messages/stack traces from 5xx responses while preserving
 * structured 4xx responses (validation, rate-limit, 415, 413, etc.).
 */
export function registerGlobalErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, request, reply) => {
    const rawStatus = typeof err.statusCode === 'number' ? err.statusCode : 500;
    const statusCode = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;

    if (statusCode >= 500) {
      request.log.error({ err }, 'Unhandled server error');
      return reply.code(500).send({
        error: 'Internal server error',
        code: 'internal_error',
        statusCode: 500,
      });
    }

    // Preserve structured error payloads (e.g. @fastify/rate-limit errorResponseBuilder)
    const errRecord = err as unknown as Record<string, unknown>;
    if (typeof errRecord.error === 'string' && typeof errRecord.code === 'string' && typeof errRecord.statusCode === 'number') {
      return reply.code(statusCode).send(errRecord);
    }

    return reply.code(statusCode).send({
      error: err.message || 'Request failed',
      code: typeof err.code === 'string' ? err.code : 'request_error',
      statusCode,
    });
  });
}

export const HSTS_HEADER_VALUE = 'max-age=31536000';

/**
 * Reads the effective client-facing scheme forwarded by the nearest trusted
 * reverse proxy or Cloudflare Tunnel (right-most entry of `X-Forwarded-Proto`,
 * falling back to `CF-Visitor` JSON `{"scheme":"http"|"https"}`). Reading the
 * right-most entry prevents clients from bypassing HTTPS redirect by prepending
 * a spoofed `X-Forwarded-Proto: https` value. Returns `null` when no recognized
 * forwarding header is present (e.g. direct loopback healthchecks).
 */
export function extractForwardedProto(request: Pick<FastifyRequest, 'headers'>): 'http' | 'https' | null {
  const rawProto = request.headers['x-forwarded-proto'];
  const headerVal = Array.isArray(rawProto) ? rawProto[rawProto.length - 1] : rawProto;
  if (typeof headerVal === 'string' && headerVal.trim() !== '') {
    const parts = headerVal.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
    const scheme = parts[parts.length - 1];
    if (scheme === 'http' || scheme === 'https') return scheme;
  }

  const rawCfVisitor = request.headers['cf-visitor'];
  const cfHeader = Array.isArray(rawCfVisitor) ? rawCfVisitor[cfHeaderIndex(rawCfVisitor)] : rawCfVisitor;
  if (typeof cfHeader === 'string' && cfHeader.length > 0 && cfHeader.length <= 256) {
    try {
      const parsed = JSON.parse(cfHeader) as { scheme?: unknown };
      if (parsed && typeof parsed.scheme === 'string') {
        const scheme = parsed.scheme.trim().toLowerCase();
        if (scheme === 'http' || scheme === 'https') return scheme;
      }
    } catch {
      // Ignore malformed CF-Visitor header
    }
  }

  return null;
}

function cfHeaderIndex(arr: string[]): number {
  return Math.max(0, arr.length - 1);
}

/**
 * Returns a normalized public domain suitable for HTTPS redirect targets, or
 * `null` when unset or pointing to loopback/localhost.
 */
export function normalizePublicDomain(domain: string | undefined): string | null {
  if (!domain) return null;
  const cleaned = domain
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  if (!cleaned || /[\s\r\n@\\]/.test(cleaned)) return null;
  const hostOnly = cleaned.replace(/:\d+$/, '').toLowerCase();
  if (
    !hostOnly ||
    hostOnly === 'localhost' ||
    hostOnly === '127.0.0.1' ||
    hostOnly === '::1' ||
    hostOnly === '[::1]' ||
    hostOnly.endsWith('.localhost')
  ) {
    return null;
  }
  return cleaned;
}

/**
 * Guarantees a redirect path always starts with a single `/` and never `//` or
 * `/\`, preventing protocol-relative open redirects and CRLF header injection.
 */
export function sanitizeRedirectPath(rawUrl: string): string {
  const noCtl = (rawUrl || '/').replace(/[\r\n]/g, '');
  const qIdx = noCtl.indexOf('?');
  const pathPart = qIdx === -1 ? noCtl : noCtl.slice(0, qIdx);
  const queryPart = qIdx === -1 ? '' : noCtl.slice(qIdx);
  const safePath = '/' + pathPart.replace(/^[\\/]+/, '');
  return safePath + queryPart;
}

export interface HttpsHardeningOptions {
  trustedProxyHops: number;
  domain: string | undefined;
}

/**
 * Enforces edge HTTPS transport guarantees directly at the application layer
 * when running behind a trusted reverse proxy / Cloudflare Tunnel:
 * 1. Redirects forwarded plain-HTTP requests (`X-Forwarded-Proto: http` or
 *    `CF-Visitor: {"scheme":"http"}`) with `308 Permanent Redirect` to
 *    `https://<domain><safePath>` without breaking direct loopback requests
 *    (e.g. Docker healthchecks without forwarding headers).
 * 2. Attaches `Strict-Transport-Security: max-age=31536000` on HTTPS responses
 *    (never on plain-HTTP loopback or LAN deployments).
 */
export function registerHttpsHardening(
  app: FastifyInstance,
  options: HttpsHardeningOptions,
): void {
  const { trustedProxyHops } = options;
  const redirectDomain = trustedProxyHops > 0 ? normalizePublicDomain(options.domain) : null;

  if (redirectDomain) {
    app.addHook('onRequest', (request, reply, done) => {
      if (extractForwardedProto(request) === 'http') {
        const safePath = sanitizeRedirectPath(request.url);
        reply
          .code(308)
          .header('Location', `https://${redirectDomain}${safePath}`)
          .header('Cache-Control', 'no-store')
          .send();
        return;
      }
      done();
    });
  }

  app.addHook('onSend', (request, reply, payload, done) => {
    const isHttps =
      request.protocol === 'https' ||
      (trustedProxyHops > 0 && extractForwardedProto(request) === 'https');
    if (isHttps && !reply.getHeader('Strict-Transport-Security')) {
      reply.header('Strict-Transport-Security', HSTS_HEADER_VALUE);
    }
    done(null, payload);
  });
}
