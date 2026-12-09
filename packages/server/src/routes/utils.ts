import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { fetchUrlMetadata, type UrlMetadata } from '../utils/metadataFetcher.js';

const METADATA_CACHE_TTL_MS = 5 * 60 * 1000;
const METADATA_CACHE_MAX_ENTRIES = 200;
const MAX_METADATA_URL_LENGTH = 2048;

const metadataCache = new Map<string, { value: UrlMetadata | null; expiresAt: number }>();
const inFlightMetadata = new Map<string, Promise<UrlMetadata | null>>();

export function clearMetadataCache(): void {
  metadataCache.clear();
  inFlightMetadata.clear();
}

function readCachedMetadata(url: string, now: number): { hit: true; value: UrlMetadata | null } | { hit: false } {
  const entry = metadataCache.get(url);
  if (!entry) return { hit: false };
  if (entry.expiresAt <= now) {
    metadataCache.delete(url);
    return { hit: false };
  }
  // Refresh LRU order
  metadataCache.delete(url);
  metadataCache.set(url, entry);
  return { hit: true, value: entry.value };
}

function writeCachedMetadata(url: string, value: UrlMetadata | null, now: number): void {
  if (metadataCache.has(url)) metadataCache.delete(url);
  while (metadataCache.size >= METADATA_CACHE_MAX_ENTRIES) {
    const oldestKey = metadataCache.keys().next().value;
    if (oldestKey === undefined) break;
    metadataCache.delete(oldestKey);
  }
  metadataCache.set(url, { value, expiresAt: now + METADATA_CACHE_TTL_MS });
}

export async function utilRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { url: string } }>('/api/utils/metadata', {
    preHandler: authenticate,
    config: {
      rateLimit: {
        max: 20,
        timeWindow: '1 minute',
        keyGenerator: (request: FastifyRequest) => request.ip,
      },
    },
  }, async (request, reply) => {
    const rawUrl = request.query.url;

    if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.length > MAX_METADATA_URL_LENGTH) {
      return sendError(reply, 400, 'validation_failed');
    }

    const now = Date.now();
    const cached = readCachedMetadata(rawUrl, now);
    if (cached.hit) {
      return reply.code(200).send(cached.value ?? {});
    }

    let pending = inFlightMetadata.get(rawUrl);
    if (!pending) {
      pending = fetchUrlMetadata(rawUrl).finally(() => {
        inFlightMetadata.delete(rawUrl);
      });
      inFlightMetadata.set(rawUrl, pending);
    }

    const metadata = await pending;
    writeCachedMetadata(rawUrl, metadata, Date.now());
    if (!metadata) {
      return reply.code(200).send({});
    }

    return reply.code(200).send(metadata);
  });
}
