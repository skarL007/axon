import type { FastifyInstance } from 'fastify';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb, getRawDb, schema } from '../db/index.js';
import { config } from '../config.js';
import { getInstanceId } from '../utils/federationEpoch.js';
import { readDirectoryBrowseEnabled } from '../directory/state.js';
import type { InstanceInfoResponse } from '@backspace/shared';

const DEFAULT_VERSION_MANIFEST = path.resolve(import.meta.dirname ?? '.', '../../../web/dist/version.json');
const BUILD_ID_RE = /^[a-f0-9]{6,64}$/i;

interface CachedManifest {
  path: string;
  mtimeMs: number;
  size: number;
  buildId: string | null;
}

let cachedManifest: CachedManifest | null = null;

/**
 * Reads `packages/web/dist/version.json` with `mtimeMs` + `size` caching so
 * `/api/instance/info` advertises the active frontend bundle hash (and picks up
 * on-disk updates immediately without requiring a server restart).
 */
export function readWebBuildId(manifestPath = DEFAULT_VERSION_MANIFEST): string | null {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(manifestPath);
  } catch {
    if (cachedManifest?.path === manifestPath) cachedManifest = null;
    return null;
  }

  if (
    cachedManifest !== null
    && cachedManifest.path === manifestPath
    && cachedManifest.mtimeMs === stat.mtimeMs
    && cachedManifest.size === stat.size
  ) {
    return cachedManifest.buildId;
  }

  let resolved: string | null = null;
  try {
    const raw = readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as { buildId?: unknown };
    if (typeof parsed.buildId === 'string' && BUILD_ID_RE.test(parsed.buildId.trim())) {
      resolved = parsed.buildId.trim();
    }
  } catch {
    resolved = null;
  }
  cachedManifest = {
    path: manifestPath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    buildId: resolved,
  };
  return resolved;
}

/** Test seam. Clears the cached `webBuildId`. */
export function resetWebBuildIdCacheForTest(): void {
  cachedManifest = null;
}

export async function instanceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/instance/info', async (_request, reply) => {
    const db = getDb();

    const settings = db.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.id, 1)).get();
    const instanceName = settings?.instanceName ?? 'Axon';

    // DB setting overrides env var if explicitly set by admin
    const registrationOpen = settings?.registrationOpen !== null && settings?.registrationOpen !== undefined
      ? settings.registrationOpen === 1
      : config.registrationOpen;

    const response: InstanceInfoResponse = {
      name: instanceName,
      version: config.version,
      registrationOpen,
      federatedRegistrationOpen: settings?.federatedRegistrationOpen === 1,
      instanceId: getInstanceId(),
      // AGPL-3.0 § 13: advertise the source of the running version to every
      // network user (and federated peer) — public/unauthenticated by design.
      sourceCodeUrl: config.sourceCodeUrl,
      commit: config.commit,
      webBuildId: readWebBuildId(),
      // Reported on its own, not folded into the two below it. Whether this
      // instance has a hub to talk to is the fact every directory promise
      // rests on, and a client that could only see `directoryAvailable` had
      // no way to tell a missing endpoint from an admin who turned browsing
      // off, so it offered listing and browsing on instances where neither
      // could happen.
      directoryConfigured: config.directory.endpoint !== '',
      // Browsing needs an endpoint to reach and the admin's permission to use
      // it. The endpoint is asked first: it is the operator-level switch, and
      // the admin's flag cannot conjure a directory that is not configured.
      // Listing is the other axis entirely, and its own opt-in below.
      directoryAvailable: config.directory.endpoint !== '' && readDirectoryBrowseEnabled(getRawDb()),
      directoryEnabled: settings?.directoryEnabled === 1,
      // Read by the web client alone, to hide the Support card. A missing row
      // falls back to the column default.
      supportCardEnabled: settings?.supportCardEnabled ?? true,
    };

    return reply
      .header('Cache-Control', 'no-store')
      .code(200)
      .send(response);
  });
}
