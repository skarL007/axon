import { createUploadMeter } from '../utils/uploadMeter.js';
import type { FastifyInstance } from 'fastify';
import crypto from 'crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq, or, and, ne, sql, isNull, isNotNull, gte, lte, asc, desc } from 'drizzle-orm';
import { authenticate, requireAdmin, hashPassword } from '../utils/auth.js';
import { getStorageStats, getOrphanedFiles, cleanupStorage, cleanupOldMedia, cleanupStaleTusSessions } from '../utils/storageJanitor.js';
import { getDb, getRawDb, schema } from '../db/index.js';
import { config } from '../config.js';
import { createSnapshot, listSnapshots, pruneSnapshots } from '../utils/backup.js';
import { listInvites } from '../utils/inviteService.js';
import { connectionManager } from '../ws/handler.js';
import { tombstoneUser, collectDeletionBroadcastTargets, collectProfileBroadcastTargetIds } from '../utils/userDeletion.js';
import { queueLocalProfileRelay } from '../utils/profileRelay.js';
import { serializeBadges } from '../utils/profileBadges.js';
import { deleteUploadFileIfUnreferenced } from '../utils/fileCleanup.js';
import { likeContainsEscaped } from '../utils/sqlLike.js';
import { sanitizeUser } from '../utils/sanitize.js';
import { sendError, ERROR_MESSAGES } from '../utils/httpErrors.js';
import type {
  AdminBackupSnapshotInfo,
  AdminCreateBackupResponse,
  AdminServerPanelSnapshot,
  AdminUser,
  AdminUserListResponse,
  AdminResetPasswordResponse,
  AdminSetUserBadgesRequest,
} from '@backspace/shared';
import { GRANTABLE_BADGES, MAX_GRANTED_BADGES, isGrantableBadgeId, normalizeGrantedBadges, ownsChosenStatus } from '@backspace/shared';

const BACKUP_FILENAME_RE = /^backspace-[A-Za-z0-9T]+(?:-\d{3})?-(?:manual|scheduled|pre-migration)\.db$/;

let lastCpuUsage: NodeJS.CpuUsage | null = null;
let lastCpuSampleMs = 0;

function readCgroupMemory(): { total: number; used: number } | null {
  if (process.platform !== 'linux') return null;
  try {
    // cgroup v2
    const maxRaw = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
    const curRaw = fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim();
    const cur = Number(curRaw);
    if (maxRaw !== 'max') {
      const max = Number(maxRaw);
      if (Number.isFinite(max) && max > 0 && max < os.totalmem() * 1.1 && Number.isFinite(cur) && cur >= 0) {
        return { total: max, used: Math.min(cur, max) };
      }
    }
  } catch {
    // Fallback to cgroup v1 or os.totalmem()
  }
  try {
    const limRaw = fs.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim();
    const useRaw = fs.readFileSync('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8').trim();
    const lim = Number(limRaw);
    const use = Number(useRaw);
    if (Number.isFinite(lim) && lim > 0 && lim < os.totalmem() * 1.1 && Number.isFinite(use) && use >= 0) {
      return { total: lim, used: Math.min(use, lim) };
    }
  } catch {
    // Fallback to host memory
  }
  return null;
}

function readMemoryMetrics(): {
  processRssBytes: number;
  processHeapUsedBytes: number;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
  memoryPercent: number;
} {
  const mem = process.memoryUsage();
  const cgroup = readCgroupMemory();
  const total = cgroup ? cgroup.total : os.totalmem();
  const used = cgroup ? cgroup.used : Math.max(0, total - os.freemem());
  const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 1000) / 10)) : 0;
  return {
    processRssBytes: mem.rss,
    processHeapUsedBytes: mem.heapUsed,
    memoryTotalBytes: total,
    memoryUsedBytes: used,
    memoryPercent: pct,
  };
}

