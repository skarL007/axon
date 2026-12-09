import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  AvatarColor,
  ServerEvent,
  SpaceEvent,
  SpaceEventCreator,
  SpaceEventRsvpCounts,
  SpaceEventRsvpStatus,
} from '@backspace/shared';
import { SPACE_EVENT_OPEN_ENDED_LIVE_MS, SPACE_EVENT_RSVP_STATUSES, spaceEventEffectiveEnd } from '@backspace/shared/src/constants.js';
import { getDb, schema } from '../db/index.js';
import { computePermissions, hasPermission, isMember, PermissionBits } from './permissions.js';

/**
 * Data access and audience rules for scheduled sessions (space events). The
 * routes in `routes/spaceEvents.ts` and the reminder scheduler in
 * `utils/spaceEventReminders.ts` both go through here, so "who can see a
 * session", "who counts as an answer" and "who may manage it" have one
 * definition. See docs/systems/spaces.md, "Scheduled sessions".
 *
 * Every user id here is an id on this instance: the session lives on its
 * space's instance, and a federated member acts here as their replicated row.
 */

export type SpaceEventRow = typeof schema.spaceEvents.$inferSelect;

/** Something that can push a server event to one user's connections. */
export interface SpaceEventSink {
  sendToUser(userId: string, event: ServerEvent): void;
  getUserSpaceEntries(): IterableIterator<[string, Set<string>]>;
}

export function isSpaceEventRsvpStatus(value: unknown): value is SpaceEventRsvpStatus {
  return typeof value === 'string' && (SPACE_EVENT_RSVP_STATUSES as readonly string[]).includes(value);
}

export function getSpaceEventRow(eventId: string): SpaceEventRow | undefined {
  return getDb().select().from(schema.spaceEvents).where(eq(schema.spaceEvents.id, eventId)).get();
}

/** Over: past its `endsAt`, or past the open-ended live window without one. */
export function isSpaceEventOver(row: Pick<SpaceEventRow, 'startsAt' | 'endsAt'>, now: number): boolean {
  return spaceEventEffectiveEnd(row) <= now;
}

/**
 * A member who can view the session's voice channel can see the session and
 * answer it. Not being a member is checked separately because an instance
 * admin's `computePermissions` is every bit in every space, joined or not.
 */
export function canViewSpaceEvent(userId: string, row: Pick<SpaceEventRow, 'spaceId' | 'channelId'>): boolean {
  if (!isMember(row.spaceId, userId)) return false;
  return (computePermissions(userId, row.spaceId, row.channelId) & PermissionBits.VIEW_CHANNEL) !== 0n;
}

/**
 * Editing and cancelling: the creator, as long as they are still a member, or
 * anyone holding MANAGE_EVENTS on the session's channel (overrides applied;
 * the owner, instance admins and ADMINISTRATOR holders always do).
 */
export function canManageSpaceEvent(userId: string, row: Pick<SpaceEventRow, 'spaceId' | 'channelId' | 'createdBy'>): boolean {
  if (row.createdBy === userId && isMember(row.spaceId, userId)) return true;
  return hasPermission(userId, row.spaceId, PermissionBits.MANAGE_EVENTS, row.channelId);
}

function emptyCounts(): SpaceEventRsvpCounts {
  return { going: 0, maybe: 0, declined: 0 };
}

/**
 * RSVP counts for several sessions of one space. Only answers from current
 * members count: leaving, being kicked or banned removes a member's answers
 * from every count without each of those paths having to clean them up.
 */
export function getRsvpCountsForEvents(spaceId: string, eventIds: string[]): Map<string, SpaceEventRsvpCounts> {
  const result = new Map<string, SpaceEventRsvpCounts>();
  for (const id of eventIds) result.set(id, emptyCounts());
  if (eventIds.length === 0) return result;
  const rows = getDb()
    .select({
      eventId: schema.spaceEventRsvps.eventId,
      status: schema.spaceEventRsvps.status,
      n: sql<number>`count(*)`,
    })
    .from(schema.spaceEventRsvps)
    .innerJoin(schema.spaceMembers, and(
      eq(schema.spaceMembers.userId, schema.spaceEventRsvps.userId),
      eq(schema.spaceMembers.spaceId, spaceId),
    ))
    .where(inArray(schema.spaceEventRsvps.eventId, eventIds))
    .groupBy(schema.spaceEventRsvps.eventId, schema.spaceEventRsvps.status)
    .all();
  for (const row of rows) {
    const counts = result.get(row.eventId);
    if (counts && isSpaceEventRsvpStatus(row.status)) counts[row.status] = Number(row.n);
  }
  return result;
}

export function getRsvpCounts(row: Pick<SpaceEventRow, 'id' | 'spaceId'>): SpaceEventRsvpCounts {
  return getRsvpCountsForEvents(row.spaceId, [row.id]).get(row.id) ?? emptyCounts();
}

