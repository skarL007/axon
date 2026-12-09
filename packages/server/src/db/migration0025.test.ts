import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 0025_super_reactions adds `burst` to both reaction tables and makes
// (message, user, emoji) unique. Databases from before it may hold duplicate
// rows (nothing enforced the rule), so the migration keeps the oldest row of
// each group before creating the index; it must apply to such a database.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.resolve(__dirname, '../../drizzle');

function apply(db: Database.Database, filter: (file: string) => boolean): void {
  for (const f of fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort().filter(filter)) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
    for (const stmt of sql.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

describe('migration 0025_super_reactions', () => {
  it('deduplicates reactions, adds burst defaulting to normal, and enforces one row per user and emoji', () => {
    const db = new Database(':memory:');
    apply(db, f => f < '0025');
    db.exec(`
      INSERT INTO users (id, username, password_hash, created_at) VALUES ('u', 'u', 'x', 1);
      INSERT INTO spaces (id, name, owner_id, created_at) VALUES ('s', 's', 'u', 1);
      INSERT INTO channels (id, space_id, name, type, position, created_at) VALUES ('c', 's', 'general', 'text', 0, 1);
      INSERT INTO messages (id, channel_id, user_id, content, created_at) VALUES ('m', 'c', 'u', 'hi', 1);
      INSERT INTO reactions (id, message_id, user_id, emoji, created_at) VALUES ('r1', 'm', 'u', '👍', 1), ('r2', 'm', 'u', '👍', 2), ('r3', 'm', 'u', '🎉', 3);
      INSERT INTO dm_channels (id, created_at) VALUES ('d', 1);
      INSERT INTO dm_messages (id, dm_channel_id, user_id, content, created_at) VALUES ('dm', 'd', 'u', 'hi', 1);
      INSERT INTO dm_reactions (id, dm_message_id, user_id, emoji, created_at) VALUES ('x1', 'dm', 'u', '👍', 1), ('x2', 'dm', 'u', '👍', 2);
    `);

    apply(db, f => f.startsWith('0025'));

    expect(db.prepare('SELECT id, burst FROM reactions ORDER BY id').all()).toEqual([
      { id: 'r1', burst: 0 },
      { id: 'r3', burst: 0 },
    ]);
    expect(db.prepare('SELECT id, burst FROM dm_reactions ORDER BY id').all()).toEqual([{ id: 'x1', burst: 0 }]);
    expect(() => db.exec("INSERT INTO reactions (id, message_id, user_id, emoji, created_at) VALUES ('r4', 'm', 'u', '👍', 4)"))
      .toThrow(/UNIQUE/);
    expect(() => db.exec("INSERT INTO dm_reactions (id, dm_message_id, user_id, emoji, created_at) VALUES ('x3', 'dm', 'u', '👍', 4)"))
      .toThrow(/UNIQUE/);
  });
});
