import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { buildFederationHeaders } from '../utils/federationAuth.js';
import { _resetPeerProbeCooldownForTest } from './federation/handlers/peerHandshake.js';

setWorkerId(1);

const SECRET_A = 'a'.repeat(64);
const SECRET_B = 'b'.repeat(64);
const SECRET_C = 'c'.repeat(64);

function epochStubFor(secret: string, instanceId: string, origin = 'https://remote.example'): typeof globalThis.fetch {
  return (async (url: string | URL | Request): Promise<Response> => {
    const u = String(url);
    if (u.endsWith('/api/federation/epoch')) {
      const body = JSON.stringify({ instanceId });
      const headers = buildFederationHeaders(body, secret, origin);
      return new Response(body, { status: 200, headers });
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as typeof globalThis.fetch;
}

// A URL-aware outbound fetch stub for /peer/initiate: /peer/accept returns
// `acceptBody` (200); /api/federation/epoch signs its response with the secret
// the initiator just sent in /peer/accept, so fetchPeerEpoch's real signature
// check passes and the handshake verifies (status → active).
function initiateFetchStub(acceptBody: Record<string, unknown>): typeof globalThis.fetch {
  let capturedSecret = '';
  return (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith('/api/federation/peer/accept')) {
      capturedSecret = (JSON.parse(String(init?.body)) as { hmacSecret: string }).hmacSecret;
      return new Response(JSON.stringify(acceptBody), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.endsWith('/api/federation/epoch')) {
      const body = JSON.stringify({ instanceId: 'remote-epoch' });
      const headers = buildFederationHeaders(body, capturedSecret, 'https://remote.example');
      return new Response(body, { status: 200, headers });
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as typeof globalThis.fetch;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;

// The peer-origin gate resolves an asserted origin before this instance will
// send anything to it. These suites use non-resolving .example hosts and are
// about peering state, not address policy (see federationFetch.test.ts for
// that), so the resolver answers with a public address.
vi.mock('dns', () => ({
  default: { promises: { lookup: async () => ({ address: '93.184.216.34', family: 4 }) } },
}));

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (req: { userId?: string }) => {
    req.userId = 'admin-user';
  },
  requireAdmin: async () => {
    // no-op (peer/accept endpoint is unauthenticated anyway)
  },
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToAdmins: vi.fn(),
    getAllOnlineUserIds: () => [],
    sendToUser: vi.fn(),
    sendToDmMembers: vi.fn(),
  },
}));

vi.mock('../utils/federationPeerActivation.js', () => ({
  onPeerActivated: vi.fn(async () => undefined),
}));

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    const statements = sqlText.split(/-->\s*statement-breakpoint/);
    for (const stmt of statements) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

function seedInstanceSettings(name: string): void {
  testDb.insert(schema.instanceSettings).values({
    id: 1,
    instanceName: name,
    instanceId: 'test-epoch-local',
    autoAcceptPeering: 1,
    registrationOpen: 1,
    updatedAt: Date.now(),
  }).run();
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const { federationRoutes } = await import('./federation.js');
  await app.register(federationRoutes);
  await app.ready();
  return app;
}

describe('POST /api/federation/peer/accept — instance_name persistence', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    _resetPeerProbeCooldownForTest();
    sqlite = new Database(':memory:');
    testDb = drizzle(sqlite, { schema });
    applyMigrations(sqlite);
    seedInstanceSettings('Local Backspace');
    app = await buildApp();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes instance_name when creating a new peer (autoAccept=1, no existing row) with verified epoch callback', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_A, 'remote-epoch'));
    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_A,
        instanceName: 'Remote Backspace',
      },
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://remote.example')).get();
    expect(row).toBeTruthy();
    expect(row?.instanceName).toBe('Remote Backspace');
    expect(row?.status).toBe('active');
  });

  it('[H-3] blocks unauthenticated peer origin squatting when sourceOrigin fails signed /epoch verification', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unauthorized', { status: 401 })));
    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://victim.example',
        hmacSecret: SECRET_C,
        instanceName: 'Spoofed Victim',
      },
    });

    expect(response.statusCode).toBe(403);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://victim.example')).get();
    expect(row).toBeUndefined();
  });

  it('writes instance_name when activating an existing pending peer with mutual epoch proof', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_B, 'remote-epoch'));
    testDb.insert(schema.federationPeers).values({
      id: 'peer-pending',
      origin: 'https://remote.example',
      hmacSecret: SECRET_A,
      status: 'pending',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_B,
        instanceName: 'Remote Backspace',
      },
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-pending')).get();
    expect(row?.instanceName).toBe('Remote Backspace');
    expect(row?.status).toBe('active');
  });

  it('refuses to overwrite a pending peer hmacSecret without mutual proof (409)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unauthorized', { status: 401 })));
    testDb.insert(schema.federationPeers).values({
      id: 'peer-pending',
      origin: 'https://remote.example',
      hmacSecret: SECRET_A,
      status: 'pending',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_C,
        instanceName: 'Attacker',
      },
    });

    expect(response.statusCode).toBe(409);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-pending')).get();
    expect(row?.status).toBe('pending');
    expect(row?.hmacSecret).toBe(SECRET_A);
  });

  it('writes instance_name when activating an existing awaiting_approval peer with mutual proof', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_B, 'remote-epoch'));
    testDb.insert(schema.federationPeers).values({
      id: 'peer-await',
      origin: 'https://remote.example',
      hmacSecret: SECRET_A,
      status: 'awaiting_approval',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_B,
        instanceName: 'Remote Backspace',
      },
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-await')).get();
    expect(row?.instanceName).toBe('Remote Backspace');
    expect(row?.status).toBe('active');
  });

  it('rejects overriding a rejected peer back to active (403, secret & status untouched)', async () => {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-rejected',
      origin: 'https://remote.example',
      hmacSecret: SECRET_A,
      status: 'rejected',
      instanceName: 'Blocked',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_B,
        instanceName: 'Remote Backspace',
      },
    });

    expect(response.statusCode).toBe(403);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-rejected')).get();
    expect(row?.instanceName).toBe('Blocked');
    expect(row?.hmacSecret).toBe(SECRET_A);
    expect(row?.status).toBe('rejected');
  });

  it('rejects weak/non-hex hmacSecret with 400', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.2.3',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: 'not-a-valid-secret',
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it('does NOT overwrite instance_name on the active idempotent early-return path (now 409)', async () => {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-active',
      origin: 'https://remote.example',
      hmacSecret: SECRET_A,
      status: 'active',
      instanceName: 'Original Name',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_C,
        instanceName: 'Attacker Name',
      },
    });

    expect(response.statusCode).toBe(409);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-active')).get();
    expect(row?.instanceName).toBe('Original Name');
    expect(row?.hmacSecret).toBe(SECRET_A);
  });

  it('writes null instance_name when body omits the field', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_A, 'remote-epoch'));
    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_A,
      },
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://remote.example')).get();
    expect(row?.instanceName).toBeNull();
  });
});

