import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import sharp from 'sharp';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import { EMOJI_MAX_PER_SPACE, EMOJI_IMAGE_SIZE, type SpaceEmoji } from '@backspace/shared';

setWorkerId(1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'owner';
let uploadDir = '';

const sendToSpace = vi.fn();

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (req: { userId?: string }) => {
    req.userId = currentUserId;
  },
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToSpace: (...args: unknown[]) => sendToSpace(...args),
    sendToUser: vi.fn(),
  },
}));

vi.mock('../config.js', async () => {
  const real = await import('../config.js');
  return {
    config: new Proxy(real.config, {
      get(target, prop: string) {
        if (prop === 'uploadDir') return uploadDir;
        return (target as Record<string, unknown>)[prop];
      },
    }),
  };
});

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

const SPACE_ID = 'space-em';
const OTHER_SPACE_ID = 'space-other';
const now = 1_700_000_000_000;

interface ErrorBody {
  error: string;
  code?: string;
  details?: Record<string, string | number>;
}

// ─── Test images ────────────────────────────────────────────────────────────

function stillImage(width: number, height: number, format: 'png' | 'jpeg' | 'webp' | 'gif' = 'png'): Promise<Buffer> {
  const img = sharp({ create: { width, height, channels: 4, background: { r: 200, g: 120, b: 40, alpha: 1 } } });
  return (format === 'png' ? img.png() : format === 'jpeg' ? img.jpeg() : format === 'webp' ? img.webp() : img.gif()).toBuffer();
}

async function animatedImage(width: number, height: number, format: 'gif' | 'webp' = 'gif'): Promise<Buffer> {
  const frames = await Promise.all([255, 0, 128].map((r) =>
    sharp({ create: { width, height, channels: 4, background: { r, g: 60, b: 90, alpha: 1 } } }).png().toBuffer(),
  ));
  const joined = sharp(frames, { join: { animated: true } });
  return (format === 'gif' ? joined.gif() : joined.webp()).toBuffer();
}

let attachmentSeq = 0;

