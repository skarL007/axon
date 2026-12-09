import type { FastifyInstance, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import type {
  CreateSpaceEventRequest,
  SetSpaceEventRsvpRequest,
  SpaceEventRsvpResponse,
  UpdateSpaceEventRequest,
} from '@backspace/shared';
import type { ErrorCode, ErrorDetails } from '@backspace/shared/src/errors.js';
import {
  SPACE_EVENT_DESCRIPTION_MAX_LENGTH,
  SPACE_EVENT_MAX_LEAD_DAYS,
  SPACE_EVENT_MAX_LEAD_MS,
  SPACE_EVENT_TITLE_MAX_LENGTH,
  SPACE_EVENT_TITLE_MIN_LENGTH,
  normalizeSpaceEventDescription,
  normalizeSpaceEventTitle,
} from '@backspace/shared/src/constants.js';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { generateSnowflake } from '../utils/snowflake.js';
import { sendError } from '../utils/httpErrors.js';
import { hasPermission, isMember, PermissionBits } from '../utils/permissions.js';
import { connectionManager } from '../ws/handler.js';
import {
  broadcastSpaceEventCancelled,
  broadcastSpaceEventMove,
  broadcastSpaceEventRsvp,
  broadcastSpaceEventView,
  buildSpaceEventView,
  canManageSpaceEvent,
  canViewSpaceEvent,
  deleteRsvp,
  getSpaceEventRow,
  isSpaceEventOver,
  isSpaceEventRsvpStatus,
  listUpcomingSpaceEvents,
  upsertRsvp,
  type SpaceEventRow,
} from '../utils/spaceEvents.js';
import { initialReminderState, pokeSpaceEventReminders } from '../utils/spaceEventReminders.js';

/**
 * Scheduled sessions ("Agenda"): REST routes. A session belongs to its
 * space's instance; a federated member's client calls these on that instance
 * (client-federation.md, origin-aware routing), where they act as their
 * replicated row, so `request.userId` is always an id on this instance.
 * See docs/systems/api.md, "Scheduled sessions", and docs/systems/spaces.md.
 */

export interface ValidationFailure {
  status: 400;
  code: ErrorCode;
  details?: ErrorDetails;
}

export interface ParsedSpaceEventFields {
  channelId?: string;
  title?: string;
  description?: string;
  startsAt?: number;
  endsAt?: number | null;
}

type ParseResult = { ok: true; value: ParsedSpaceEventFields } | { ok: false; error: ValidationFailure };

function fail(code: ErrorCode, details?: ErrorDetails): ParseResult {
  return { ok: false, error: details ? { status: 400, code, details } : { status: 400, code } };
}

function isEpochMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Validate the fields of a create (`mode: 'create'`, every required field
 * present) or an update (`mode: 'update'`, only the fields sent). `existing`
 * is the stored session for an update: the end is checked against the start
 * the session will have after the write. Pure, so the rules are testable
 * without a server.
 */
export function parseSpaceEventFields(
  body: unknown,
  mode: 'create' | 'update',
  now: number,
  existing?: Pick<SpaceEventRow, 'startsAt' | 'endsAt'>,
): ParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('invalid_body');
  const input = body as Record<string, unknown>;
  const value: ParsedSpaceEventFields = {};

  if (input.channelId !== undefined || mode === 'create') {
    if (typeof input.channelId !== 'string' || input.channelId.length === 0) return fail('invalid_body');
    value.channelId = input.channelId;
  }

  if (input.title !== undefined || mode === 'create') {
    if (typeof input.title !== 'string') return fail('event_title_required');
    const title = normalizeSpaceEventTitle(input.title);
    if (title.length === 0) return fail('event_title_required');
    if (title.length < SPACE_EVENT_TITLE_MIN_LENGTH || title.length > SPACE_EVENT_TITLE_MAX_LENGTH) {
      return fail('event_title_length', { min: SPACE_EVENT_TITLE_MIN_LENGTH, max: SPACE_EVENT_TITLE_MAX_LENGTH });
    }
    value.title = title;
  }

  if (input.description !== undefined && input.description !== null) {
    if (typeof input.description !== 'string') return fail('invalid_body');
    const description = normalizeSpaceEventDescription(input.description);
    if (description.length > SPACE_EVENT_DESCRIPTION_MAX_LENGTH) {
      return fail('event_description_too_long', { max: SPACE_EVENT_DESCRIPTION_MAX_LENGTH });
    }
    value.description = description;
  } else if (input.description === null || mode === 'create') {
    value.description = '';
  }

  if (mode === 'update' && existing !== undefined && input.startsAt === existing.startsAt) {
    // Re-sending the stored start (an edit form submits every field) is not a
    // reschedule, so a session that is already live can still be edited.
  } else if (input.startsAt !== undefined || mode === 'create') {
    if (!isEpochMs(input.startsAt)) return fail('event_start_invalid');
    if (input.startsAt <= now) return fail('event_start_in_past');
    if (input.startsAt > now + SPACE_EVENT_MAX_LEAD_MS) return fail('event_start_too_far', { max: SPACE_EVENT_MAX_LEAD_DAYS });
    value.startsAt = input.startsAt;
  }

  if (input.endsAt !== undefined) {
    if (input.endsAt === null) {
      value.endsAt = null;
    } else if (!isEpochMs(input.endsAt)) {
      return fail('event_end_invalid');
    } else {
      value.endsAt = input.endsAt;
    }
  } else if (mode === 'create') {
    value.endsAt = null;
  }

  const startsAt = value.startsAt ?? existing?.startsAt;
  const endsAt = value.endsAt !== undefined ? value.endsAt : existing?.endsAt ?? null;
  if (startsAt !== undefined && endsAt !== null && endsAt <= startsAt) return fail('event_end_before_start');

  return { ok: true, value };
}