/** The viewer's answers to several sessions, keyed by event id. */
export function getMyRsvps(userId: string, eventIds: string[]): Map<string, SpaceEventRsvpStatus> {
  const result = new Map<string, SpaceEventRsvpStatus>();
  if (eventIds.length === 0) return result;
  const rows = getDb()
    .select({ eventId: schema.spaceEventRsvps.eventId, status: schema.spaceEventRsvps.status })
    .from(schema.spaceEventRsvps)
    .where(and(eq(schema.spaceEventRsvps.userId, userId), inArray(schema.spaceEventRsvps.eventId, eventIds)))
    .all();
  for (const row of rows) {
    if (isSpaceEventRsvpStatus(row.status)) result.set(row.eventId, row.status);
  }
  return result;
}

export function getMyRsvp(userId: string, eventId: string): SpaceEventRsvpStatus | null {
  return getMyRsvps(userId, [eventId]).get(eventId) ?? null;
}

/** Insert or replace one member's answer: one row per (event, user), always. */
export function upsertRsvp(eventId: string, userId: string, status: SpaceEventRsvpStatus, now: number): void {
  getDb()
    .insert(schema.spaceEventRsvps)
    .values({ eventId, userId, status, updatedAt: now })
    .onConflictDoUpdate({
      target: [schema.spaceEventRsvps.eventId, schema.spaceEventRsvps.userId],
      set: { status, updatedAt: now },
    })
    .run();
}

export function deleteRsvp(eventId: string, userId: string): void {
  getDb()
    .delete(schema.spaceEventRsvps)
    .where(and(eq(schema.spaceEventRsvps.eventId, eventId), eq(schema.spaceEventRsvps.userId, userId)))
    .run();
}

function getCreators(userIds: string[]): Map<string, SpaceEventCreator> {
  const result = new Map<string, SpaceEventCreator>();
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return result;
  const rows = getDb()
    .select({
      id: schema.users.id,
      username: schema.users.username,
      displayName: schema.users.displayName,
      avatar: schema.users.avatar,
      avatarColor: schema.users.avatarColor,
      homeUserId: schema.users.homeUserId,
      homeInstance: schema.users.homeInstance,
    })
    .from(schema.users)
    .where(inArray(schema.users.id, unique))
    .all();
  for (const row of rows) {
    result.set(row.id, { ...row, avatarColor: (row.avatarColor as AvatarColor | null) ?? null });
  }
  return result;
}

interface ViewContext {
  counts: SpaceEventRsvpCounts;
  myRsvp: SpaceEventRsvpStatus | null;
  creator: SpaceEventCreator | null;
}

function toView(row: SpaceEventRow, viewerId: string, context: ViewContext): SpaceEvent {
  return {
    id: row.id,
    spaceId: row.spaceId,
    channelId: row.channelId,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt,
    endsAt: row.endsAt ?? null,
    createdBy: row.createdBy,
    creator: context.creator,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    cancelledAt: row.cancelledAt ?? null,
    rsvpCounts: context.counts,
    myRsvp: context.myRsvp,
    canManage: canManageSpaceEvent(viewerId, row),
  };
}

/** One session as `viewerId` sees it. */
export function buildSpaceEventView(row: SpaceEventRow, viewerId: string): SpaceEvent {
  return toView(row, viewerId, {
    counts: getRsvpCounts(row),
    myRsvp: getMyRsvp(viewerId, row.id),
    creator: getCreators([row.createdBy]).get(row.createdBy) ?? null,
  });
}

/**
 * The sessions of a space that have not ended and were not cancelled, soonest
 * first, limited to those whose channel `viewerId` can view.
 */
export function listUpcomingSpaceEvents(spaceId: string, viewerId: string, now: number, limit = 100): SpaceEvent[] {
  const rows = getDb()
    .select()
    .from(schema.spaceEvents)
    .where(and(
      eq(schema.spaceEvents.spaceId, spaceId),
      isNull(schema.spaceEvents.cancelledAt),
      sql`coalesce(${schema.spaceEvents.endsAt}, ${schema.spaceEvents.startsAt} + ${SPACE_EVENT_OPEN_ENDED_LIVE_MS}) > ${now}`,
    ))
    .orderBy(schema.spaceEvents.startsAt, schema.spaceEvents.id)
    .all();

  const viewable = new Map<string, boolean>();
  const visible: SpaceEventRow[] = [];
  for (const row of rows) {
    let canView = viewable.get(row.channelId);
    if (canView === undefined) {
      canView = (computePermissions(viewerId, spaceId, row.channelId) & PermissionBits.VIEW_CHANNEL) !== 0n;
      viewable.set(row.channelId, canView);
    }
    if (canView) visible.push(row);
    if (visible.length >= limit) break;
  }

  const ids = visible.map((r) => r.id);
  const counts = getRsvpCountsForEvents(spaceId, ids);
  const mine = getMyRsvps(viewerId, ids);
  const creators = getCreators(visible.map((r) => r.createdBy));
  return visible.map((row) => toView(row, viewerId, {
    counts: counts.get(row.id) ?? emptyCounts(),
    myRsvp: mine.get(row.id) ?? null,
    creator: creators.get(row.createdBy) ?? null,
  }));
}