/** Write `bytes` into the upload dir as an unlinked attachment of `uploaderId`, as the tus finish hook does. */
function stageAttachment(bytes: Buffer, opts: { uploaderId?: string; originalName?: string; messageId?: string | null } = {}): string {
  attachmentSeq++;
  const id = `8000000000000${String(attachmentSeq).padStart(4, '0')}`;
  const ext = path.extname(opts.originalName ?? 'emoji.png');
  const filename = `${id}${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), bytes);
  testDb.insert(schema.attachments).values({
    id,
    uploaderId: opts.uploaderId ?? currentUserId,
    messageId: opts.messageId ?? null,
    dmMessageId: null,
    filename,
    originalName: opts.originalName ?? 'emoji.png',
    mimetype: 'image/png',
    size: bytes.length,
    createdAt: now,
  }).run();
  return id;
}

function seedEmoji(id: string, name: string, spaceId = SPACE_ID): void {
  const filename = `emoji-${id}.webp`;
  fs.writeFileSync(path.join(uploadDir, filename), Buffer.from('webp'));
  testDb.insert(schema.spaceEmojis).values({
    id, spaceId, name, animated: false, filename, createdBy: 'owner', createdAt: now, updatedAt: now,
  }).run();
}

async function buildApp(): Promise<FastifyInstance> {
  const { emojiRoutes } = await import('./emojis.js');
  const f = Fastify();
  await f.register(emojiRoutes);
  return f;
}

let app: FastifyInstance;

beforeEach(async () => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emoji-routes-'));
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  currentUserId = 'owner';
  sendToSpace.mockClear();

  for (const id of ['owner', 'manager', 'member', 'outsider']) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: now }).run();
  }
  for (const spaceId of [SPACE_ID, OTHER_SPACE_ID]) {
    testDb.insert(schema.spaces).values({ id: spaceId, name: spaceId, ownerId: 'owner', createdAt: now }).run();
    testDb.insert(schema.roles).values({
      id: spaceId, spaceId, name: '@everyone', position: 0,
      permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.SEND_MESSAGES),
      createdAt: now,
    }).run();
  }
  testDb.insert(schema.roles).values({
    id: 'r-emoji', spaceId: SPACE_ID, name: 'Emoji managers', position: 1,
    permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.MANAGE_EMOJIS),
    createdAt: now,
  }).run();
  for (const userId of ['owner', 'manager', 'member']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId, joinedAt: now }).run();
  }
  testDb.insert(schema.spaceMembers).values({ spaceId: OTHER_SPACE_ID, userId: 'owner', joinedAt: now }).run();
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE_ID, userId: 'manager', roleId: 'r-emoji' }).run();

  app = await buildApp();
});

afterEach(async () => {
  await app.close();
  sqlite.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

async function create(payload: Record<string, unknown>, spaceId = SPACE_ID) {
  return app.inject({ method: 'POST', url: `/api/spaces/${spaceId}/emojis`, payload });
}

describe('emoji upload', () => {
  it('re-encodes a still PNG to a WebP inside 128×128, drops the attachment and announces the emoji', async () => {
    const attachmentId = stageAttachment(await stillImage(300, 200));
    const res = await create({ attachmentId, name: ' party_blob ' });
    expect(res.statusCode).toBe(201);
    const emoji = res.json<SpaceEmoji>();
    expect(emoji).toMatchObject({ id: attachmentId, spaceId: SPACE_ID, name: 'party_blob', animated: false, createdBy: 'owner' });
    expect(emoji.filename).toBe(`emoji-${attachmentId}.webp`);

    const stored = fs.readFileSync(path.join(uploadDir, emoji.filename));
    const meta = await sharp(stored).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(EMOJI_IMAGE_SIZE);
    expect(meta.height).toBe(85);

    // The attachment row and the uploaded original are gone.
    expect(testDb.select().from(schema.attachments).all()).toHaveLength(0);
    expect(fs.existsSync(path.join(uploadDir, `${attachmentId}.png`))).toBe(false);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'space_emoji_created', emoji });
  });

  it('keeps every frame of an animated GIF and marks the emoji animated', async () => {
    const attachmentId = stageAttachment(await animatedImage(200, 160), { originalName: 'dance.gif' });
    const res = await create({ attachmentId, name: 'dance' });
    expect(res.statusCode).toBe(201);
    const emoji = res.json<SpaceEmoji>();
    expect(emoji.animated).toBe(true);
    const meta = await sharp(fs.readFileSync(path.join(uploadDir, emoji.filename)), { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(3);
    expect(meta.width).toBe(EMOJI_IMAGE_SIZE);
    expect(meta.pageHeight).toBe(102);
  });

  it('accepts an animated WebP, a JPEG and a still GIF, and never enlarges a small image', async () => {
    const animatedWebp = await create({ attachmentId: stageAttachment(await animatedImage(40, 40, 'webp'), { originalName: 'a.webp' }), name: 'spin' });
    expect(animatedWebp.json<SpaceEmoji>().animated).toBe(true);
    const jpeg = await create({ attachmentId: stageAttachment(await stillImage(64, 64, 'jpeg'), { originalName: 'p.jpg' }), name: 'photo' });
    expect(jpeg.statusCode).toBe(201);
    const meta = await sharp(fs.readFileSync(path.join(uploadDir, jpeg.json<SpaceEmoji>().filename))).metadata();
    expect(meta.width).toBe(64);
    const stillGif = await create({ attachmentId: stageAttachment(await stillImage(32, 32, 'gif'), { originalName: 's.gif' }), name: 'still' });
    expect(stillGif.json<SpaceEmoji>().animated).toBe(false);
  });

  it('judges the format by the bytes, not the name', async () => {
    const notImage = Buffer.from('ID3 definitely audio bytes, not an image');
    const res = await create({ attachmentId: stageAttachment(notImage, { originalName: 'fake.png' }), name: 'fake' });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>().code).toBe('emoji_format_unsupported');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const svgRes = await create({ attachmentId: stageAttachment(svg, { originalName: 'x.png' }), name: 'vector' });
    expect(svgRes.json<ErrorBody>().code).toBe('emoji_format_unsupported');
    expect(testDb.select().from(schema.spaceEmojis).all()).toHaveLength(0);
  });

  it('refuses a file over 512 KB', async () => {
    const big = Buffer.concat([await stillImage(16, 16), Buffer.alloc(513 * 1024)]);
    const res = await create({ attachmentId: stageAttachment(big), name: 'huge' });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>()).toMatchObject({ code: 'emoji_file_too_large', details: { max: 512 } });
  });

  it('validates the name: 2–32 letters, digits or underscores, unique in the space ignoring case', async () => {
    const attachmentId = stageAttachment(await stillImage(16, 16));
    for (const bad of ['a', 'x'.repeat(33), 'has space', 'dash-ed', 'ümlaut', '']) {
      const res = await create({ attachmentId, name: bad });
      expect(res.json<ErrorBody>()).toMatchObject({ code: 'emoji_name_invalid', details: { min: 2, max: 32 } });
    }
    seedEmoji('e-1', 'Blob');
    const taken = await create({ attachmentId, name: 'blob' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json<ErrorBody>().code).toBe('emoji_name_taken');
    // The same name in another space is fine.
    const elsewhere = await create({ attachmentId, name: 'blob' }, OTHER_SPACE_ID);
    expect(elsewhere.statusCode).toBe(201);
  });

  it('requires an attachment the caller uploaded and has not sent', async () => {
    expect((await create({ name: 'none' })).json<ErrorBody>().code).toBe('emoji_attachment_required');
    expect((await create({ attachmentId: 'missing', name: 'missing' })).json<ErrorBody>().code).toBe('attachment_not_found');
    const foreign = stageAttachment(await stillImage(16, 16), { uploaderId: 'member' });
    expect((await create({ attachmentId: foreign, name: 'foreign' })).json<ErrorBody>().code).toBe('attachment_not_owned');
  });

  it(`refuses the ${EMOJI_MAX_PER_SPACE + 1}th emoji of a space`, async () => {
    for (let i = 0; i < EMOJI_MAX_PER_SPACE; i++) {
      testDb.insert(schema.spaceEmojis).values({
        id: `e-${i}`, spaceId: SPACE_ID, name: `emoji_${i}`, animated: false, filename: `emoji-e-${i}.webp`,
        createdAt: now + i, updatedAt: now + i,
      }).run();
    }
    const res = await create({ attachmentId: stageAttachment(await stillImage(16, 16)), name: 'one_too_many' });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>()).toMatchObject({ code: 'emoji_limit_reached', details: { max: EMOJI_MAX_PER_SPACE } });
    const other = await create({ attachmentId: stageAttachment(await stillImage(16, 16)), name: 'elsewhere' }, OTHER_SPACE_ID);
    expect(other.statusCode).toBe(201);
  });
});

describe('emoji management permission', () => {
  it('a member without MANAGE_EMOJIS can list but not upload, rename or delete', async () => {
    seedEmoji('e-1', 'wave');
    currentUserId = 'member';
    const list = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/emojis` });
    expect(list.statusCode).toBe(200);
    expect(list.json<SpaceEmoji[]>().map((e) => e.id)).toEqual(['e-1']);

    const up = await create({ attachmentId: stageAttachment(await stillImage(16, 16)), name: 'nope' });
    expect(up.statusCode).toBe(403);
    expect(up.json<ErrorBody>()).toMatchObject({ code: 'missing_permission', details: { permission: 'MANAGE_EMOJIS' } });
    const patch = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/emojis/e-1`, payload: { name: 'mine' } });
    expect(patch.statusCode).toBe(403);
    const del = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/emojis/e-1` });
    expect(del.statusCode).toBe(403);
    expect(testDb.select().from(schema.spaceEmojis).all()).toHaveLength(1);
  });

  it('a non-member cannot even list', async () => {
    currentUserId = 'outsider';
    const list = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/emojis` });
    expect(list.statusCode).toBe(403);
    expect(list.json<ErrorBody>().code).toBe('not_space_member');
  });

  it('a role with MANAGE_EMOJIS can upload, rename and delete', async () => {
    currentUserId = 'manager';
    const created = await create({ attachmentId: stageAttachment(await stillImage(50, 50)), name: 'cat' });
    expect(created.statusCode).toBe(201);
    const { id, filename } = created.json<SpaceEmoji>();

    const patched = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/emojis/${id}`, payload: { name: 'Cat_2' } });
    expect(patched.statusCode).toBe(200);
    expect(patched.json<SpaceEmoji>()).toMatchObject({ id, name: 'Cat_2' });
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'space_emoji_updated', emoji: patched.json<SpaceEmoji>() });

    const removed = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/emojis/${id}` });
    expect(removed.statusCode).toBe(200);
    expect(fs.existsSync(path.join(uploadDir, filename))).toBe(false);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'space_emoji_deleted', spaceId: SPACE_ID, emojiId: id });
  });

  it('the permission is per space: managing one space does not reach another', async () => {
    currentUserId = 'manager';
    const res = await create({ attachmentId: stageAttachment(await stillImage(16, 16)), name: 'elsewhere' }, OTHER_SPACE_ID);
    expect(res.statusCode).toBe(403);
  });
});

describe('emoji rename and delete', () => {
  it('renames, keeping names unique ignoring case, and allows a case-only change of its own name', async () => {
    seedEmoji('e-1', 'first');
    seedEmoji('e-2', 'second');
    const clash = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/emojis/e-2`, payload: { name: 'FIRST' } });
    expect(clash.statusCode).toBe(409);
    expect(clash.json<ErrorBody>().code).toBe('emoji_name_taken');
    const recase = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/emojis/e-1`, payload: { name: 'First' } });
    expect(recase.statusCode).toBe(200);
    expect(recase.json<SpaceEmoji>().name).toBe('First');
    const invalid = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/emojis/e-1`, payload: { name: 'no way' } });
    expect(invalid.json<ErrorBody>().code).toBe('emoji_name_invalid');
    const empty = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/emojis/e-1`, payload: {} });
    expect(empty.json<ErrorBody>().code).toBe('no_fields_to_update');
  });

  it('an emoji is addressed through its own space only', async () => {
    seedEmoji('e-x', 'stray');
    const res = await app.inject({ method: 'DELETE', url: `/api/spaces/${OTHER_SPACE_ID}/emojis/e-x` });
    expect(res.statusCode).toBe(404);
    expect(res.json<ErrorBody>().code).toBe('emoji_not_found');
    expect(testDb.select().from(schema.spaceEmojis).all()).toHaveLength(1);
  });

  it('the database itself refuses two names that differ only in case', () => {
    seedEmoji('e-1', 'dupe');
    expect(() => seedEmoji('e-2', 'DUPE')).toThrow(/UNIQUE/);
  });
});

describe('GET /api/users/@me/emojis', () => {
  it('lists the emoji of every space the caller is a member of, and nothing else', async () => {
    seedEmoji('e-a', 'alpha', SPACE_ID);
    seedEmoji('e-b', 'beta', OTHER_SPACE_ID);

    const owner = await app.inject({ method: 'GET', url: '/api/users/@me/emojis' });
    expect(owner.statusCode).toBe(200);
    expect(owner.json<SpaceEmoji[]>().map((e) => [e.spaceId, e.id])).toEqual([[SPACE_ID, 'e-a'], [OTHER_SPACE_ID, 'e-b']]);

    currentUserId = 'member';
    const member = await app.inject({ method: 'GET', url: '/api/users/@me/emojis' });
    expect(member.json<SpaceEmoji[]>().map((e) => e.id)).toEqual(['e-a']);

    currentUserId = 'outsider';
    const outsider = await app.inject({ method: 'GET', url: '/api/users/@me/emojis' });
    expect(outsider.json<SpaceEmoji[]>()).toEqual([]);
  });
});

describe('storage janitor', () => {
  it('keeps emoji files, which no attachment row references, and still sweeps true orphans', async () => {
    const { cleanupStorage } = await import('../utils/storageJanitor.js');
    seedEmoji('e-keep', 'keep');
    fs.writeFileSync(path.join(uploadDir, 'orphan.png'), 'x');

    cleanupStorage(false);

    expect(fs.existsSync(path.join(uploadDir, 'emoji-e-keep.webp'))).toBe(true);
    expect(fs.existsSync(path.join(uploadDir, 'orphan.png'))).toBe(false);
  });
});
