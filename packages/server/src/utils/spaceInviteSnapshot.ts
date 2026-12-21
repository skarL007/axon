import { AVATAR_COLORS, type AvatarColor } from '@backspace/shared';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { config } from '../config.js';
import { safeFetch } from './ssrf.js';

const MAX_SNAPSHOT_BYTES = 64 * 1024; // 64 KiB

export interface SpaceInviteSnapshot {
  spaceId: string;
  spaceName: string;
  description: string | null;
  icon: string | null;
  avatarColor: AvatarColor | null;
  memberCount: number;
  instanceName: string;
  allowGuestJoin: boolean;
}

function sanitizeSnapshotIcon(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      return null;
    }
    return null;
  }
  if (trimmed.startsWith('/api/uploads/')) {
    const rest = trimmed.slice('/api/uploads/'.length);
    if (rest.length > 0 && !rest.includes('/') && !rest.includes('\\') && !rest.includes('..')) {
      return trimmed;
    }
    return null;
  }
  if (!trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes('..') && !trimmed.includes(':')) {
    return trimmed;
  }
  return null;
}

async function readBoundedJson(res: Response): Promise<unknown> {
  const rawLen = res.headers?.get?.('content-length');
  if (rawLen) {
    const parsedLen = parseInt(rawLen, 10);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_SNAPSHOT_BYTES) {
      return null;
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_SNAPSHOT_BYTES) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const text = Buffer.concat(chunks.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
    return JSON.parse(text) as unknown;
  }

  if (typeof res.text === 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_SNAPSHOT_BYTES) return null;
    return JSON.parse(text) as unknown;
  }

  return await res.json();
}

/**
 * Build a local invite snapshot directly from the DB. Used when the space
 * lives on this instance — avoids an HTTP roundtrip through our own domain
 * (which fails inside Docker due to NAT loopback) and is faster anyway.
 *
 * Returns the same shape as `fetchSpaceInviteSnapshot` so callers don't
 * branch downstream of the snapshot lookup.
 */
export function getLocalInviteSnapshot(inviteCode: string): SpaceInviteSnapshot | null {
  const db = getDb();
  const space = db.select().from(schema.spaces)
    .where(eq(schema.spaces.inviteCode, inviteCode)).get();
  if (!space) return null;

  const memberCount = db.select().from(schema.spaceMembers)
    .where(eq(schema.spaceMembers.spaceId, space.id)).all().length;

  const settings = db.select().from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, 1)).get();
  const instanceName = settings?.instanceName ?? 'Axon';
  const registrationOpen = settings?.registrationOpen !== null && settings?.registrationOpen !== undefined
    ? settings.registrationOpen === 1
    : config.registrationOpen;

  return {
    spaceId: space.id,
    spaceName: space.name,
    description: space.description ?? null,
    icon: space.icon ?? null,
    avatarColor: (space.avatarColor as AvatarColor | null) ?? null,
    memberCount,
    instanceName,
    allowGuestJoin: registrationOpen && space.allowGuestJoin === 1 && space.visibility !== 'request',
  };
}

/**
 * Fetch a space invite preview from a (possibly remote) instance.
 * Returns null on 4xx, network error, or timeout — caller should treat as
 * "invite no longer valid".
 *
 * Uses a 5s default timeout and a 64 KiB body cap so a slow/hostile Z cannot
 * stall or OOM the caller-instance request.
 */
export async function fetchSpaceInviteSnapshot(
  spaceInstanceOrigin: string,
  inviteCode: string,
  timeoutMs = 5000,
): Promise<SpaceInviteSnapshot | null> {
  let canonicalOrigin: string;
  try {
    const parsedOrigin = new URL(spaceInstanceOrigin);
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
      return null;
    }
    canonicalOrigin = parsedOrigin.origin;
  } catch {
    return null;
  }

  const url = `${canonicalOrigin}/api/spaces/invite/${encodeURIComponent(inviteCode)}/preview`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await safeFetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const raw = await readBoundedJson(res);
    if (!raw || typeof raw !== 'object') return null;
    const data = raw as Partial<SpaceInviteSnapshot>;
    const spaceId = typeof data.spaceId === 'string' ? data.spaceId.trim().slice(0, 128) : '';
    const spaceName = typeof data.spaceName === 'string' ? data.spaceName.trim().slice(0, 100) : '';
    if (!spaceId || !spaceName) return null;

    const description = typeof data.description === 'string'
      ? (data.description.trim().slice(0, 200) || null)
      : null;
    const instanceName = typeof data.instanceName === 'string' && data.instanceName.trim().length > 0
      ? data.instanceName.trim().slice(0, 100)
      : 'Axon';
    const avatarColor = typeof data.avatarColor === 'string' && (AVATAR_COLORS as readonly string[]).includes(data.avatarColor)
      ? (data.avatarColor as AvatarColor)
      : null;
    const memberCount = typeof data.memberCount === 'number' && Number.isFinite(data.memberCount)
      ? Math.max(0, Math.floor(data.memberCount))
      : 0;

    return {
      spaceId,
      spaceName,
      description,
      icon: sanitizeSnapshotIcon(data.icon),
      avatarColor,
      memberCount,
      instanceName,
      allowGuestJoin: data.allowGuestJoin === true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
