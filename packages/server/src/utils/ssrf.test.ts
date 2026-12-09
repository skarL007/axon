import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';

const lookup = vi.fn<(host: string, opts?: unknown) => Promise<unknown>>();
vi.mock('dns', () => ({ default: { promises: { lookup: (h: string, opts?: unknown) => lookup(h, opts) } } }));

const { validateExternalUrl, isPrivateIp, safeFetch, pinnedHttpFetch } = await import('./ssrf.js');
const { sanitizeMetadataImageUrl } = await import('./metadataFetcher.js');

describe('isPrivateIp', () => {
  it('still answers the addresses it always answered', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.1.2.3')).toBe(true);
    expect(isPrivateIp('8.8.8.8')).toBe(false);
  });

  it('answers the ones it used to miss', () => {
    for (const ip of ['::ffff:7f00:1', '::ffff:127.0.0.1', '::', '100.64.0.1', 'fe9a::1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
});

describe('validateExternalUrl', () => {
  // Block bodies, not concise arrows: a hook that RETURNS a function has that
  // function registered as a teardown callback and invoked with no arguments at
  // the end of the test. `mockReset()` returns the mock, so `() => m.mockReset()`
  // silently calls the mock once per test — which an implementation that reads
  // its argument then trips over.
  beforeEach(() => {
    lookup.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects a hostname whose AAAA record is a v4-mapped loopback', async () => {
    lookup.mockResolvedValue({ address: '::ffff:7f00:1', family: 6 });
    await expect(validateExternalUrl('https://rebind.example/x')).rejects.toThrow('Private IP not allowed');
  });

  it('rejects a hostname resolving into CGNAT', async () => {
    lookup.mockResolvedValue({ address: '100.64.9.9', family: 4 });
    await expect(validateExternalUrl('https://cgnat.example/x')).rejects.toThrow('Private IP not allowed');
  });

  it('accepts a public address', async () => {
    lookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(validateExternalUrl('https://example.com/x')).resolves.toBeUndefined();
  });

  it('strips brackets before resolving, so an IPv6 literal is understood rather than accidentally ENOTFOUND', async () => {
    lookup.mockImplementation(async (host: string) => {
      // The old code passed '[::1]' straight to dns.lookup, which threw
      // ENOTFOUND and produced the right answer for the wrong reason.
      if (host.startsWith('[')) throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' });
      return { address: host, family: 6 };
    });
    await expect(validateExternalUrl('http://[::1]/x')).rejects.toThrow('Private IP not allowed');
    expect(lookup).toHaveBeenCalledWith('::1', { all: true, verbatim: true });
  });

  it('lets a public IPv6 literal through, which it could not before', async () => {
    lookup.mockImplementation(async (host: string) => ({ address: host, family: 6 }));
    await expect(validateExternalUrl('https://[2606:4700::1111]/x')).resolves.toBeUndefined();
    // The resolve alone is not evidence: with a doubled resolver the old code
    // also resolved, because the bracketed string matched none of its prefixes.
    // What the old code could not do is hand the resolver an address it could
    // actually look up, so assert on the argument.
    expect(lookup).toHaveBeenCalledWith('2606:4700::1111', { all: true, verbatim: true });
  });

  it('refuses non-http schemes before touching DNS', async () => {
    await expect(validateExternalUrl('file:///etc/passwd')).rejects.toThrow('Invalid URL scheme');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('[S-A2] rejects dual-stack hostname if ANY resolved record is private or loopback', async () => {
    lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    await expect(validateExternalUrl('https://dual.example/x')).rejects.toThrow('Private IP not allowed');

    lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '::1', family: 6 },
    ]);
    await expect(validateExternalUrl('https://dual6.example/x')).rejects.toThrow('Private IP not allowed');

    lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700::1111', family: 6 },
    ]);
    await expect(validateExternalUrl('https://dual-ok.example/x')).resolves.toBeUndefined();
  });
});

