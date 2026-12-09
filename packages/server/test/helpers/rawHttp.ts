import http from 'node:http';

export interface RawHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  bodyBuffer: Buffer;
  body: string;
}

/**
 * Low-level HTTP/1.1 client over a real TCP socket.
 *
 * Unlike `fetch()` or `app.inject()`, this lets tests send literal
 * `Transfer-Encoding: chunked` requests with NO `Content-Type` header and an
 * empty body — faithfully reproducing how `cloudflared` (HTTP/2 -> HTTP/1.1)
 * forwards bodyless `POST` requests to Fastify 4.
 */
export function rawHttpRequest(
  origin: string,
  reqPath: string,
  opts: {
    method: string;
    headers?: http.OutgoingHttpHeaders;
    body?: Buffer | string | null;
    timeoutMs?: number;
  },
): Promise<RawHttpResponse> {
  const u = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: u.hostname,
        port: Number(u.port || 80),
        method: opts.method,
        path: reqPath,
        headers: opts.headers,
        timeout: opts.timeoutMs ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            bodyBuffer: buf,
            body: buf.toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`rawHttpRequest timed out on ${opts.method} ${reqPath}`)));
    req.on('error', reject);
    if (opts.body !== undefined && opts.body !== null) {
      req.write(opts.body);
    }
    req.end();
  });
}

/**
 * Send a bodyless `POST` with `Transfer-Encoding: chunked` and NO `Content-Type`
 * header (simulating Cloudflare HTTP/2 proxy behavior).
 */
export function rawChunkedBodylessPost(
  origin: string,
  reqPath: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<RawHttpResponse> {
  return rawHttpRequest(origin, reqPath, {
    method: 'POST',
    headers: {
      'transfer-encoding': 'chunked',
      ...headers,
    },
  });
}

/** Encode a tus 1.0.0 `Upload-Metadata` header from UTF-8 key/value pairs. */
export function encodeTusMetadata(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${k} ${Buffer.from(v, 'utf8').toString('base64')}`)
    .join(',');
}