/**
 * The channel a session is put on must be a voice channel of the space. Sends
 * the refusal and returns false when it is not.
 */
function checkEventChannel(reply: FastifyReply, spaceId: string, channelId: string): boolean {
  const channel = getDb().select().from(schema.channels).where(eq(schema.channels.id, channelId)).get();
  if (!channel) {
    sendError(reply, 404, 'channel_not_found');
    return false;
  }
  if (channel.spaceId !== spaceId) {
    sendError(reply, 400, 'channel_not_in_space', { id: channelId });
    return false;
  }
  if (channel.type !== 'voice') {
    sendError(reply, 400, 'event_channel_not_voice');
    return false;
  }
  return true;
}

/**
 * Scheduling a session on a channel: MANAGE_EVENTS there (overrides applied)
 * and the channel visible. Used for create, and for moving a session to
 * another channel, where being its creator is not enough.
 */
function canScheduleOn(userId: string, spaceId: string, channelId: string): boolean {
  return canViewSpaceEvent(userId, { spaceId, channelId })
    && hasPermission(userId, spaceId, PermissionBits.MANAGE_EVENTS, channelId);
}

/** Load a session the caller can see, or send `event_not_found`. Invisible and missing look the same. */
function loadVisibleEvent(reply: FastifyReply, eventId: string, userId: string): SpaceEventRow | null {
  const row = getSpaceEventRow(eventId);
  if (!row || !canViewSpaceEvent(userId, row)) {
    sendError(reply, 404, 'event_not_found');
    return null;
  }
  return row;
}

