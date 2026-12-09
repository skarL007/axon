import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import { SOUNDBOARD_MAX_SOUNDS, type SoundboardSound } from '@backspace/shared';
import { buildWav, buildMp3, mp3DurationMs, buildOggTheora, buildWebm } from '../utils/audioFixtures.js';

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

const SPACE_ID = 'space-sb';
const OTHER_SPACE_ID = 'space-other';
const now = 1_700_000_000_000;

interface ErrorBody {
  error: string;
  code?: string;
  details?: Record<string, string | number>;
}

let attachmentSeq = 0;

/** Write `bytes` into the upload dir as an unlinked attachment of `uploaderId`, as the tus finish hook does. */
function stageAttachment(bytes: Buffer, opts: { uploaderId?: string; originalName?: string; ffprobeSeconds?: number | null; messageId?: string | null } = {}): string {
  attachmentSeq++;
  const id = `9000000000000${String(attachmentSeq).padStart(4, '0')}`;
  const ext = path.extname(opts.originalName ?? 'clip.wav');
  const filename = `${id}${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), bytes);
  testDb.insert(schema.attachments).values({
    id,
    uploaderId: opts.uploaderId ?? currentUserId,
    messageId: opts.messageId ?? null,
    dmMessageId: null,
    filename,
    originalName: opts.originalName ?? 'clip.wav',
    mimetype: 'audio/wav',
    size: bytes.length,
    duration: opts.ffprobeSeconds ?? null,
    createdAt: now,
  }).run();
  return id;
}

async function buildApp(): Promise<FastifyInstance> {
  const { soundboardRoutes } = await import('./soundboard.js');
  const f = Fastify();
  await f.register(soundboardRoutes);
  return f;
}

let app: FastifyInstance;

beforeEach(async () => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-routes-'));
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
      permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT | PermissionBits.SPEAK),
      createdAt: now,
    }).run();
  }
  testDb.insert(schema.roles).values({
    id: 'r-sound', spaceId: SPACE_ID, name: 'Sound managers', position: 1,
    permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.MANAGE_SOUNDBOARD),
    createdAt: now,
  }).run();
  for (const userId of ['owner', 'manager', 'member']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId, joinedAt: now }).run();
  }
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE_ID, userId: 'manager', roleId: 'r-sound' }).run();

  app = await buildApp();
});

afterEach(async () => {
  await app.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

async function create(payload: Record<string, unknown>, spaceId = SPACE_ID) {
  return app.inject({ method: 'POST', url: `/api/spaces/${spaceId}/soundboard`, payload });
}

describe('soundboard upload validation', () => {
  it('creates a sound from a WAV attachment, drops the attachment row and announces it to the space', async () => {
    const attachmentId = stageAttachment(buildWav(2));
    const res = await create({ attachmentId, name: '  Air   horn ', emoji: '📯', volume: 70 });
    expect(res.statusCode).toBe(201);
    const sound = res.json<SoundboardSound>();
    expect(sound).toMatchObject({ spaceId: SPACE_ID, name: 'Air horn', emoji: '📯', volume: 70, mimetype: 'audio/wav', durationMs: 2000, createdBy: 'owner' });
    expect(fs.existsSync(path.join(uploadDir, sound.filename))).toBe(true);
    expect(testDb.select().from(schema.attachments).all()).toHaveLength(0);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'soundboard_sound_created', sound });
  });

  it('stores the file under the extension of the container its bytes are in', async () => {
    const attachmentId = stageAttachment(buildMp3(80), { originalName: 'definitely-a.wav' });
    const res = await create({ attachmentId, name: 'Renamed' });
    expect(res.statusCode).toBe(201);
    const sound = res.json<SoundboardSound>();
    expect(sound.filename.endsWith('.mp3')).toBe(true);
    expect(sound.mimetype).toBe('audio/mpeg');
    expect(sound.durationMs).toBe(mp3DurationMs(80));
    expect(sound.volume).toBe(100);
    expect(fs.existsSync(path.join(uploadDir, sound.filename))).toBe(true);
  });

  it('refuses a sound longer than five seconds, measured from the bytes', async () => {
    const res = await create({ attachmentId: stageAttachment(buildWav(5.5)), name: 'Too long' });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>()).toMatchObject({ code: 'soundboard_duration_too_long', details: { max: 5 } });
    expect(testDb.select().from(schema.soundboardSounds).all()).toHaveLength(0);
  });

  it('refuses a file whose header understates what ffprobe measured', async () => {
    const res = await create({ attachmentId: stageAttachment(buildWav(3), { ffprobeSeconds: 7.4 }), name: 'Liar' });
    expect(res.json<ErrorBody>().code).toBe('soundboard_duration_too_long');
  });

  it('accepts a five-second clip with encoder padding inside the tolerance', async () => {
    const res = await create({ attachmentId: stageAttachment(buildWav(5.05)), name: 'Edge' });
    expect(res.statusCode).toBe(201);
  });

  it('refuses a file over 512 KB', async () => {
    const res = await create({ attachmentId: stageAttachment(buildWav(4, 96_000)), name: 'Big' });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>()).toMatchObject({ code: 'soundboard_file_too_large', details: { max: 512 } });
  });

  it('refuses bytes that are not one of the four audio containers', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const res = await create({ attachmentId: stageAttachment(png, { originalName: 'sound.mp3' }), name: 'Image' });
    expect(res.json<ErrorBody>().code).toBe('soundboard_format_unsupported');
  });

  it('refuses audio containers carrying video', async () => {
    const theora = await create({ attachmentId: stageAttachment(buildOggTheora(), { originalName: 'v.ogg' }), name: 'Theora' });
    expect(theora.json<ErrorBody>().code).toBe('soundboard_format_unsupported');
    const vp8 = buildWebm({ trackTypes: [1, 2], clusters: [{ timecode: 0, blocks: [0] }] });
    const webm = await create({ attachmentId: stageAttachment(vp8, { originalName: 'v.webm' }), name: 'Video' });
    expect(webm.json<ErrorBody>().code).toBe('soundboard_format_unsupported');
  });

  it('refuses audio whose length cannot be determined', async () => {
    const noBlocks = buildWebm({ clusters: [] });
    const res = await create({ attachmentId: stageAttachment(noBlocks, { originalName: 'empty.webm' }), name: 'Empty' });
    expect(res.json<ErrorBody>().code).toBe('soundboard_duration_unknown');
  });

  it('validates name, emoji and volume', async () => {
    const attachmentId = stageAttachment(buildWav(1));
    expect((await create({ attachmentId, name: '   ' })).json<ErrorBody>()).toMatchObject({ code: 'soundboard_name_length', details: { min: 1, max: 32 } });
    expect((await create({ attachmentId, name: 'x'.repeat(33) })).json<ErrorBody>().code).toBe('soundboard_name_length');
    expect((await create({ attachmentId, name: 'Ok', emoji: 'abc' })).json<ErrorBody>().code).toBe('soundboard_emoji_invalid');
    expect((await create({ attachmentId, name: 'Ok', emoji: '1' })).json<ErrorBody>().code).toBe('soundboard_emoji_invalid');
    expect((await create({ attachmentId, name: 'Ok', volume: 101 })).json<ErrorBody>()).toMatchObject({ code: 'soundboard_volume_invalid', details: { min: 0, max: 100 } });
    expect((await create({ attachmentId, name: 'Ok', volume: 50.5 })).json<ErrorBody>().code).toBe('soundboard_volume_invalid');
    const ok = await create({ attachmentId, name: 'Family', emoji: '👨‍👩‍👧' });
    expect(ok.statusCode).toBe(201);
  });

  it('requires an attachment the caller uploaded and has not sent', async () => {
    expect((await create({ name: 'None' })).json<ErrorBody>().code).toBe('soundboard_attachment_required');
    expect((await create({ attachmentId: 'missing', name: 'Missing' })).json<ErrorBody>().code).toBe('attachment_not_found');
    const foreign = stageAttachment(buildWav(1), { uploaderId: 'member' });
    expect((await create({ attachmentId: foreign, name: 'Foreign' })).json<ErrorBody>().code).toBe('attachment_not_owned');
  });

  it(`refuses the ${SOUNDBOARD_MAX_SOUNDS + 1}th sound of a space`, async () => {
    for (let i = 0; i < SOUNDBOARD_MAX_SOUNDS; i++) {
      testDb.insert(schema.soundboardSounds).values({
        id: `s-${i}`, spaceId: SPACE_ID, name: `Sound ${i}`, volume: 100, filename: `s-${i}.wav`,
        mimetype: 'audio/wav', size: 10, durationMs: 100, createdAt: now + i, updatedAt: now + i,
      }).run();
    }
    const res = await create({ attachmentId: stageAttachment(buildWav(1)), name: 'One too many' });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>()).toMatchObject({ code: 'soundboard_limit_reached', details: { max: SOUNDBOARD_MAX_SOUNDS } });
    // The other space has its own allowance.
    const other = await create({ attachmentId: stageAttachment(buildWav(1)), name: 'Elsewhere' }, OTHER_SPACE_ID);
    expect(other.statusCode).toBe(201);
  });
});

describe('soundboard management permission', () => {
  function seedSound(id = 'snd-1'): void {
    fs.writeFileSync(path.join(uploadDir, `${id}.wav`), buildWav(1));
    testDb.insert(schema.soundboardSounds).values({
      id, spaceId: SPACE_ID, name: 'Seed', emoji: '🔔', volume: 80, filename: `${id}.wav`,
      mimetype: 'audio/wav', size: 100, durationMs: 1000, createdBy: 'owner', createdAt: now, updatedAt: now,
    }).run();
  }

  it('a member without MANAGE_SOUNDBOARD can list but not upload, rename or delete', async () => {
    seedSound();
    currentUserId = 'member';
    const list = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/soundboard` });
    expect(list.statusCode).toBe(200);
    expect(list.json<SoundboardSound[]>().map((s) => s.id)).toEqual(['snd-1']);

    const up = await create({ attachmentId: stageAttachment(buildWav(1)), name: 'Nope' });
    expect(up.statusCode).toBe(403);
    expect(up.json<ErrorBody>()).toMatchObject({ code: 'missing_permission', details: { permission: 'MANAGE_SOUNDBOARD' } });
    const patch = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/soundboard/snd-1`, payload: { name: 'Mine' } });
    expect(patch.statusCode).toBe(403);
    const del = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/soundboard/snd-1` });
    expect(del.statusCode).toBe(403);
    expect(testDb.select().from(schema.soundboardSounds).all()).toHaveLength(1);
  });

  it('a non-member cannot even list', async () => {
    currentUserId = 'outsider';
    const list = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/soundboard` });
    expect(list.statusCode).toBe(403);
    expect(list.json<ErrorBody>().code).toBe('not_space_member');
  });

  it('a role with MANAGE_SOUNDBOARD can upload, rename and delete', async () => {
    currentUserId = 'manager';
    const created = await create({ attachmentId: stageAttachment(buildWav(1.5)), name: 'Drum', emoji: '🥁' });
    expect(created.statusCode).toBe(201);
    const { id, filename } = created.json<SoundboardSound>();

    const patched = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/soundboard/${id}`, payload: { name: 'Snare', emoji: null, volume: 25 } });
    expect(patched.statusCode).toBe(200);
    expect(patched.json<SoundboardSound>()).toMatchObject({ name: 'Snare', emoji: null, volume: 25 });
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, expect.objectContaining({ type: 'soundboard_sound_updated' }));

    const removed = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE_ID}/soundboard/${id}` });
    expect(removed.statusCode).toBe(200);
    expect(fs.existsSync(path.join(uploadDir, filename))).toBe(false);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE_ID, { type: 'soundboard_sound_deleted', spaceId: SPACE_ID, soundId: id });
  });

  it('the permission is per space: managing one space does not reach another', async () => {
    currentUserId = 'manager';
    const res = await create({ attachmentId: stageAttachment(buildWav(1)), name: 'Elsewhere' }, OTHER_SPACE_ID);
    expect(res.statusCode).toBe(403);
  });

  it('a sound is addressed through its own space only', async () => {
    seedSound('snd-x');
    const res = await app.inject({ method: 'DELETE', url: `/api/spaces/${OTHER_SPACE_ID}/soundboard/snd-x` });
    expect(res.statusCode).toBe(404);
    expect(res.json<ErrorBody>().code).toBe('soundboard_sound_not_found');
  });

  it('a PATCH with nothing to change is refused', async () => {
    seedSound();
    const res = await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE_ID}/soundboard/snd-1`, payload: {} });
    expect(res.json<ErrorBody>().code).toBe('no_fields_to_update');
  });
});
