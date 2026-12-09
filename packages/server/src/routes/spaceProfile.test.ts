import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import { SPACE_BIO_MAX_LENGTH, SPACE_NICKNAME_MAX_LENGTH, type MemberWithUser } from '@backspace/shared';

setWorkerId(1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'alice';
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
    addUserSpace: vi.fn(),
    sendToSpace: (...args: unknown[]) => sendToSpace(...args),
    sendToUser: vi.fn(),
    pushReadyPayload: vi.fn(),
    getUserSpaceEntries: () => new Map<string, Set<string>>().entries(),
  },
}));

vi.mock('../ws/events.js', () => ({
  checkVoicePermissions: vi.fn(),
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

const SPACE_ID = 'space-p';
const OTHER_SPACE_ID = 'space-q';
const now = 1_700_000_000_000;

interface ErrorBody {
  error: string;
  code?: string;
  details?: Record<string, string | number>;
}

function stillImage(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: { r: 30, g: 140, b: 200, alpha: 1 } } }).png().toBuffer();
}

async function animatedGif(width: number, height: number): Promise<Buffer> {
  const frames = await Promise.all([255, 0, 128].map((r) =>
    sharp({ create: { width, height, channels: 4, background: { r, g: 60, b: 90, alpha: 1 } } }).png().toBuffer(),
  ));
  return sharp(frames, { join: { animated: true } }).gif().toBuffer();
}

let attachmentSeq = 0;

/** Write `bytes` as an unlinked attachment of `uploaderId`, as the tus finish hook does. */
function stageAttachment(bytes: Buffer, opts: { uploaderId?: string; ext?: string; mimetype?: string; messageId?: string | null } = {}): { id: string; filename: string } {
  attachmentSeq++;
  const id = `9000000000000${String(attachmentSeq).padStart(4, '0')}`;
  const filename = `${id}${opts.ext ?? '.png'}`;
  fs.writeFileSync(path.join(uploadDir, filename), bytes);
  testDb.insert(schema.attachments).values({
    id,
    uploaderId: opts.uploaderId ?? currentUserId,
    messageId: opts.messageId ?? null,
    dmMessageId: null,
    filename,
    originalName: `avatar${opts.ext ?? '.png'}`,
    mimetype: opts.mimetype ?? 'image/png',
    size: bytes.length,
    createdAt: now,
  }).run();
  return { id, filename };
}

function memberRow(userId: string, spaceId = SPACE_ID) {
  return testDb.select().from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId))).get();
}

function fileExists(filename: string): boolean {
  return fs.existsSync(path.join(uploadDir, filename));
}

let app: FastifyInstance;

beforeEach(async () => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'space-profile-'));
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  currentUserId = 'alice';
  sendToSpace.mockClear();

  for (const id of ['owner', 'alice', 'bob', 'outsider']) {
    testDb.insert(schema.users).values({
      id, username: id, displayName: `${id} global`, bio: `${id} global bio`, avatar: `${id}-global.png`, passwordHash: 'x', createdAt: now,
    }).run();
  }
  for (const spaceId of [SPACE_ID, OTHER_SPACE_ID]) {
    testDb.insert(schema.spaces).values({ id: spaceId, name: spaceId, ownerId: 'owner', createdAt: now }).run();
    testDb.insert(schema.roles).values({
      id: spaceId, spaceId, name: '@everyone', position: 0,
      permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.SEND_MESSAGES),
      createdAt: now,
    }).run();
    for (const userId of ['owner', 'alice', 'bob']) {
      testDb.insert(schema.spaceMembers).values({ spaceId, userId, joinedAt: now }).run();
    }
  }
  testDb.insert(schema.roles).values({
    id: 'r-mod', spaceId: SPACE_ID, name: 'Mods', position: 1,
    permissions: permissionsToString(PermissionBits.KICK_MEMBERS | PermissionBits.BAN_MEMBERS), createdAt: now,
  }).run();
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE_ID, userId: 'alice', roleId: 'r-mod' }).run();

  const { spaceProfileRoutes } = await import('./spaceProfile.js');
  const { spaceRoutes } = await import('./spaces.js');
  app = Fastify();
  await app.register(spaceProfileRoutes);
  await app.register(spaceRoutes);
});