function readCpuMetrics(): { cpuCores: number; loadAvg1m: number; cpuPercent: number } {
  const cpuCores = Math.max(1, os.availableParallelism());
  const loadAvg1m = Math.round((os.loadavg()[0] ?? 0) * 100) / 100;
  const now = Date.now();
  let procPct = 0;
  if (lastCpuUsage && now > lastCpuSampleMs) {
    const delta = process.cpuUsage(lastCpuUsage);
    const elapsedUs = (now - lastCpuSampleMs) * 1000;
    procPct = ((delta.user + delta.system) / (elapsedUs * cpuCores)) * 100;
  }
  lastCpuUsage = process.cpuUsage();
  lastCpuSampleMs = now;
  // Host load includes neighbours. The process reading uses our own CPU budget.
  const cpuPercent = Math.min(100, Math.max(0, Math.round(procPct * 10) / 10));
  return { cpuCores, loadAvg1m, cpuPercent };
}

function readDiskStats(targetDir: string): {
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  diskUsedPercent: number | null;
} {
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(targetDir);
      const total = Number(st.blocks) * Number(st.bsize);
      const free = Number(st.bavail) * Number(st.bsize);
      if (Number.isFinite(total) && total > 0 && Number.isFinite(free) && free >= 0) {
        const usedPct = Math.min(100, Math.max(0, Math.round(((total - free) / total) * 1000) / 10));
        return { diskTotalBytes: total, diskFreeBytes: free, diskUsedPercent: usedPct };
      }
    }
  } catch {
    // statfs unavailable on this filesystem
  }
  return { diskTotalBytes: null, diskFreeBytes: null, diskUsedPercent: null };
}

function readDbSizeBytes(): number {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      const st = fs.statSync(`${config.dbPath}${suffix}`);
      if (st.isFile()) total += st.size;
    } catch {
      // file absent
    }
  }
  return total;
}

function formatBackupsList(): AdminBackupSnapshotInfo[] {
  try {
    return listSnapshots().slice(0, 20).map((s) => ({
      filename: path.basename(s.path),
      reason: s.reason,
      bytes: s.bytes,
      createdAt: Math.round(s.mtimeMs),
    }));
  } catch {
    return [];
  }
}

function toAdminUser(row: typeof schema.users.$inferSelect): AdminUser {
  const badgesGrantable = ownsChosenStatus(row) && row.isDeleted !== 1;
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    avatar: row.avatar,
    avatarColor: row.avatarColor,
    status: row.status ?? 'offline',
    isAdmin: row.isAdmin === 1,
    isGuest: row.isGuest === 1,
    isDeleted: row.isDeleted === 1,
    homeInstance: row.homeInstance,
    createdAt: row.createdAt,
    grantedBadges: badgesGrantable ? normalizeGrantedBadges(row.badges) : [],
    badgesGrantable,
  };
}

/**
 * Tell everyone who can see this account that its profile changed (derived or
 * granted badges), and relay the new profile to peers. Bumps
 * `profileUpdatedAt`, which receivers use to order profile updates.
 */
