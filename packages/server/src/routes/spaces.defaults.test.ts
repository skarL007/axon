import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { asc, eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';

setWorkerId(1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;

const OWNER_ID = 'owner';
const now = 1_700_000_000_000;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (req: { userId?: string }) => {
    req.userId = OWNER_ID;
  },
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    addUserSpace: vi.fn(),
    sendToSpace: vi.fn(),
    sendToUser: vi.fn(),
    pushReadyPayload: vi.fn(),
  },
}));

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

let app: FastifyInstance;

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  testDb.insert(schema.users).values({ id: OWNER_ID, username: OWNER_ID, passwordHash: 'x', createdAt: now }).run();

  const { spaceRoutes } = await import('./spaces.js');
  app = Fastify();
  await app.register(spaceRoutes);
});

async function createSpace(name: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/spaces', payload: { name } });
  expect(res.statusCode).toBe(201);
  return res.json<{ id: string }>().id;
}

describe('a new space starts with the Portuguese default layout', () => {
  it('creates the categories canais-de-texto and canais-de-voz, in that order', async () => {
    const spaceId = await createSpace('Cineclube');
    const categories = testDb.select().from(schema.channelCategories)
      .where(eq(schema.channelCategories.spaceId, spaceId))
      .orderBy(asc(schema.channelCategories.position))
      .all();
    expect(categories.map((c) => c.name)).toEqual(['canais-de-texto', 'canais-de-voz']);
  });

  it('creates #geral as the text channel and sala as the voice channel, each in its category', async () => {
    const spaceId = await createSpace('Cineclube');
    const categories = testDb.select().from(schema.channelCategories)
      .where(eq(schema.channelCategories.spaceId, spaceId))
      .all();
    const categoryName = new Map(categories.map((c) => [c.id, c.name]));
    const channels = testDb.select().from(schema.channels)
      .where(eq(schema.channels.spaceId, spaceId))
      .all();

    expect(channels).toHaveLength(2);
    const text = channels.find((c) => c.type === 'text');
    const voice = channels.find((c) => c.type === 'voice');
    expect(text?.name).toBe('geral');
    expect(voice?.name).toBe('sala');
    expect(text?.categoryId ? categoryName.get(text.categoryId) : null).toBe('canais-de-texto');
    expect(voice?.categoryId ? categoryName.get(voice.categoryId) : null).toBe('canais-de-voz');
  });

  it('leaves the names of spaces that already exist untouched', async () => {
    testDb.insert(schema.spaces).values({
      id: 'old-space', name: 'Old', ownerId: OWNER_ID, inviteCode: 'old-code', visibility: 'private', createdAt: now,
    }).run();
    testDb.insert(schema.channelCategories).values({ id: 'old-cat', spaceId: 'old-space', name: 'text-channels', position: 0, createdAt: now }).run();
    testDb.insert(schema.channels).values({ id: 'old-chan', spaceId: 'old-space', name: 'general', type: 'text', position: 0, categoryId: 'old-cat', createdAt: now }).run();

    await createSpace('Nova');

    expect(testDb.select().from(schema.channelCategories).where(eq(schema.channelCategories.id, 'old-cat')).get()?.name).toBe('text-channels');
    expect(testDb.select().from(schema.channels).where(eq(schema.channels.id, 'old-chan')).get()?.name).toBe('general');
  });
});
