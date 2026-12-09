import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import type { FederationRelayEvent } from '@backspace/shared';

// reaction_add accepts a Unicode emoji or one well-formed custom emoji token
// (`<:name:id>` / `<a:name:id>`), whether or not that emoji exists here, and
// refuses anything else. The federation inbound path applies the same rule.

setWorkerId(1);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
type TestDb = ReturnType<typeof drizzle<typeof schema>>;

let testDb: TestDb;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  schema,
}));

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    for (const stmt of sql.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

const SPACE_ID = 'sp-react';
const CHANNEL_ID = 'ch-react';
const MESSAGE_ID = 'msg-react';
const now = 1_700_000_000_000;

beforeEach(() => {
  const sqlite = new Database(':memory:');
  testDb = drizzle(sqlite, { schema });
  applyMigrations(sqlite);
  testDb.insert(schema.users).values({ id: 'alice', username: 'alice', passwordHash: 'x', createdAt: now }).run();
  testDb.insert(schema.spaces).values({ id: SPACE_ID, name: 'react', ownerId: 'alice', createdAt: now }).run();
  testDb.insert(schema.roles).values({
    id: SPACE_ID, spaceId: SPACE_ID, name: '@everyone', position: 0,
    permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.ADD_REACTIONS),
    createdAt: now,
  }).run();
  testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId: 'alice', joinedAt: now }).run();
  testDb.insert(schema.channels).values({ id: CHANNEL_ID, spaceId: SPACE_ID, name: 'general', type: 'text', position: 0, createdAt: now }).run();
  testDb.insert(schema.messages).values({ id: MESSAGE_ID, channelId: CHANNEL_ID, userId: 'alice', content: 'hi', createdAt: now }).run();
});

async function react(emoji: unknown): Promise<void> {
  const { handleClientEvent } = await import('./events.js');
  const ws = { readyState: 1, send: vi.fn() };
  handleClientEvent({ type: 'reaction_add', messageId: MESSAGE_ID, emoji }, 'alice', 'alice', ws as never, false);
}

function storedEmoji(): string[] {
  return testDb.select().from(schema.reactions).all().map((r) => r.emoji);
}

describe('reaction_add emoji validation', () => {
  it('stores Unicode emoji, including ZWJ sequences, flags and keycaps', async () => {
    for (const emoji of ['👍', '👨‍👩‍👧', '🇧🇷', '#️⃣', '❤️']) await react(emoji);
    expect(storedEmoji()).toEqual(['👍', '👨‍👩‍👧', '🇧🇷', '#️⃣', '❤️']);
  });

  it('stores a well-formed custom emoji token whether or not the emoji exists here', async () => {
    await react('<:party_blob:123456789012345678>');
    await react('<a:dance:42>');
    expect(storedEmoji()).toEqual(['<:party_blob:123456789012345678>', '<a:dance:42>']);
  });

  it('refuses text, malformed tokens and oversized values', async () => {
    for (const emoji of [
      'hello', ':smile:', '1', '', ' ',
      '<:a:1>', // name too short
      `<:${'x'.repeat(33)}:1>`, // name too long
      '<:bad name:1>', '<:name:abc>', '<b:name:1>', '<:name:1> ', 'x<:name:1>',
      `<:name:${'1'.repeat(21)}>`,
      '👍'.repeat(20),
      42, null, { emoji: '👍' },
    ]) {
      await react(emoji);
    }
    expect(storedEmoji()).toEqual([]);
  });
});

describe('federated reaction_add emoji validation', () => {
  it('rejects a relayed reaction whose emoji is neither Unicode nor a token, before touching anything', async () => {
    const { processReactionAddEvent } = await import('../routes/federation/events/dmMessages.js');
    const accepted: string[] = [];
    const rejected: Array<{ messageId: string; reason: string }> = [];
    const event = {
      type: 'reaction_add',
      messageId: 'remote-msg',
      reaction: { messageId: 'remote-msg', userId: 'u', homeUserId: 'u', homeInstance: 'https://peer.example', emoji: '<script>', createdAt: now },
    } as unknown as FederationRelayEvent;
    processReactionAddEvent(event, 'https://peer.example', testDb as never, accepted, rejected);
    expect(accepted).toEqual([]);
    expect(rejected).toEqual([{ messageId: 'remote-msg', reason: 'invalid_emoji' }]);
  });
});