/**
 * The connected members who can view the session's channel: the audience of
 * every session event, the same one `sendToChannel` reaches (permissions.md,
 * "Broadcast audience"). Collected per user because created/updated payloads
 * carry per-viewer fields.
 */
function eventAudience(sink: SpaceEventSink, row: Pick<SpaceEventRow, 'spaceId' | 'channelId'>): string[] {
  const audience: string[] = [];
  for (const [userId, spaceIds] of sink.getUserSpaceEntries()) {
    if (!spaceIds.has(row.spaceId)) continue;
    if ((computePermissions(userId, row.spaceId, row.channelId) & PermissionBits.VIEW_CHANNEL) === 0n) continue;
    audience.push(userId);
  }
  return audience;
}

/** `space_event_created` / `space_event_updated`, each recipient getting their own view. */
export function broadcastSpaceEventView(
  sink: SpaceEventSink,
  row: SpaceEventRow,
  type: 'space_event_created' | 'space_event_updated',
): void {
  const audience = eventAudience(sink, row);
  if (audience.length === 0) return;
  const counts = getRsvpCounts(row);
  const creator = getCreators([row.createdBy]).get(row.createdBy) ?? null;
  const mine = new Map<string, SpaceEventRsvpStatus>();
  for (const r of getDb()
    .select({ userId: schema.spaceEventRsvps.userId, status: schema.spaceEventRsvps.status })
    .from(schema.spaceEventRsvps)
    .where(eq(schema.spaceEventRsvps.eventId, row.id))
    .all()) {
    if (isSpaceEventRsvpStatus(r.status)) mine.set(r.userId, r.status);
  }
  for (const userId of audience) {
    sink.sendToUser(userId, {
      type,
      spaceId: row.spaceId,
      event: toView(row, userId, { counts, myRsvp: mine.get(userId) ?? null, creator }),
    });
  }
}

/**
 * `space_event_updated` when the session moved to another channel: members who
 * could see the old channel but cannot see the new one get it as cancelled
 * for them, so the session leaves their list rather than lingering.
 */
export function broadcastSpaceEventMove(sink: SpaceEventSink, row: SpaceEventRow, previousChannelId: string): void {
  broadcastSpaceEventView(sink, row, 'space_event_updated');
  const nowVisible = new Set(eventAudience(sink, row));
  for (const userId of eventAudience(sink, { spaceId: row.spaceId, channelId: previousChannelId })) {
    if (nowVisible.has(userId)) continue;
    sink.sendToUser(userId, {
      type: 'space_event_cancelled',
      spaceId: row.spaceId,
      eventId: row.id,
      channelId: previousChannelId,
    });
  }
}

export function broadcastSpaceEventCancelled(sink: SpaceEventSink, row: SpaceEventRow): void {
  const event: ServerEvent = {
    type: 'space_event_cancelled',
    spaceId: row.spaceId,
    eventId: row.id,
    channelId: row.channelId,
  };
  for (const userId of eventAudience(sink, row)) sink.sendToUser(userId, event);
}

/**
 * `space_event_rsvp_updated`: the new counts to everyone who can see the
 * session, plus `myRsvp` to the member who answered (their other tabs).
 */
export function broadcastSpaceEventRsvp(
  sink: SpaceEventSink,
  row: SpaceEventRow,
  actorId: string,
  myRsvp: SpaceEventRsvpStatus | null,
): SpaceEventRsvpCounts {
  const rsvpCounts = getRsvpCounts(row);
  for (const userId of eventAudience(sink, row)) {
    sink.sendToUser(userId, {
      type: 'space_event_rsvp_updated',
      spaceId: row.spaceId,
      eventId: row.id,
      rsvpCounts,
      ...(userId === actorId ? { myRsvp } : {}),
    });
  }
  return rsvpCounts;
}

/**
 * The members a reminder goes to: answered going or maybe, still a member, and
 * still able to view the session's channel.
 */
export function getReminderRecipients(row: Pick<SpaceEventRow, 'id' | 'spaceId' | 'channelId'>): string[] {
  const rows = getDb()
    .select({ userId: schema.spaceEventRsvps.userId })
    .from(schema.spaceEventRsvps)
    .innerJoin(schema.spaceMembers, and(
      eq(schema.spaceMembers.userId, schema.spaceEventRsvps.userId),
      eq(schema.spaceMembers.spaceId, row.spaceId),
    ))
    .where(and(
      eq(schema.spaceEventRsvps.eventId, row.id),
      inArray(schema.spaceEventRsvps.status, ['going', 'maybe']),
    ))
    .all();
  return rows
    .map((r) => r.userId)
    .filter((userId) => (computePermissions(userId, row.spaceId, row.channelId) & PermissionBits.VIEW_CHANNEL) !== 0n);
}