describe('POST /api/federation/peer/accept — response body carries instanceName', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    _resetPeerProbeCooldownForTest();
    sqlite = new Database(':memory:');
    testDb = drizzle(sqlite, { schema });
    applyMigrations(sqlite);
    seedInstanceSettings('Local Backspace');
    app = await buildApp();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns our own instanceName in the response body on new-peer accept', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_A, 'remote-epoch'));
    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_A,
        instanceName: 'Remote Backspace',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as { accepted: boolean; instanceName?: string | null };
    expect(body.accepted).toBe(true);
    expect(body.instanceName).toBe('Local Backspace');
  });

  it('returns our instanceName on the active refusal path too (409)', async () => {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-active',
      origin: 'https://remote.example',
      hmacSecret: SECRET_A,
      status: 'active',
      instanceName: 'Original Name',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_B,
        instanceName: 'Remote Backspace',
      },
    });

    expect(response.statusCode).toBe(409);
    const body = response.json() as { accepted: boolean; instanceName?: string | null };
    expect(body.instanceName).toBe('Local Backspace');
  });

  it('fails closed (queues 202) when instanceSettings table is empty', async () => {
    testDb.delete(schema.instanceSettings).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.2.1',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_A,
      },
    });

    expect(response.statusCode).toBe(202);
  });

  it('returns instanceName: null when instanceName is null and autoAccept=1', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_A, 'remote-epoch'));
    testDb.update(schema.instanceSettings)
      .set({ instanceName: null })
      .where(eq(schema.instanceSettings.id, 1))
      .run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.2.2',
      payload: {
        sourceOrigin: 'https://remote.example',
        hmacSecret: SECRET_A,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as { accepted: boolean; instanceName?: string | null };
    expect(body.accepted).toBe(true);
    expect(body.instanceName).toBeNull();
  });
});