describe('[S-A2] safeFetch cross-origin redirect header stripping', () => {
  const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    lookup.mockReset().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('strips Authorization, Cookie, and X-Federation-* headers on cross-origin redirect', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://other.example/target' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const res = await safeFetch('https://origin.example/start', {
      headers: {
        Authorization: 'Bearer secret-token',
        'X-Federation-Signature': 'sig123',
        'User-Agent': 'AxonBot/1.0',
      },
    });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const secondHeaders = new Headers(fetchMock.mock.calls[1]![1]?.headers);
    expect(secondHeaders.get('authorization')).toBeNull();
    expect(secondHeaders.get('x-federation-signature')).toBeNull();
    expect(secondHeaders.get('user-agent')).toBe('AxonBot/1.0');
  });

  it('preserves headers on same-origin redirect', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/next' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const res = await safeFetch('https://origin.example/start', {
      headers: { Authorization: 'Bearer same-origin-token' },
    });
    expect(res.status).toBe(200);
    const secondHeaders = new Headers(fetchMock.mock.calls[1]![1]?.headers);
    expect(secondHeaders.get('authorization')).toBe('Bearer same-origin-token');
  });
});

describe('[S-A2] sanitizeMetadataImageUrl', () => {
  it('allows http/https public URLs and rejects dangerous schemes or internal IP literals', () => {
    expect(sanitizeMetadataImageUrl('https://cdn.example.com/pic.png', 'https://example.com')).toBe('https://cdn.example.com/pic.png');
    expect(sanitizeMetadataImageUrl('/og.jpg', 'https://example.com/page')).toBe('https://example.com/og.jpg');
    expect(sanitizeMetadataImageUrl('javascript:alert(1)', 'https://example.com')).toBeNull();
    expect(sanitizeMetadataImageUrl('data:image/svg+xml,<svg/>', 'https://example.com')).toBeNull();
    expect(sanitizeMetadataImageUrl('file:///etc/passwd', 'https://example.com')).toBeNull();
    expect(sanitizeMetadataImageUrl('http://127.0.0.1/secret.png', 'https://example.com')).toBeNull();
    expect(sanitizeMetadataImageUrl('http://169.254.169.254/latest', 'https://example.com')).toBeNull();
  });
});

describe('[Sec-03 #10] DNS Rebinding IP pinning (pinnedHttpFetch)', () => {
  it('connects directly to the pinned IP without re-resolving DNS while preserving Host header', async () => {
    let seenHost: string | undefined;
    let seenPath: string | undefined;
    const server = http.createServer((req, res) => {
      seenHost = req.headers.host;
      seenPath = req.url;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('pinned-ok');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      lookup.mockClear();
      // `.invalid` never resolves in DNS — succeeding proves TCP connected
      // directly to the pinned 127.0.0.1 address with zero secondary DNS lookup.
      const res = await pinnedHttpFetch(
        `http://rebind.invalid:${port}/check?x=1`,
        { method: 'GET' },
        { address: '127.0.0.1', family: 4 },
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('pinned-ok');
      expect(seenHost).toBe(`rebind.invalid:${port}`);
      expect(seenPath).toBe('/check?x=1');
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('propagates upstream TCP reset during gzip body without crashing the process', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
      // Send a partial gzip header and abruptly destroy the socket mid-body.
      res.write(Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
      setTimeout(() => {
        res.socket?.destroy();
      }, 15);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const res = await pinnedHttpFetch(
        `http://rebind.invalid:${port}/gzip-reset`,
        { method: 'GET' },
        { address: '127.0.0.1', family: 4 },
      );
      expect(res.status).toBe(200);
      await expect(res.text()).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('aborts a tarpit response stalling mid-body when AbortSignal fires after headers arrive', async () => {
    let serverRes: http.ServerResponse | null = null;
    const server = http.createServer((_req, res) => {
      serverRes = res;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('partial-chunk');
      // Deliberately hold connection open without calling res.end()
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const controller = new AbortController();
      const res = await pinnedHttpFetch(
        `http://rebind.invalid:${port}/tarpit`,
        { method: 'GET', signal: controller.signal },
        { address: '127.0.0.1', family: 4 },
      );
      expect(res.status).toBe(200);
      setTimeout(() => controller.abort(new Error('body-timeout')), 25);
      await expect(res.text()).rejects.toThrow(/body-timeout|aborted/i);
    } finally {
      (serverRes as http.ServerResponse | null)?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