export async function spaceEventRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/spaces/:id/events — upcoming and live sessions the caller can see
  app.get<{ Params: { id: string } }>('/api/spaces/:id/events', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const space = getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!space) return sendError(reply, 404, 'space_not_found');
    if (!isMember(id, request.userId)) return sendError(reply, 403, 'not_space_member');
    return reply.code(200).send(listUpcomingSpaceEvents(id, request.userId, Date.now()));
  });

  // POST /api/spaces/:id/events — schedule a session (MANAGE_EVENTS on the channel)
  app.post<{ Params: { id: string }; Body: CreateSpaceEventRequest }>('/api/spaces/:id/events', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const userId = request.userId;
    const space = getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!space) return sendError(reply, 404, 'space_not_found');
    if (!isMember(id, userId)) return sendError(reply, 403, 'not_space_member');

    const now = Date.now();
    const parsed = parseSpaceEventFields(request.body, 'create', now);
    if (!parsed.ok) return sendError(reply, parsed.error.status, parsed.error.code, parsed.error.details);
    const fields = parsed.value;
    const channelId = fields.channelId as string;

    if (!checkEventChannel(reply, id, channelId)) return reply;
    if (!canScheduleOn(userId, id, channelId)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EVENTS' });
    }

    const eventId = generateSnowflake();
    const startsAt = fields.startsAt as number;
    const db = getDb();
    db.transaction((tx) => {
      tx.insert(schema.spaceEvents).values({
        id: eventId,
        spaceId: id,
        channelId,
        title: fields.title as string,
        description: fields.description ?? '',
        startsAt,
        endsAt: fields.endsAt ?? null,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
        cancelledAt: null,
        ...initialReminderState(startsAt, now),
      }).run();
      // The host is going to their own session.
      tx.insert(schema.spaceEventRsvps).values({ eventId, userId, status: 'going', updatedAt: now }).run();
    });

    const row = getSpaceEventRow(eventId);
    if (!row) return sendError(reply, 500, 'internal_error');
    broadcastSpaceEventView(connectionManager, row, 'space_event_created');
    pokeSpaceEventReminders();
    return reply.code(201).send(buildSpaceEventView(row, userId));
  });

  // GET /api/events/:eventId — one session with counts and the caller's answer
  app.get<{ Params: { eventId: string } }>('/api/events/:eventId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const row = loadVisibleEvent(reply, request.params.eventId, request.userId);
    if (!row) return reply;
    return reply.code(200).send(buildSpaceEventView(row, request.userId));
  });

  // PATCH /api/events/:eventId — edit (creator or MANAGE_EVENTS on its channel)
  app.patch<{ Params: { eventId: string }; Body: UpdateSpaceEventRequest }>('/api/events/:eventId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const userId = request.userId;
    const row = loadVisibleEvent(reply, request.params.eventId, userId);
    if (!row) return reply;
    if (!canManageSpaceEvent(userId, row)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EVENTS' });
    }
    const now = Date.now();
    if (row.cancelledAt !== null) return sendError(reply, 409, 'event_cancelled');
    if (isSpaceEventOver(row, now)) return sendError(reply, 409, 'event_ended');

    const parsed = parseSpaceEventFields(request.body, 'update', now, row);
    if (!parsed.ok) return sendError(reply, parsed.error.status, parsed.error.code, parsed.error.details);
    const fields = parsed.value;
    if (Object.keys(fields).length === 0 && (request.body as Record<string, unknown> | undefined)?.startsAt === undefined) {
      return sendError(reply, 400, 'no_fields_to_update');
    }

    const updates: Partial<typeof schema.spaceEvents.$inferInsert> = {};
    if (fields.title !== undefined) updates.title = fields.title;
    if (fields.description !== undefined) updates.description = fields.description;
    if (fields.endsAt !== undefined) updates.endsAt = fields.endsAt;
    if (fields.startsAt !== undefined && fields.startsAt !== row.startsAt) {
      updates.startsAt = fields.startsAt;
      Object.assign(updates, initialReminderState(fields.startsAt, now));
    }
    const movedFrom = fields.channelId !== undefined && fields.channelId !== row.channelId ? row.channelId : null;
    if (movedFrom !== null && fields.channelId !== undefined) {
      if (!checkEventChannel(reply, row.spaceId, fields.channelId)) return reply;
      if (!canScheduleOn(userId, row.spaceId, fields.channelId)) {
        return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EVENTS' });
      }
      updates.channelId = fields.channelId;
    }
    updates.updatedAt = now;
    getDb().update(schema.spaceEvents).set(updates).where(eq(schema.spaceEvents.id, row.id)).run();
    const updated = getSpaceEventRow(row.id);
    if (!updated) return sendError(reply, 500, 'internal_error');

    if (movedFrom !== null) {
      broadcastSpaceEventMove(connectionManager, updated, movedFrom);
    } else {
      broadcastSpaceEventView(connectionManager, updated, 'space_event_updated');
    }
    if (updates.startsAt !== undefined || updates.endsAt !== undefined) pokeSpaceEventReminders();
    return reply.code(200).send(buildSpaceEventView(updated, userId));
  });

  // POST /api/events/:eventId/cancel — cancel (creator or MANAGE_EVENTS on its channel)
  app.post<{ Params: { eventId: string } }>('/api/events/:eventId/cancel', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const userId = request.userId;
    const row = loadVisibleEvent(reply, request.params.eventId, userId);
    if (!row) return reply;
    if (!canManageSpaceEvent(userId, row)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EVENTS' });
    }
    const now = Date.now();
    if (row.cancelledAt !== null) return sendError(reply, 409, 'event_cancelled');
    if (isSpaceEventOver(row, now)) return sendError(reply, 409, 'event_ended');

    getDb().update(schema.spaceEvents)
      .set({ cancelledAt: now, updatedAt: now })
      .where(eq(schema.spaceEvents.id, row.id))
      .run();
    const cancelled = getSpaceEventRow(row.id);
    if (!cancelled) return sendError(reply, 500, 'internal_error');
    broadcastSpaceEventCancelled(connectionManager, cancelled);
    pokeSpaceEventReminders();
    return reply.code(200).send(buildSpaceEventView(cancelled, userId));
  });

  // PUT /api/events/:eventId/rsvp — set the caller's answer (upsert)
  app.put<{ Params: { eventId: string }; Body: SetSpaceEventRsvpRequest }>('/api/events/:eventId/rsvp', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const userId = request.userId;
    const row = loadVisibleEvent(reply, request.params.eventId, userId);
    if (!row) return reply;
    const body: unknown = request.body;
    const status = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).status : undefined;
    if (!isSpaceEventRsvpStatus(status)) return sendError(reply, 400, 'event_rsvp_status_invalid');
    const now = Date.now();
    if (row.cancelledAt !== null) return sendError(reply, 409, 'event_cancelled');
    if (isSpaceEventOver(row, now)) return sendError(reply, 409, 'event_ended');

    upsertRsvp(row.id, userId, status, now);
    const rsvpCounts = broadcastSpaceEventRsvp(connectionManager, row, userId, status);
    const response: SpaceEventRsvpResponse = { eventId: row.id, rsvpCounts, myRsvp: status };
    return reply.code(200).send(response);
  });

  // DELETE /api/events/:eventId/rsvp — withdraw the caller's answer
  app.delete<{ Params: { eventId: string } }>('/api/events/:eventId/rsvp', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const userId = request.userId;
    const row = loadVisibleEvent(reply, request.params.eventId, userId);
    if (!row) return reply;
    deleteRsvp(row.id, userId);
    const rsvpCounts = broadcastSpaceEventRsvp(connectionManager, row, userId, null);
    const response: SpaceEventRsvpResponse = { eventId: row.id, rsvpCounts, myRsvp: null };
    return reply.code(200).send(response);
  });
}