describe('POST /api/federation/peer/accept — BUG-1a: honest 409 refusal for existing active/needs_attention peer', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    _resetPeerProbeCooldownForTest();
    sqlite = new Database(':memory:');
    testDb = drizzle(sqlite, { schema });
    applyMigrations(sqlite);
    seedInstanceSettings('Local Backspace');
    app = await buildApp();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns 409 PEER_EXISTS_RESET_REQUIRED and keeps S0 when an active peer receives a different secret (matching epoch)', async () => {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-active',
      origin: 'https://caller.example',
      hmacSecret: SECRET_A,
      status: 'active',
      peerInstanceId: 'epoch-A',
      instanceName: 'Caller',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.1.1',
      payload: {
        sourceOrigin: 'https://caller.example',
        hmacSecret: SECRET_B,
        instanceId: 'epoch-A',
      },
    });

    expect(response.statusCode).toBe(409);
    const body = response.json() as {
      accepted: boolean;
      code: string;
      error: string;
      instanceName?: string | null;
      instanceId?: string | null;
      statusCode: number;
    };
    expect(body.accepted).toBe(false);
    expect(body.code).toBe('PEER_EXISTS_RESET_REQUIRED');
    expect(body.statusCode).toBe(409);
    expect(body.instanceName).toBe('Local Backspace');

    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-active')).get();
    expect(row?.hmacSecret).toBe(SECRET_A);
    expect(row?.status).toBe('active');
  });

  it('returns 409 and keeps S0 when instanceId is omitted (legacy caller, no epoch)', async () => {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-active',
      origin: 'https://caller.example',
      hmacSecret: SECRET_A,
      status: 'active',
      peerInstanceId: 'epoch-A',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.1.2',
      payload: {
        sourceOrigin: 'https://caller.example',
        hmacSecret: SECRET_B,
      },
    });

    expect(response.statusCode).toBe(409);
    const body = response.json() as { code: string };
    expect(body.code).toBe('PEER_EXISTS_RESET_REQUIRED');

    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-active')).get();
    expect(row?.hmacSecret).toBe(SECRET_A);
    expect(row?.status).toBe('active');
  });

  it('unauthenticated epoch MISMATCH when real peer still responds healthy does NOT flip active to needs_attention (DoS blocked)', async () => {
    vi.stubGlobal('fetch', epochStubFor(SECRET_A, 'epoch-A', 'https://caller.example'));
    testDb.insert(schema.federationPeers).values({
      id: 'peer-active',
      origin: 'https://caller.example',
      hmacSecret: SECRET_A,
      status: 'active',
      peerInstanceId: 'epoch-A',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.1.3',
      payload: {
        sourceOrigin: 'https://caller.example',
        hmacSecret: SECRET_C,
        instanceId: 'spoofed-epoch-Z',
      },
    });

    expect(response.statusCode).toBe(409);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-active')).get();
    expect(row?.status).toBe('active');
    expect(row?.hmacSecret).toBe(SECRET_A);
  });

  it('epoch MISMATCH confirmed by authenticated outbound probe (401 auth rejection) fires markPeerReset AND still returns 409', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unauthorized', { status: 401 })));
    testDb.insert(schema.federationPeers).values({
      id: 'peer-active',
      origin: 'https://caller.example',
      hmacSecret: SECRET_A,
      status: 'active',
      peerInstanceId: 'epoch-A',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.1.5',
      payload: {
        sourceOrigin: 'https://caller.example',
        hmacSecret: SECRET_B,
        instanceId: 'epoch-B-new-incarnation',
      },
    });

    expect(response.statusCode).toBe(409);
    const body = response.json() as { code: string };
    expect(body.code).toBe('PEER_EXISTS_RESET_REQUIRED');

    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-active')).get();
    expect(row?.status).toBe('needs_attention');
    expect(row?.needsAttentionReason).toBe('peer_reset_detected');
    expect(row?.observedPeerInstanceId).toBe('epoch-B-new-incarnation');
    expect(row?.peerInstanceId).toBe('epoch-A');
    expect(row?.hmacSecret).toBe(SECRET_A);
  });

  it('existing needs_attention peer: same 409 refusal, secret unchanged', async () => {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-na',
      origin: 'https://caller.example',
      hmacSecret: SECRET_A,
      status: 'needs_attention',
      needsAttentionReason: 'peer_reset_detected',
      peerInstanceId: 'epoch-A',
      createdAt: Date.now(),
    }).run();

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/accept',
      remoteAddress: '10.0.1.4',
      payload: {
        sourceOrigin: 'https://caller.example',
        hmacSecret: SECRET_B,
        instanceId: 'epoch-A',
      },
    });

    expect(response.statusCode).toBe(409);
    const body = response.json() as { code: string };
    expect(body.code).toBe('PEER_EXISTS_RESET_REQUIRED');

    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.id, 'peer-na')).get();
    expect(row?.hmacSecret).toBe(SECRET_A);
    expect(row?.status).toBe('needs_attention');
  });
});

