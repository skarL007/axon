import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import http from 'node:http';
import {
  buildTrustProxyOption,
  scrubSensitiveQuery,
  createLoggerConfig,
  registerEmptyBodyParser,
  registerGlobalErrorHandler,
  registerHttpsHardening,
  sanitizeRedirectPath,
} from './serverHardening.js';
import { authenticate } from './auth.js';

describe('serverHardening — [S-C3] empty-body POST parser', () => {
  it('accepts chunked empty-body POST without Content-Type while still rejecting non-empty/unknown Content-Type with 415', async () => {
    const app = Fastify({ logger: false });
    registerEmptyBodyParser(app);
    registerGlobalErrorHandler(app);

    app.post('/api/empty-action', async (request) => ({ ok: true, hasBody: request.body !== undefined }));
    app.post('/api/json-action', async (request) => ({ ok: true, body: request.body }));
    app.delete('/api/empty-delete', async (request) => ({ ok: true, hasBody: request.body !== undefined }));

    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    const parsedUrl = new URL(addr);

    try {
      // 1. Real HTTP/1.1 Transfer-Encoding: chunked POST with 0-byte body and NO Content-Type
      const chunkedEmpty = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({
          hostname: parsedUrl.hostname,
          port: parsedUrl.port,
          path: '/api/empty-action',
          method: 'POST',
          headers: { 'Transfer-Encoding': 'chunked' },
        }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end();
      });
      expect(chunkedEmpty.status).toBe(200);
      expect(JSON.parse(chunkedEmpty.body)).toEqual({ ok: true, hasBody: false });

      // 2. Inject empty POST without Content-Type
      const injectEmpty = await app.inject({ method: 'POST', url: '/api/empty-action' });
      expect(injectEmpty.statusCode).toBe(200);

      // 3. Non-empty POST without Content-Type must be rejected with 415
      const nonEmptyNoCt = await new Promise<{ status: number }>((resolve, reject) => {
        const req = http.request({
          hostname: parsedUrl.hostname,
          port: parsedUrl.port,
          path: '/api/empty-action',
          method: 'POST',
          headers: { 'Content-Length': '5' },
        }, (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
        });
        req.on('error', reject);
        req.end('hello');
      });
      expect(nonEmptyNoCt.status).toBe(415);

      // 4. Unknown Content-Type must still be rejected with 415
      const badCt = await app.inject({
        method: 'POST',
        url: '/api/empty-action',
        headers: { 'content-type': 'application/xml' },
        payload: '<a/>',
      });
      expect(badCt.statusCode).toBe(415);

      // 5. Normal application/json continues to parse normally
      const jsonOk = await app.inject({
        method: 'POST',
        url: '/api/json-action',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ hello: 'world' }),
      });
      expect(jsonOk.statusCode).toBe(200);
      expect(jsonOk.json()).toEqual({ ok: true, body: { hello: 'world' } });

      // 6. Bodyless DELETE with Content-Type: application/json is accepted (Fastify 4 parity),
      // while empty POST with Content-Type: application/json still fails with 400.
      const emptyDelete = await app.inject({
        method: 'DELETE',
        url: '/api/empty-delete',
        headers: { 'content-type': 'application/json' },
      });
      expect(emptyDelete.statusCode).toBe(200);
      expect(emptyDelete.json()).toEqual({ ok: true, hasBody: false });

      const emptyJsonPost = await app.inject({
        method: 'POST',
        url: '/api/json-action',
        headers: { 'content-type': 'application/json' },
      });
      expect(emptyJsonPost.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe('serverHardening — [S-A4] log scrubbing & global error handler', () => {
  it('scrubSensitiveQuery redacts ?token= and &token= query parameters', () => {
    expect(scrubSensitiveQuery('/api/media/clip.mp4?token=abc.def.123')).toBe('/api/media/clip.mp4?token=[REDACTED]');
    expect(scrubSensitiveQuery('/api/media/a.mp4?foo=1&TOKEN=secretValue&bar=2')).toBe('/api/media/a.mp4?foo=1&TOKEN=[REDACTED]&bar=2');
    expect(scrubSensitiveQuery('/api/health?check=1')).toBe('/api/health?check=1');
    expect(scrubSensitiveQuery(undefined)).toBeUndefined();
  });

  it('createLoggerConfig defines Pino redaction for auth/secret paths and scrubs req.url', () => {
    const loggerCfg = createLoggerConfig();
    expect(loggerCfg.redact.censor).toBe('[REDACTED]');
    expect(loggerCfg.redact.paths).toContain('req.headers.authorization');
    expect(loggerCfg.redact.paths).toContain('req.headers.cookie');
    expect(loggerCfg.redact.paths).toContain('*.password');
    expect(loggerCfg.redact.paths).toContain('*.token');
    expect(loggerCfg.redact.paths).toContain('*.secret');

    const serialized = loggerCfg.serializers.req({
      method: 'GET',
      url: '/api/media/clip.mp4?token=supersecret',
      hostname: 'axon.example',
      ip: '1.2.3.4',
      headers: { authorization: 'Bearer xyz' },
    } as never);
    expect(serialized.url).toBe('/api/media/clip.mp4?token=[REDACTED]');
  });

  it('global error handler masks 5xx internals while preserving structured 4xx errors', async () => {
    const app = Fastify({ logger: false });
    registerGlobalErrorHandler(app);

    app.get('/api/boom', async () => {
      throw new Error('SQLITE_CANTOPEN: /app/data/backspace.db sensitive path');
    });

    app.get('/api/client-err', async () => {
      const err = Object.assign(new Error('Too many requests'), { statusCode: 429, code: 'rate_limited' });
      throw err;
    });

    try {
      const boomRes = await app.inject({ method: 'GET', url: '/api/boom' });
      expect(boomRes.statusCode).toBe(500);
      expect(boomRes.json()).toEqual({
        error: 'Internal server error',
        code: 'internal_error',
        statusCode: 500,
      });
      expect(boomRes.body).not.toContain('SQLITE_CANTOPEN');
      expect(boomRes.body).not.toContain('/app/data');

      const clientRes = await app.inject({ method: 'GET', url: '/api/client-err' });
      expect(clientRes.statusCode).toBe(429);
      expect(clientRes.json()).toMatchObject({
        error: 'Too many requests',
        code: 'rate_limited',
        statusCode: 429,
      });
    } finally {
      await app.close();
    }
  });
});

describe('serverHardening — HTTPS redirect (308) & HSTS behind trusted proxy', () => {
  it('redirects x-forwarded-proto: http and cf-visitor http with 308 and blocks open redirects', async () => {
    const app = Fastify({ logger: false, trustProxy: buildTrustProxyOption(1) });
    registerHttpsHardening(app, { trustedProxyHops: 1, domain: 'chat.axon.example' });
    app.get('/api/health', async () => ({ status: 'ok' }));
    app.get('/*', async () => ({ ok: true }));

    try {
      // 1. x-forwarded-proto: http -> 308 to https://<domain>/api/health?a=1
      const httpRes = await app.inject({
        method: 'GET',
        url: '/api/health?a=1',
        headers: { 'x-forwarded-proto': 'http' },
      });
      expect(httpRes.statusCode).toBe(308);
      expect(httpRes.headers['location']).toBe('https://chat.axon.example/api/health?a=1');
      expect(httpRes.headers['strict-transport-security']).toBeUndefined();

      // 2. CF-Visitor {"scheme":"http"} without x-forwarded-proto -> 308
      const cfHttpRes = await app.inject({
        method: 'GET',
        url: '/download',
        headers: { 'cf-visitor': '{"scheme":"http"}' },
      });
      expect(cfHttpRes.statusCode).toBe(308);
      expect(cfHttpRes.headers['location']).toBe('https://chat.axon.example/download');

      // 3. Protocol-relative //evil.com is normalized to /evil.com (no open redirect)
      const openRedirRes = await app.inject({
        method: 'GET',
        url: '//evil.com/phish?x=1',
        headers: { 'x-forwarded-proto': 'http' },
      });
      expect(openRedirRes.statusCode).toBe(308);
      expect(openRedirRes.headers['location']).toBe('https://chat.axon.example/evil.com/phish?x=1');
      expect(sanitizeRedirectPath('///evil.com')).toBe('/evil.com');
      expect(sanitizeRedirectPath('/\\evil.com/a')).toBe('/evil.com/a');

      // 4a. Right-most X-Forwarded-Proto is https (even if client prepended http) -> 200 + HSTS
      const httpsRes = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-proto': 'http, https' },
      });
      expect(httpsRes.statusCode).toBe(200);
      expect(httpsRes.headers['strict-transport-security']).toBe('max-age=31536000');

      // 4b. Client spoofing leading https over plain http (proxy appends ", http") -> 308 redirect
      const spoofedHttpsPrefixRes = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-proto': 'https, http' },
      });
      expect(spoofedHttpsPrefixRes.statusCode).toBe(308);
      expect(spoofedHttpsPrefixRes.headers['location']).toBe('https://chat.axon.example/api/health');
      expect(spoofedHttpsPrefixRes.headers['strict-transport-security']).toBeUndefined();

      // 5. Loopback request without x-forwarded-proto -> 200 without redirect and without HSTS
      const loopbackRes = await app.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(loopbackRes.statusCode).toBe(200);
      expect(loopbackRes.headers['location']).toBeUndefined();
      expect(loopbackRes.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('does not redirect or honor spoofed x-forwarded-proto when trustedProxyHops is 0 or domain is localhost', async () => {
    const appNoProxy = Fastify({ logger: false, trustProxy: false });
    registerHttpsHardening(appNoProxy, { trustedProxyHops: 0, domain: 'chat.axon.example' });
    appNoProxy.get('/api/health', async () => ({ status: 'ok' }));

    const appLocalDomain = Fastify({ logger: false, trustProxy: buildTrustProxyOption(1) });
    registerHttpsHardening(appLocalDomain, { trustedProxyHops: 1, domain: 'localhost' });
    appLocalDomain.get('/api/health', async () => ({ status: 'ok' }));

    try {
      const spoofHttp = await appNoProxy.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-proto': 'http' },
      });
      expect(spoofHttp.statusCode).toBe(200);

      const spoofHttps = await appNoProxy.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(spoofHttps.statusCode).toBe(200);
      expect(spoofHttps.headers['strict-transport-security']).toBeUndefined();

      const localRes = await appLocalDomain.inject({
        method: 'GET',
        url: '/api/health',
        headers: { 'x-forwarded-proto': 'http' },
      });
      expect(localRes.statusCode).toBe(200);
    } finally {
      await appNoProxy.close();
      await appLocalDomain.close();
    }
  });

  it('never runs route handlers after authenticate 401 when registerHttpsHardening and additional onSend hooks are active', async () => {
    const app = Fastify({ logger: false, trustProxy: buildTrustProxyOption(1) });
    registerEmptyBodyParser(app);
    registerGlobalErrorHandler(app);
    registerHttpsHardening(app, { trustedProxyHops: 1, domain: 'chat.axon.example' });
    // Mirror index.ts having a second onSend hook (CSP/Cache-Control) AND even an
    // async onSend hook to prove authenticate's `return reply` prevents Fastify 4
    // from ever continuing into route handlers after an early 401.
    app.addHook('onSend', async (_req, _reply, payload) => payload);

    let spacesHandlerCalls = 0;
    let ticketHandlerCalls = 0;
    let livekitHandlerCalls = 0;

    app.get('/api/spaces', { preHandler: authenticate }, async (_req, reply) => {
      spacesHandlerCalls++;
      return reply.code(200).send({ spaces: [] });
    });

    app.post('/api/media/ticket', { preHandler: [authenticate] }, async (_req, reply) => {
      ticketHandlerCalls++;
      return reply.code(403).send({ error: 'Forbidden' });
    });

    app.post('/api/livekit/token', { preHandler: authenticate }, async (req, reply) => {
      livekitHandlerCalls++;
      const { channelId } = (req.body ?? {}) as { channelId?: string };
      return reply.code(200).send({ channelId });
    });

    try {
      const spacesRes = await app.inject({
        method: 'GET',
        url: '/api/spaces',
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(spacesRes.statusCode).toBe(401);
      expect(spacesRes.json()).toMatchObject({ code: 'unauthorized', statusCode: 401 });
      expect(spacesRes.headers['strict-transport-security']).toBe('max-age=31536000');

      const ticketRes = await app.inject({
        method: 'POST',
        url: '/api/media/ticket',
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(ticketRes.statusCode).toBe(401);
      expect(ticketRes.json()).toMatchObject({ code: 'unauthorized', statusCode: 401 });
      expect(ticketRes.headers['strict-transport-security']).toBe('max-age=31536000');

      const livekitRes = await app.inject({
        method: 'POST',
        url: '/api/livekit/token',
        headers: { 'x-forwarded-proto': 'https', 'content-type': 'application/json' },
        payload: JSON.stringify({ channelId: 'ch-1' }),
      });
      expect(livekitRes.statusCode).toBe(401);
      expect(livekitRes.json()).toMatchObject({ code: 'unauthorized', statusCode: 401 });

      expect(spacesHandlerCalls).toBe(0);
      expect(ticketHandlerCalls).toBe(0);
      expect(livekitHandlerCalls).toBe(0);
    } finally {
      await app.close();
    }
  });
});