afterEach(async () => {
  await app.close();
  sqlite.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

function patchProfile(payload: Record<string, unknown>, spaceId = SPACE_ID) {
  return app.inject({ method: 'PATCH', url: `/api/spaces/${spaceId}/members/@me/profile`, payload });
}

function putAvatar(payload: Record<string, unknown>, spaceId = SPACE_ID) {
  return app.inject({ method: 'PUT', url: `/api/spaces/${spaceId}/members/@me/avatar`, payload });
}

function deleteAvatar(spaceId = SPACE_ID) {
  return app.inject({ method: 'DELETE', url: `/api/spaces/${spaceId}/members/@me/avatar` });
}

describe('PATCH /api/spaces/:spaceId/members/@me/profile', () => {
  it('sets a trimmed nickname and bio, answers with the member and announces member_updated', async () => {
    const res = await patchProfile({ nickname: '  Captain  ', bio: ' here for the raids ' });
    expect(res.statusCode).toBe(200);
    const member = res.json<MemberWithUser>();
    expect(member).toMatchObject({ spaceId: SPACE_ID, userId: 'alice', nickname: 'Captain', bio: 'here for the raids', avatar: null });
    // The global profile rides along untouched; roles are the member's.
    expect(member.user.displayName).toBe('alice global');
    expect(member.roles.map((r) => r.id)).toEqual(['r-mod']);
    expect(memberRow('alice')).toMatchObject({ nickname: 'Captain', bio: 'here for the raids' });
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'member_updated', spaceId: SPACE_ID, member });
  });

  it('is per space: the other space keeps the global profile', async () => {
    await patchProfile({ nickname: 'Captain' });
    expect(memberRow('alice', OTHER_SPACE_ID)?.nickname).toBeNull();
  });

  it('leaves an omitted field alone and resets on null or blank', async () => {
    await patchProfile({ nickname: 'Captain', bio: 'bio' });
    await patchProfile({ bio: '   ' });
    expect(memberRow('alice')).toMatchObject({ nickname: 'Captain', bio: null });
    await patchProfile({ nickname: null });
    expect(memberRow('alice')).toMatchObject({ nickname: null, bio: null });
  });

  it('refuses over-long values with the limit, and wrong types', async () => {
    const longNick = await patchProfile({ nickname: 'n'.repeat(SPACE_NICKNAME_MAX_LENGTH + 1) });
    expect(longNick.statusCode).toBe(400);
    expect(longNick.json<ErrorBody>()).toMatchObject({ code: 'nickname_too_long', details: { max: SPACE_NICKNAME_MAX_LENGTH } });

    const longBio = await patchProfile({ bio: 'b'.repeat(SPACE_BIO_MAX_LENGTH + 1) });
    expect(longBio.statusCode).toBe(400);
    expect(longBio.json<ErrorBody>()).toMatchObject({ code: 'bio_too_long', details: { max: SPACE_BIO_MAX_LENGTH } });

    const wrongType = await patchProfile({ nickname: 42 });
    expect(wrongType.json<ErrorBody>().code).toBe('validation_failed');

    const empty = await patchProfile({});
    expect(empty.json<ErrorBody>().code).toBe('no_fields_to_update');
    expect(memberRow('alice')?.nickname).toBeNull();
    expect(sendToSpace).not.toHaveBeenCalled();
  });

  it('accepts values exactly at the limit', async () => {
    const res = await patchProfile({ nickname: 'n'.repeat(SPACE_NICKNAME_MAX_LENGTH), bio: 'b'.repeat(SPACE_BIO_MAX_LENGTH) });
    expect(res.statusCode).toBe(200);
  });

  it('is for members only', async () => {
    currentUserId = 'outsider';
    const res = await patchProfile({ nickname: 'Sneaky' });
    expect(res.statusCode).toBe(403);
    expect(res.json<ErrorBody>().code).toBe('not_space_member');

    const missing = await patchProfile({ nickname: 'x' }, 'no-such-space');
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ErrorBody>().code).toBe('space_not_found');
  });
});