describe('POST /api/federation/peer/initiate — persists remote instanceName from handshake response', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    sqlite = new Database(':memory:');
    testDb = drizzle(sqlite, { schema });
    applyMigrations(sqlite);
    seedInstanceSettings('Local Backspace');
    app = await buildApp();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes remote.instanceName when remote /peer/accept succeeds (and epoch verifies)', async () => {
    vi.stubGlobal('fetch', initiateFetchStub({ accepted: true, instanceName: 'Remote Backspace', instanceId: 'remote-epoch' }));

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/initiate',
      payload: { remoteOrigin: 'https://remote.example' },
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://remote.example')).get();
    expect(row?.status).toBe('active');
    expect(row?.instanceName).toBe('Remote Backspace');
  });

  it('writes null instanceName when remote response omits the field (and epoch verifies)', async () => {
    vi.stubGlobal('fetch', initiateFetchStub({ accepted: true, instanceId: 'remote-epoch' }));

    const response = await app.inject({
      method: 'POST',
      url: '/api/federation/peer/initiate',
      payload: { remoteOrigin: 'https://remote.example' },
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://remote.example')).get();
    expect(row?.status).toBe('active');
    expect(row?.instanceName).toBeNull();
  });
});

describe('POST /api/federation/approval-requests/:id/approve — persists remote instanceName from handshake response', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    sqlite = new Database(':memory:');
    testDb = drizzle(sqlite, { schema });
    applyMigrations(sqlite);
    seedInstanceSettings('Local Backspace');
    app = await buildApp();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function seedApprovalRequest(): string {
    const id = 'approval-1';
    testDb.insert(schema.peerApprovalRequests).values({
      id,
      origin: 'https://remote.example',
      instanceName: 'Stale Name',
      hmacSecret: 'their-old-secret',
      requestedAt: Date.now(),
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
    }).run();
    return id;
  }

  it('writes remote.instanceName when remote /peer/accept succeeds', async () => {
    const approvalId = seedApprovalRequest();

    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ accepted: true, instanceName: 'Remote Backspace' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ));

    const response = await app.inject({
      method: 'POST',
      url: `/api/federation/approval-requests/${approvalId}/approve`,
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://remote.example')).get();
    expect(row?.status).toBe('active');
    expect(row?.instanceName).toBe('Remote Backspace');
  });

  it('writes null instanceName when remote response omits the field', async () => {
    const approvalId = seedApprovalRequest();

    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ accepted: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ));

    const response = await app.inject({
      method: 'POST',
      url: `/api/federation/approval-requests/${approvalId}/approve`,
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    const row = testDb.select().from(schema.federationPeers)
      .where(eq(schema.federationPeers.origin, 'https://remote.example')).get();
    expect(row?.instanceName).toBeNull();
  });
});