function publishProfileChange(userId: string): typeof schema.users.$inferSelect | undefined {
  const db = getDb();
  db.update(schema.users).set({ profileUpdatedAt: Date.now() }).where(eq(schema.users.id, userId)).run();
  const row = db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!row) return undefined;
  const targets = collectProfileBroadcastTargetIds(userId);
  targets.add(userId);
  for (const uid of targets) {
    connectionManager.sendToUser(uid, { type: 'user_updated', user: sanitizeUser(row, uid === userId) });
  }
  queueLocalProfileRelay(row);
  return row;
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // ─── Integrated Server Owner Panel (works on VPS, Docker, and portable) ───

  // Share one non-blocking scan across dashboards. The janitor's full orphan
  // analysis stays behind the dedicated storage endpoint.
  const uploadTotals = createUploadMeter(config.uploadDir);

  // GET /api/admin/server-panel — live server telemetry, activity, services & backups
  app.get('/api/admin/server-panel', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const db = getDb();
      const settingsRow = db.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.id, 1)).get();

      const totalUsersRow = db.select({ count: sql<number>`count(*)` })
        .from(schema.users)
        .where(eq(schema.users.isDeleted, 0))
        .get();
      const adminUsersRow = db.select({ count: sql<number>`count(*)` })
        .from(schema.users)
        .where(and(eq(schema.users.isDeleted, 0), eq(schema.users.isAdmin, 1)))
        .get();
      const guestUsersRow = db.select({ count: sql<number>`count(*)` })
        .from(schema.users)
        .where(and(eq(schema.users.isDeleted, 0), eq(schema.users.isGuest, 1)))
        .get();
      const totalSpacesRow = db.select({ count: sql<number>`count(*)` }).from(schema.spaces).get();
      const totalMessagesRow = db.select({ count: sql<number>`count(*)` }).from(schema.messages).get();

      const activeInvitesList = listInvites('active');
      const guestInvitesCount = activeInvitesList.filter((i) => i.allowGuest === true).length;

      const rooms = connectionManager.getAllRooms();
      const voiceParticipants = new Set<string>();
      let occupiedRooms = 0;
      for (const room of rooms.values()) {
        if (room.participants.size > 0) {
          occupiedRooms++;
          for (const uid of room.participants) {
            voiceParticipants.add(uid);
          }
        }
      }

      const mem = readMemoryMetrics();
      const cpu = readCpuMetrics();
      const disk = readDiskStats(path.dirname(config.dbPath));
      const storage = await uploadTotals();
      const livekitConfigured = Boolean(config.livekit.url && config.livekit.apiKey && config.livekit.apiSecret);

      const snapshot: AdminServerPanelSnapshot = {
        status: 'online',
        version: config.version,
        commit: config.commit,
        instanceName: settingsRow?.instanceName ?? 'Axon',
        publicOrigin: config.publicOrigin ?? (config.domain ? `https://${config.domain}` : null),
        domain: config.domain ?? null,
        uptimeSeconds: Math.floor(process.uptime()),
        nodeVersion: process.version,
        platform: `${process.platform}/${process.arch}`,
        resources: {
          ...mem,
          ...cpu,
          ...disk,
          dbBytes: readDbSizeBytes(),
          uploadsBytes: storage.totalSize,
          uploadFileCount: storage.totalFiles,
        },
        activity: {
          totalUsers: totalUsersRow?.count ?? 0,
          adminUsers: adminUsersRow?.count ?? 0,
          guestUsers: guestUsersRow?.count ?? 0,
          onlineUsers: connectionManager.getAllOnlineUserIds().length,
          activeVoiceUsers: voiceParticipants.size,
          activeVoiceRooms: occupiedRooms,
          totalSpaces: totalSpacesRow?.count ?? 0,
          totalMessages: totalMessagesRow?.count ?? 0,
          activeInvites: activeInvitesList.length,
          guestInvites: guestInvitesCount,
        },
        services: {
          api: 'ok',
          database: 'ok',
          livekit: livekitConfigured ? 'ok' : 'unconfigured',
          livekitUrl: livekitConfigured ? (config.livekit.url ?? null) : null,
          storage: 'ok',
          backupsEnabled: !config.backup.disabled,
        },
        registrationOpen:
          settingsRow?.registrationOpen !== null && settingsRow?.registrationOpen !== undefined
            ? settingsRow.registrationOpen === 1
            : config.registrationOpen,
        backups: formatBackupsList(),
      };

      return reply.code(200).send(snapshot);
    } catch (err: unknown) {
      request.log.error({ err }, 'Failed to build admin server panel snapshot');
      return reply.code(500).send({ error: 'Failed to load server panel', statusCode: 500 });
    }
  });

  // POST /api/admin/backups — create a WAL-safe manual SQLite backup snapshot
  app.post('/api/admin/backups', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const filePath = createSnapshot(getRawDb(), 'manual');
      pruneSnapshots();
      const st = fs.statSync(filePath);
      const backup: AdminBackupSnapshotInfo = {
        filename: path.basename(filePath),
        reason: 'manual',
        bytes: st.size,
        createdAt: Math.round(st.mtimeMs),
      };
      const payload: AdminCreateBackupResponse = {
        backup,
        backups: formatBackupsList(),
      };
      return reply.code(201).send(payload);
    } catch (err: unknown) {
      request.log.error({ err }, 'Failed to create manual backup snapshot');
      return reply.code(500).send({ error: 'Failed to create backup', statusCode: 500 });
    }
  });

  // GET /api/admin/backups/:filename — stream a verified SQLite backup snapshot
  app.get<{ Params: { filename: string } }>(
    '/api/admin/backups/:filename',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { filename } = request.params;
      if (!BACKUP_FILENAME_RE.test(filename)) {
        return reply.code(400).send({ error: 'Invalid backup filename', statusCode: 400 });
      }
      const backupDir = path.resolve(config.backup.dir);
      const resolved = path.resolve(backupDir, filename);
      if (path.dirname(resolved) !== backupDir || !fs.existsSync(resolved)) {
        return reply.code(404).send({ error: 'Backup not found', statusCode: 404 });
      }
      const st = fs.statSync(resolved);
      if (!st.isFile()) {
        return reply.code(404).send({ error: 'Backup not found', statusCode: 404 });
      }
      reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .header('Content-Length', String(st.size))
        .header('Cache-Control', 'no-store')
        .header('X-Content-Type-Options', 'nosniff');
      return reply.send(fs.createReadStream(resolved));
    },
  );

  // ─── Storage Management ──────────────────────────────────────────────────

  // GET /api/admin/storage/stats — storage overview
  app.get('/api/admin/storage/stats', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const stats = getStorageStats();
      return reply.code(200).send(stats);
    } catch (err: unknown) {
      request.log.error({ err }, 'Failed to compute storage stats');
      return sendError(reply, 500, 'storage_stats_failed', { reason: 'internal error' });
    }
  });

  // GET /api/admin/storage/orphans — list orphaned files
  app.get('/api/admin/storage/orphans', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const orphans = getOrphanedFiles();
      return reply.code(200).send({ orphans });
    } catch (err: unknown) {
      request.log.error({ err }, 'Failed to list orphaned files');
      return sendError(reply, 500, 'storage_orphans_failed', { reason: 'internal error' });
    }
  });

  // POST /api/admin/storage/cleanup — delete orphaned files
  app.post<{ Body: { dryRun?: boolean } }>('/api/admin/storage/cleanup', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const dryRun = request.body?.dryRun ?? false;
      const result = cleanupStorage(dryRun);
      return reply.code(200).send(result);
    } catch (err: unknown) {
      request.log.error({ err }, 'Storage cleanup failed');
      return sendError(reply, 500, 'storage_cleanup_failed', { reason: 'internal error' });
    }
  });

  // POST /api/admin/storage/cleanup-media — delete chat media older than N days
  app.post<{ Body: { maxAgeDays: number; dryRun?: boolean } }>('/api/admin/storage/cleanup-media', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const maxAgeDays = Number(request.body?.maxAgeDays);
      if (isNaN(maxAgeDays) || maxAgeDays < 1) {
        return sendError(reply, 400, 'cleanup_age_invalid', { field: 'maxAgeDays' });
      }
      const dryRun = request.body?.dryRun ?? false;
      const result = cleanupOldMedia(maxAgeDays, dryRun);
      return reply.code(200).send(result);
    } catch (err: unknown) {
      request.log.error({ err }, 'Media cleanup failed');
      return sendError(reply, 500, 'media_cleanup_failed', { reason: 'internal error' });
    }
  });

  // POST /api/admin/storage/cleanup-tus — admin-driven sweep of stale tus
  // upload sessions. Defaults: maxAgeHours=1 (matches the staleTusSessions
  // display threshold), dryRun=false. Per-file unlink errors are surfaced via
  // CleanupResult.errors. No DB rows touched — `.tus/` is filesystem-only.
  app.post<{ Body: { maxAgeHours?: number; dryRun?: boolean } }>('/api/admin/storage/cleanup-tus', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    try {
      const rawAge = request.body?.maxAgeHours;
      const maxAgeHours = rawAge === undefined ? 1 : Number(rawAge);
      if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
        return sendError(reply, 400, 'cleanup_age_invalid', { field: 'maxAgeHours' });
      }
      const dryRun = request.body?.dryRun ?? false;
      const thresholdMs = maxAgeHours * 60 * 60 * 1000;
      const result = cleanupStaleTusSessions(thresholdMs, dryRun);
      return reply.code(200).send({
        dryRun,
        deletedFiles: result.deletedFiles,
        freedBytes: result.freedBytes,
        deletedAttachmentRecords: 0,
        errors: result.errors,
      });
    } catch (err: unknown) {
      request.log.error({ err }, 'Stale tus cleanup failed');
      return sendError(reply, 500, 'upload_session_cleanup_failed', { reason: 'internal error' });
    }
  });

  // ─── User Management ────────────────────────────────────────────────────

  // GET /api/admin/users — paginated user list with search
  app.get<{ Querystring: { q?: string; page?: string; pageSize?: string; showDeleted?: string; homeInstance?: string; role?: string; joinedAfter?: string; joinedBefore?: string; sort?: string } }>(
    '/api/admin/users',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const db = getDb();
      const q = request.query.q?.trim() || '';
      const page = Math.max(1, parseInt(request.query.page || '1', 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(request.query.pageSize || '50', 10) || 50));
      const showDeleted = request.query.showDeleted === 'true';

      const conditions = [];
      if (!showDeleted) {
        conditions.push(eq(schema.users.isDeleted, 0));
      }
      if (q) {
        conditions.push(or(
          likeContainsEscaped(schema.users.username, q),
          likeContainsEscaped(schema.users.displayName, q),
        )!);
      }

      // Instance filter
      const homeInstanceFilter = request.query.homeInstance;
      if (homeInstanceFilter === 'local') {
        conditions.push(isNull(schema.users.homeInstance));
      } else if (homeInstanceFilter) {
        conditions.push(eq(schema.users.homeInstance, homeInstanceFilter));
      }

      // Role filter
      const roleFilter = request.query.role;
      if (roleFilter === 'admin') {
        conditions.push(eq(schema.users.isAdmin, 1));
      } else if (roleFilter === 'non-admin') {
        conditions.push(eq(schema.users.isAdmin, 0));
      }

      // Date range filter
      const joinedAfter = request.query.joinedAfter;
      if (joinedAfter) {
        const ts = new Date(joinedAfter).getTime();
        if (!isNaN(ts)) conditions.push(gte(schema.users.createdAt, ts));
      }
      const joinedBefore = request.query.joinedBefore;
      if (joinedBefore) {
        const ts = new Date(joinedBefore + 'T23:59:59.999Z').getTime();
        if (!isNaN(ts)) conditions.push(lte(schema.users.createdAt, ts));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      // Dynamic sort
      const sortParam = request.query.sort || 'newest';
      let orderByClause;
      switch (sortParam) {
        case 'oldest': orderByClause = asc(schema.users.createdAt); break;
        case 'az': orderByClause = asc(schema.users.username); break;
        case 'za': orderByClause = desc(schema.users.username); break;
        default: orderByClause = desc(schema.users.createdAt); break;
      }

      const countResult = db.select({ count: sql<number>`count(*)` })
        .from(schema.users)
        .where(where)
        .get();
      const total = countResult?.count ?? 0;

      const rows = db.select()
        .from(schema.users)
        .where(where)
        .orderBy(orderByClause)
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all();

      const response: AdminUserListResponse = {
        users: rows.map(toAdminUser),
        total,
        page,
        pageSize,
      };

      return reply.code(200).send(response);
    },
  );

  // GET /api/admin/users/instances — distinct home instance domains
  app.get('/api/admin/users/instances', { preHandler: [authenticate, requireAdmin] }, async (_request, reply) => {
    const db = getDb();
    const rows = db.selectDistinct({ homeInstance: schema.users.homeInstance })
      .from(schema.users)
      .where(isNotNull(schema.users.homeInstance))
      .all();
    const instances = rows.map(r => r.homeInstance).filter(Boolean) as string[];
    return reply.code(200).send({ instances });
  });

  // PATCH /api/admin/users/:id/role — promote/demote admin
  app.patch<{ Params: { id: string }; Body: { isAdmin: boolean } }>(
    '/api/admin/users/:id/role',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id: targetId } = request.params;
      const { isAdmin } = request.body;

      if (typeof isAdmin !== 'boolean') {
        return sendError(reply, 400, 'field_not_boolean', { field: 'isAdmin' });
      }

      const db = getDb();
      const target = db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
      if (!target) {
        return sendError(reply, 404, 'user_not_found');
      }
      if (target.isDeleted === 1) {
        return sendError(reply, 400, 'deleted_user_role_change');
      }

      // Promote: block federated users and guest accounts
      if (isAdmin && target.homeInstance) {
        return sendError(reply, 403, 'federated_user_cannot_be_admin');
      }
      if (isAdmin && target.isGuest === 1) {
        return sendError(reply, 403, 'guest_not_allowed');
      }

      // Demote: prevent removing the last admin
      if (!isAdmin && target.isAdmin === 1) {
        const adminCount = db.select({ count: sql<number>`count(*)` })
          .from(schema.users)
          .where(and(eq(schema.users.isAdmin, 1), eq(schema.users.isDeleted, 0)))
          .get();
        if ((adminCount?.count ?? 0) <= 1) {
          return sendError(reply, 400, 'last_admin_cannot_be_demoted');
        }
      }

      db.update(schema.users)
        .set({ isAdmin: isAdmin ? 1 : 0 })
        .where(eq(schema.users.id, targetId))
        .run();

      // The instance_admin badge follows the role: everyone who can see the
      // account (and every peer) gets the new profile.
      const updated = publishProfileChange(targetId);
      if (!updated) return sendError(reply, 404, 'user_not_found');

      return reply.code(200).send(toAdminUser(updated));
    },
  );

  // PUT /api/admin/users/:id/badges — replace the badges granted to an account
  app.put<{ Params: { id: string }; Body: AdminSetUserBadgesRequest }>(
    '/api/admin/users/:id/badges',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id: targetId } = request.params;
      const raw = (request.body as Partial<AdminSetUserBadgesRequest> | null)?.badges;
      if (!Array.isArray(raw)) {
        return sendError(reply, 400, 'validation_failed', { field: 'badges', reason: 'must be an array of badge ids' });
      }
      // Bound the work before deduplicating: no honest request lists every id
      // more than a few times over.
      if (raw.length > GRANTABLE_BADGES.length * 4) {
        return sendError(reply, 400, 'badge_limit_exceeded', { max: MAX_GRANTED_BADGES });
      }
      for (const badge of raw) {
        if (!isGrantableBadgeId(badge)) {
          return sendError(reply, 400, 'badge_unknown', { id: typeof badge === 'string' ? badge.slice(0, 64) : String(badge).slice(0, 64) });
        }
      }
      const badges = normalizeGrantedBadges(raw);
      if (badges.length > MAX_GRANTED_BADGES) {
        return sendError(reply, 400, 'badge_limit_exceeded', { max: MAX_GRANTED_BADGES });
      }

      const db = getDb();
      const target = db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
      if (!target) return sendError(reply, 404, 'user_not_found');
      if (target.isDeleted === 1) return sendError(reply, 400, 'deleted_user_badge_change');
      // A replicated account shows the badges its home reports; granting here
      // would be overwritten by the next profile sync.
      if (!ownsChosenStatus(target)) return sendError(reply, 403, 'federated_user_badges_managed_by_home');

      const stored = serializeBadges(badges);
      if (stored === (target.badges ?? null)) {
        return reply.code(200).send(toAdminUser(target));
      }
      db.update(schema.users).set({ badges: stored }).where(eq(schema.users.id, targetId)).run();
      const updated = publishProfileChange(targetId);
      if (!updated) return sendError(reply, 404, 'user_not_found');
      return reply.code(200).send(toAdminUser(updated));
    },
  );

  // POST /api/admin/users/:id/reset-password — generate temporary password
  app.post<{ Params: { id: string } }>(
    '/api/admin/users/:id/reset-password',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id: targetId } = request.params;
      const db = getDb();

      const target = db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
      if (!target) {
        return sendError(reply, 404, 'user_not_found');
      }
      if (target.isDeleted === 1) {
        return sendError(reply, 400, 'deleted_user_password_reset');
      }
      if (target.homeInstance) {
        return sendError(reply, 400, 'federated_user_password_managed_by_home');
      }
      if (target.isGuest === 1) {
        return sendError(reply, 400, 'guest_not_allowed');
      }

      const temporaryPassword = crypto.randomBytes(12).toString('base64url');
      const hash = await hashPassword(temporaryPassword);

      const changedAt = Math.max(Date.now() + 1, (target.passwordChangedAt ?? 0) + 1);
      db.update(schema.users)
        .set({ passwordHash: hash, passwordChangedAt: changedAt })
        .where(eq(schema.users.id, targetId))
        .run();

      // Force re-auth by disconnecting all sessions
      connectionManager.forceDisconnectUser(targetId);

      const response: AdminResetPasswordResponse = { temporaryPassword };
      return reply.code(200).send(response);
    },
  );

  // DELETE /api/admin/users/:id — tombstone a user account
  app.delete<{ Params: { id: string } }>(
    '/api/admin/users/:id',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id: targetId } = request.params;
      const db = getDb();

      if (targetId === request.userId) {
        return sendError(reply, 400, 'admin_cannot_delete_self');
      }

      const target = db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
      if (!target) {
        return sendError(reply, 404, 'user_not_found');
      }
      if (target.isDeleted === 1) {
        return sendError(reply, 400, 'user_already_deleted');
      }

      // Check if user owns any spaces
      const ownedSpaces = db.select({ id: schema.spaces.id, name: schema.spaces.name })
        .from(schema.spaces)
        .where(eq(schema.spaces.ownerId, targetId))
        .all();
      if (ownedSpaces.length > 0) {
        // Carries the list of spaces on top of the shared error shape, so the
        // panel can name them; sendError has no slot for extra fields.
        return reply.code(400).send({
          error: ERROR_MESSAGES.user_owns_spaces,
          code: 'user_owns_spaces',
          statusCode: 400,
          ownedSpaces,
        });
      }

      // Collect broadcast targets BEFORE tombstone deletes DB rows
      const { memberSpaceIds, targetUserIds } = collectDeletionBroadcastTargets(targetId);

      const filesToDelete = tombstoneUser(targetId);
      for (const filename of filesToDelete) {
        deleteUploadFileIfUnreferenced(filename);
      }

      // Broadcast member_left to each space
      for (const spaceId of memberSpaceIds) {
        connectionManager.sendToSpace(spaceId, {
          type: 'member_left',
          spaceId,
          userId: targetId,
        });
      }

      // Broadcast user_updated with sanitized deleted user data
      const deletedRow = getDb().select().from(schema.users).where(eq(schema.users.id, targetId)).get();
      if (deletedRow) {
        const deletedUser = sanitizeUser(deletedRow);
        const userUpdatedEvent = { type: 'user_updated' as const, user: deletedUser };
        for (const uid of targetUserIds) {
          connectionManager.sendToUser(uid, userUpdatedEvent);
        }
      }

      connectionManager.forceDisconnectUser(targetId);

      return reply.code(200).send({ success: true });
    },
  );

  // Test-only: seed federation_peers row directly. STRICTLY registered only
  // when NODE_ENV='test' AND ENABLE_TEST_ROUTES='1'. Used by the two-instance
  // integration harness to wire up matching HMAC secrets between home and
  // remote without running the multi-step approval flow.
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_ROUTES === '1') {
    app.post<{ Body: { origin: string; hmacSecret: string; status?: string; instanceName?: string } }>(
      '/api/admin/test/seed-peer',
      async (request, reply) => {
        if (process.env.NODE_ENV !== 'test' || process.env.ENABLE_TEST_ROUTES !== '1') {
          return reply.code(404).send({ error: 'Not Found', statusCode: 404 });
        }
        const { origin, hmacSecret, status, instanceName } = request.body;
        if (typeof origin !== 'string' || !origin.startsWith('http')) {
          return reply.code(400).send({ error: 'origin must be an http(s) URL', statusCode: 400 });
        }
        if (typeof hmacSecret !== 'string' || hmacSecret.length < 32) {
          return reply.code(400).send({ error: 'hmacSecret must be a string ≥32 chars', statusCode: 400 });
        }
        const validStatuses = new Set(['active', 'pending', 'awaiting_approval', 'rejected', 'revoked', 'needs_attention', 'unreachable', 'accepted']);
        if (status !== undefined && !validStatuses.has(status)) {
          return reply.code(400).send({ error: `status must be one of ${[...validStatuses].join(', ')}`, statusCode: 400 });
        }
        const db = getDb();
        const id = crypto.randomUUID();
        db.insert(schema.federationPeers)
          .values({
            id,
            origin,
            instanceName: instanceName ?? null,
            hmacSecret,
            status: status ?? 'active',
            consecutiveFailures: 0,
            consecutiveAuthFailures: 0,
            lastSyncedAt: 0,
            nonceSupported: 1,
            autoRotateIntervalDays: 90,
            createdAt: Date.now(),
          })
          .onConflictDoUpdate({
            target: schema.federationPeers.origin,
            set: { hmacSecret, status: status ?? 'active', instanceName: instanceName ?? null },
          })
          .run();
        return reply.code(200).send({ ok: true, id });
      },
    );
  }
}
