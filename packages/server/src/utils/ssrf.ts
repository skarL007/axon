import dns from 'dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { classifyAddress } from './ipClass.js';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

const ORIGINAL_FETCH = globalThis.fetch;

/**
 * True when globalThis.fetch is the real runtime fetch (not stubbed/mocked by tests).
 */
export function isNativeFetchActive(): boolean {
  return (
    typeof globalThis.fetch === 'function' &&
    globalThis.fetch === ORIGINAL_FETCH &&
    !('mock' in globalThis.fetch)
  );
}

/**
 * True for any address that is not safely routable on the public internet.
 *
 * Kept as a named export with its original signature: four modules import it
 * and `spaceInviteSnapshot.test.ts` mocks it by name. The classification moved
 * to ipClass.ts; this is the adapter.
 */
export function isPrivateIp(ip: string): boolean {
  return classifyAddress(ip) !== 'public';
}

/**
 * Resolve all DNS records for `url`, validate that EVERY record is publicly
 * routable, and return the first validated IP address so the caller can pin the
 * TCP connection to that exact IP (eliminating DNS-rebinding TOCTOU).
 */
export async function resolveAndValidateExternalUrl(url: string): Promise<ResolvedAddress> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid URL');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Invalid URL scheme');
  }

  // URL.hostname keeps the square brackets around an IPv6 literal, and
  // dns.lookup('[::1]') fails ENOTFOUND. That produced the right refusal for
  // the wrong reason and made every legitimate IPv6 literal unreachable.
  // Strip them and let the classifier decide.
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

  // Resolve ALL records (IPv4 + IPv6) so a dual-stack hostname that returns
  // a public A record alongside a private/loopback AAAA record cannot bypass
  // the check when the HTTP client prefers the second record.
  let resolved: ResolvedAddress[];
  try {
    const raw = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    const entries = (Array.isArray(raw) ? raw : [raw]) as Array<{ address?: string; family?: number } | null | undefined>;
    resolved = entries
      .filter((entry): entry is { address: string; family?: number } => typeof entry?.address === 'string' && entry.address.length > 0)
      .map((entry) => ({
        address: entry.address,
        family: (entry.family === 6 || entry.address.includes(':') ? 6 : 4) as 4 | 6,
      }));
  } catch {
    throw new Error('DNS lookup failed');
  }

  if (resolved.length === 0) {
    throw new Error('DNS lookup failed');
  }

  for (const entry of resolved) {
    if (isPrivateIp(entry.address)) {
      throw new Error('Private IP not allowed');
    }
  }

  return resolved[0]!;
}

/**
 * Validate that a URL is safe for outbound fetch (not private/internal).
 * Throws on invalid scheme, DNS failure, or private IP resolution.
 */