describe('PUT/DELETE /api/spaces/:spaceId/members/@me/avatar', () => {
  it('takes an uploaded image through the avatar pipeline: resized to 256, attachment row dropped', async () => {
    const { id, filename } = stageAttachment(await stillImage(600, 600));
    const res = await putAvatar({ attachmentId: id });
    expect(res.statusCode).toBe(200);
    const member = res.json<MemberWithUser>();
    expect(member.avatar).toBe(filename);
    expect(member.user.avatar).toBe('alice-global.png');

    const meta = await sharp(fs.readFileSync(path.join(uploadDir, filename))).metadata();
    expect(meta.width).toBe(256);
    expect(testDb.select().from(schema.attachments).all()).toHaveLength(0);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'member_updated', spaceId: SPACE_ID, member });
  });

  it('keeps every frame of an animated GIF', async () => {
    const { id, filename } = stageAttachment(await animatedGif(400, 400), { ext: '.gif', mimetype: 'image/gif' });
    expect((await putAvatar({ attachmentId: id })).statusCode).toBe(200);
    const meta = await sharp(fs.readFileSync(path.join(uploadDir, filename)), { animated: true }).metadata();
    expect(meta.pages).toBe(3);
    expect(meta.width).toBe(256);
  });

  it('deletes the replaced file, and the removed one on DELETE', async () => {
    const first = stageAttachment(await stillImage(64, 64));
    await putAvatar({ attachmentId: first.id });
    const second = stageAttachment(await stillImage(64, 64));
    await putAvatar({ attachmentId: second.id });
    expect(fileExists(first.filename)).toBe(false);
    expect(fileExists(second.filename)).toBe(true);
    expect(memberRow('alice')?.avatar).toBe(second.filename);

    const res = await deleteAvatar();
    expect(res.statusCode).toBe(200);
    expect(res.json<MemberWithUser>().avatar).toBeNull();
    expect(fileExists(second.filename)).toBe(false);
    expect(memberRow('alice')?.avatar).toBeNull();
  });

  it('refuses a missing, foreign, already-posted, non-image or undecodable attachment', async () => {
    expect((await putAvatar({})).json<ErrorBody>().code).toBe('space_avatar_attachment_required');
    expect((await putAvatar({ attachmentId: 'nope' })).json<ErrorBody>().code).toBe('attachment_not_found');

    const foreign = stageAttachment(await stillImage(32, 32), { uploaderId: 'bob' });
    expect((await putAvatar({ attachmentId: foreign.id })).json<ErrorBody>().code).toBe('attachment_not_owned');

    const text = stageAttachment(Buffer.from('hello'), { ext: '.txt', mimetype: 'text/plain' });
    expect((await putAvatar({ attachmentId: text.id })).json<ErrorBody>().code).toBe('space_avatar_format_unsupported');

    const fake = stageAttachment(Buffer.from('not really a png'));
    expect((await putAvatar({ attachmentId: fake.id })).json<ErrorBody>().code).toBe('space_avatar_format_unsupported');

    expect(memberRow('alice')?.avatar).toBeNull();
  });

  it('is for members only', async () => {
    currentUserId = 'outsider';
    const staged = stageAttachment(await stillImage(32, 32));
    const res = await putAvatar({ attachmentId: staged.id });
    expect(res.statusCode).toBe(403);
    expect((await deleteAvatar()).statusCode).toBe(403);
  });
});

describe('member payloads', () => {
  it('GET /api/spaces/:id/members carries nickname, avatar and bio for every member', async () => {
    await patchProfile({ nickname: 'Captain', bio: 'space bio' });
    const res = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/members` });
    expect(res.statusCode).toBe(200);
    const members = res.json<MemberWithUser[]>();
    const alice = members.find((m) => m.userId === 'alice');
    const bob = members.find((m) => m.userId === 'bob');
    expect(alice).toMatchObject({ nickname: 'Captain', bio: 'space bio', avatar: null });
    expect(bob).toMatchObject({ nickname: null, bio: null, avatar: null });
  });
});

describe('cleanup', () => {
  async function aliceWithAvatar(spaceId = SPACE_ID): Promise<string> {
    currentUserId = 'alice';
    const staged = stageAttachment(await stillImage(64, 64));
    await putAvatar({ attachmentId: staged.id }, spaceId);
    return staged.filename;
  }

  it('deletes the per-space avatar when the member leaves', async () => {
    const filename = await aliceWithAvatar();
    const res = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/members/alice` });
    expect(res.statusCode).toBe(200);
    expect(fileExists(filename)).toBe(false);
  });

  it('deletes it when the member is kicked or banned', async () => {
    const kicked = await aliceWithAvatar();
    currentUserId = 'owner';
    expect((await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/members/alice` })).statusCode).toBe(200);
    expect(fileExists(kicked)).toBe(false);

    const banned = await aliceWithAvatar(OTHER_SPACE_ID);
    currentUserId = 'owner';
    const ban = await app.inject({ method: 'POST', url: `/api/spaces/${OTHER_SPACE_ID}/bans`, payload: { userId: 'alice' } });
    expect(ban.statusCode).toBeLessThan(300);
    expect(fileExists(banned)).toBe(false);
  });

  it('deletes every member avatar with the space', async () => {
    const filename = await aliceWithAvatar();
    currentUserId = 'owner';
    expect((await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}` })).statusCode).toBe(200);
    expect(fileExists(filename)).toBe(false);
  });

  it('keeps the other space\'s avatar when leaving one space', async () => {
    const here = await aliceWithAvatar();
    const there = await aliceWithAvatar(OTHER_SPACE_ID);
    await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/members/alice` });
    expect(fileExists(here)).toBe(false);
    expect(fileExists(there)).toBe(true);
  });

  it('the storage janitor treats a per-space avatar as referenced', async () => {
    const filename = await aliceWithAvatar();
    fs.writeFileSync(path.join(uploadDir, 'orphan.png'), 'x');
    const { cleanupStorage } = await import('../utils/storageJanitor.js');
    cleanupStorage(false);
    expect(fileExists(filename)).toBe(true);
    expect(fileExists('orphan.png')).toBe(false);
  });

  it('account deletion lists the per-space avatars among the files to delete', async () => {
    const filename = await aliceWithAvatar();
    const { tombstoneUser } = await import('../utils/userDeletion.js');
    expect(tombstoneUser('alice')).toContain(filename);
  });
});
