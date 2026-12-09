import crypto from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  resolveTestRunRoot,
  spawnInstance,
  stopInstance,
  type SpawnedInstance,
} from './twoInstanceHarness.js';

export interface SingleInstanceOptions {
  domain?: string;
  enableRateLimits?: boolean;
  enableLiveKit?: boolean;
  registrationOpen?: boolean;
  trustedProxyHops?: number;
  maxUploadSizeBytes?: number;
  /** Optional files written into the instance's isolated desktop release dir before boot. */
  desktopFixtures?: Record<string, string | Buffer>;
  extraEnv?: Record<string, string>;
}

export interface SingleInstanceHarness {
  instance: SpawnedInstance;
  runDir: string;
  desktopDir: string;
  backupDir: string;
  cleanup: () => Promise<void>;
  /** Gracefully stops and restarts the server on the same port, DB, and upload dir. */
  restart: () => Promise<void>;
}

const TEST_LIVEKIT = {
  url: 'wss://livekit.test.local',
  apiKey: 'devkey',
  apiSecret: 'test-only-livekit-secret-not-for-production-use',
} as const;

/**
 * Lightweight single-instance E2E harness.
 *
 * Boots ONE real Fastify+WS+SQLite server process on an ephemeral loopback port
 * with its own isolated SQLite DB, upload dir, backup dir, and desktop release
 * dir under `AXON_TEST_TMPDIR` (or `tests/.tmp/`). Never touches live `data/`.
 */
export async function bootSingleInstance(
  options: SingleInstanceOptions = {},
): Promise<SingleInstanceHarness> {
  const runId = `single-${crypto.randomBytes(4).toString('hex')}`;
  const runDir = path.join(resolveTestRunRoot(), runId);
  const storagePath = path.join(runDir, 'uploads');
  const desktopDir = path.join(runDir, 'desktop');
  const backupDir = path.join(runDir, 'backups');
  const dbPath = path.join(runDir, 'axon.db');
  const logPath = path.join(runDir, 'axon.log');
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const domain = options.domain ?? 'axon.test.local';

  await mkdir(storagePath, { recursive: true });
  await mkdir(desktopDir, { recursive: true });
  await mkdir(backupDir, { recursive: true });

  if (options.desktopFixtures) {
    for (const [name, content] of Object.entries(options.desktopFixtures)) {
      const target = path.join(desktopDir, name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }

  const extraEnv: Record<string, string> = {
    ...(options.extraEnv ?? {}),
  };
  if (options.registrationOpen !== undefined) {
    extraEnv.REGISTRATION_OPEN = options.registrationOpen ? 'true' : 'false';
  }
  if (options.trustedProxyHops !== undefined) {
    extraEnv.TRUSTED_PROXY_HOPS = String(options.trustedProxyHops);
  }
  if (options.maxUploadSizeBytes !== undefined) {
    extraEnv.MAX_UPLOAD_SIZE = String(options.maxUploadSizeBytes);
  }

  const spawnOpts = {
    domain,
    dbPath,
    storagePath,
    jwtSecret,
    logPath,
    disableRateLimits: !options.enableRateLimits,
    livekit: options.enableLiveKit ? { ...TEST_LIVEKIT } : undefined,
    extraEnv,
  };

  let instance = await spawnInstance(spawnOpts);
  let cleanedUp = false;

  const harness: SingleInstanceHarness = {
    get instance() {
      return instance;
    },
    runDir,
    desktopDir,
    backupDir,
    async restart() {
      const prevPort = instance.port;
      await stopInstance(instance);
      instance = await spawnInstance({
        ...spawnOpts,
        port: prevPort,
      });
    },
    async cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      await stopInstance(instance);
      await rm(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };

  return harness;
}