export async function validateExternalUrl(url: string): Promise<void> {
  await resolveAndValidateExternalUrl(url);
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

async function serializeRequestBody(body: RequestInit['body']): Promise<Buffer | null> {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf-8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf-8');
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (body instanceof ReadableStream) {
    const chunks: Buffer[] = [];
    const reader = body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  return Buffer.from(String(body), 'utf-8');
}

/**
 * Execute an HTTP/HTTPS request pinned to a pre-validated IP address.
 *
 * Uses a custom `lookup` callback on `node:http` / `node:https` so the TCP
 * socket connects directly to `pinned.address` without performing a second DNS
 * lookup (closing DNS-rebinding TOCTOU), while preserving the original `Host`
 * header and TLS SNI `servername` for virtual hosting and certificate validation.
 * Redirects are never followed automatically (mirrors `redirect: 'manual'`).
 */
export async function pinnedHttpFetch(
  url: string,
  init: RequestInit,
  pinned: ResolvedAddress,
): Promise<Response> {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const bareHostname = parsed.hostname.replace(/^\[|\]$/g, '');
  const method = (init.method ?? 'GET').toUpperCase();

  const reqHeaders = new Headers(init.headers);
  if (!reqHeaders.has('host')) {
    reqHeaders.set('host', parsed.host);
  }
  if (!reqHeaders.has('accept-encoding')) {
    reqHeaders.set('accept-encoding', 'gzip, deflate, br');
  }

  const bodyBuf = await serializeRequestBody(init.body);
  if (bodyBuf && !reqHeaders.has('content-length')) {
    reqHeaders.set('content-length', String(bodyBuf.byteLength));
  }

  const headerRecord: Record<string, string> = {};
  reqHeaders.forEach((value, key) => {
    headerRecord[key] = value;
  });

  const pinnedLookup = (
    _hostname: string,
    options: dns.LookupOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
    callback?: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
  ): void => {
    if (typeof options === 'function') {
      options(null, pinned.address, pinned.family);
      return;
    }
    if (callback) {
      if (options && (options as dns.LookupAllOptions).all) {
        callback(null, [{ address: pinned.address, family: pinned.family }]);
      } else {
        callback(null, pinned.address, pinned.family);
      }
    }
  };

  return new Promise<Response>((resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }

    const requestOptions: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname: bareHostname,
      port: parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers: headerRecord,
      lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps && !net.isIP(bareHostname) ? { servername: bareHostname } : {}),
    };

    const transport = isHttps ? https : http;
    let activeRes: http.IncomingMessage | null = null;
    let activeStream: Readable | null = null;

    const req = transport.request(requestOptions, (res) => {
      activeRes = res;
      const status = res.statusCode ?? 500;
      const statusText = res.statusMessage ?? '';
      const responseHeaders = new Headers();
      for (const [key, val] of Object.entries(res.headers)) {
        if (val === undefined) continue;
        if (Array.isArray(val)) {
          for (const v of val) responseHeaders.append(key, v);
        } else {
          responseHeaders.set(key, val);
        }
      }

      if (NULL_BODY_STATUSES.has(status) || method === 'HEAD') {
        cleanupAbort();
        res.on('error', () => { /* ignore reset on drained null-body response */ });
        res.resume();
        resolve(new Response(null, { status, statusText, headers: responseHeaders }));
        return;
      }

      let stream: Readable = res;
      const encoding = (responseHeaders.get('content-encoding') ?? '').toLowerCase().trim();
      if (encoding === 'gzip' || encoding === 'x-gzip') {
        stream = res.pipe(zlib.createGunzip());
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
      } else if (encoding === 'deflate') {
        stream = res.pipe(zlib.createInflate());
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
      } else if (encoding === 'br') {
        stream = res.pipe(zlib.createBrotliDecompress());
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
      }

      activeStream = stream;

      // Forward upstream response socket errors into the decompressor stream so
      // a mid-body TCP reset on gzip/deflate/br never throws an unhandled 'error'
      // on `res`, and tear down `res` when the downstream stream closes early.
      if (stream !== res) {
        res.on('error', (err) => {
          if (!stream.destroyed) stream.destroy(err);
        });
        stream.on('close', () => {
          if (!res.destroyed) res.destroy();
        });
      }

      // Keep AbortSignal listener active through body reading (tarpit defense);
      // detach once the response stream finishes, closes, or errors.
      stream.once('end', cleanupAbort);
      stream.once('close', cleanupAbort);
      stream.once('error', cleanupAbort);

      const webStream = Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0];
      resolve(new Response(webStream, { status, statusText, headers: responseHeaders }));
    });

    const onAbort = () => {
      const rawReason = signal?.reason;
      const err = rawReason instanceof Error
        ? rawReason
        : new DOMException(rawReason !== undefined ? String(rawReason) : 'The operation was aborted.', 'AbortError');
      if (activeStream && !activeStream.destroyed) {
        activeStream.destroy(err);
      }
      if (activeRes && !activeRes.destroyed) {
        activeRes.destroy(err);
      }
      if (!req.destroyed) {
        req.destroy(err);
      }
    };
    const cleanupAbort = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      cleanupAbort();
      reject(err);
    });

    if (bodyBuf) {
      req.end(bodyBuf);
    } else {
      req.end();
    }
  });
}

const MAX_REDIRECTS = 5;

const SENSITIVE_REDIRECT_HEADERS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-federation-signature',
  'x-federation-timestamp',
  'x-federation-nonce',
  'x-federation-origin',
  'x-federation-token',
] as const;

function stripSensitiveHeaders(headers: RequestInit['headers']): Headers | undefined {
  if (!headers) return undefined;
  const sanitized = new Headers(headers);
  for (const name of SENSITIVE_REDIRECT_HEADERS) {
    sanitized.delete(name);
  }
  return sanitized;
}

/**
 * SSRF-safe fetch with DNS-rebinding IP pinning.
 *
 * Resolves DNS once per hop, validates EVERY returned IP is public, and pins
 * the TCP connection to the validated IP (preserving Host and TLS SNI) so a
 * hostile DNS server cannot rebind between validation and connect.
 * Re-validates and re-pins every redirect hop (up to MAX_REDIRECTS) and strips
 * sensitive auth/federation headers across cross-origin redirects.
 */
export async function safeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  let currentUrl = url;
  let currentInit: RequestInit = init;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const pinned = await resolveAndValidateExternalUrl(currentUrl);
    const response = isNativeFetchActive()
      ? await pinnedHttpFetch(currentUrl, { ...currentInit, redirect: 'manual' }, pinned)
      : await fetch(currentUrl, { ...currentInit, redirect: 'manual' });

    if (response.status >= 300 && response.status < 400) {
      if (currentInit.redirect === 'error') {
        throw new Error(`Redirects are not allowed (HTTP ${response.status})`);
      }
      const location = response.headers.get('location');
      if (!location) return response; // 3xx without a target — hand back as-is
      // Resolve relative redirects against the current URL, then loop to re-validate.
      const prevOrigin = new URL(currentUrl).origin;
      const nextParsed = new URL(location, currentUrl);
      if (nextParsed.origin !== prevOrigin && currentInit.headers) {
        currentInit = {
          ...currentInit,
          headers: stripSensitiveHeaders(currentInit.headers),
        };
      }
      currentUrl = nextParsed.toString();
      continue;
    }

    return response;
  }
  throw new Error('Too many redirects');
}
