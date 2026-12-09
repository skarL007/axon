import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { ServerEvent, SpaceEventReminderKind } from '@backspace/shared';
import { SPACE_EVENT_REMINDER_LEAD_MS, spaceEventEffectiveEnd } from '@backspace/shared/src/constants.js';
import { getDb, schema } from '../db/index.js';
import { getReminderRecipients, type SpaceEventRow } from './spaceEvents.js';

/**
 * Reminder scheduler for scheduled sessions (docs/systems/spaces.md,
 * "Scheduled sessions" > "Reminders").
 *
 * Two reminders per session, to every member who answered going or maybe:
 * `starting_soon` at `startsAt - 15 min` and `started` at `startsAt`.
 *
 * State lives in the database, not in timers. Each reminder has a column on
 * `space_events` (`reminded_soon_at`, `reminded_start_at`); a reminder is sent
 * only by the UPDATE that moves its column from NULL to a timestamp, guarded
 * on the column still being NULL and the session not being cancelled. That
 * claim is the at-most-once guarantee: a second sweep, an overlapping poke or
 * a restart finds the column set and sends nothing.
 *
 * The one timer is only a wake-up. Each run sweeps everything that is due,
 * then arms a timer for the earliest reminder still owed, capped at an hour so
 * a changed system clock is noticed. On boot, `start()` sweeps first, which
 * delivers what came due while the server was down: a `starting_soon` whose
 * session has not started yet, and a `started` up to `START_GRACE_MS` late.
 * Reminders later than that are stamped without sending; a "starts now"
 * notice for a session that began an hour ago would be noise.
 */

/** A `started` reminder later than this after `startsAt` is dropped, not sent. */
export const START_GRACE_MS = 10 * 60 * 1000;

/** The longest the scheduler sleeps between sweeps while a reminder is owed. */
export const MAX_SLEEP_MS = 60 * 60 * 1000;

export interface ReminderSchedulerDeps {
  now: () => number;
  send: (userId: string, event: ServerEvent) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

type ReminderColumn = 'remindedSoonAt' | 'remindedStartAt';

export class SpaceEventReminderScheduler {
  private timer: unknown = null;
  private running = false;

  constructor(private readonly deps: ReminderSchedulerDeps) {}

  /** Sweep what came due (including while the server was down), then arm the wake-up. */
  start(): void {
    this.running = true;
    this.run();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      this.deps.clearTimer(this.timer);
      this.timer = null;
    }
  }

  /** A session was created, moved in time or cancelled: sweep and re-arm. No-op when stopped. */
  poke(): void {
    if (!this.running) return;
    this.run();
  }

  private run(): void {
    try {
      this.sweep();
    } catch (err) {
      console.error('[space-events] reminder sweep failed:', err);
    }
    this.arm();
  }

  private arm(): void {
    if (this.timer !== null) {
      this.deps.clearTimer(this.timer);
      this.timer = null;
    }
    if (!this.running) return;
    let next: number | null;
    try {
      next = this.nextDueAt();
    } catch (err) {
      console.error('[space-events] reminder schedule lookup failed:', err);
      next = this.deps.now() + MAX_SLEEP_MS;
    }
    if (next === null) return;
    const delay = Math.min(Math.max(next - this.deps.now(), 0), MAX_SLEEP_MS);
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      this.run();
    }, delay);
  }

  /**
   * The earliest moment a reminder is owed, or null when none is. A session
   * whose `starting_soon` is still owed is due at `startsAt - lead`; one that
   * only owes `started` is due at `startsAt`.
   */
  nextDueAt(): number | null {
    const row = getDb()
      .select({
        next: sql<number | null>`min(case when ${schema.spaceEvents.remindedSoonAt} is null then ${schema.spaceEvents.startsAt} - ${SPACE_EVENT_REMINDER_LEAD_MS} else ${schema.spaceEvents.startsAt} end)`,
      })
      .from(schema.spaceEvents)
      .where(and(
        isNull(schema.spaceEvents.cancelledAt),
        or(isNull(schema.spaceEvents.remindedSoonAt), isNull(schema.spaceEvents.remindedStartAt)),
      ))
      .get();
    return row?.next ?? null;
  }

  /**
   * Handle every reminder that is due now. Returns the number of reminder
   * events sent (one per recipient). `starting_soon` is handled before
   * `started`, so a session the server slept through has its `starting_soon`
   * stamped silently and only its `started` considered.
   */
  sweep(): number {
    const now = this.deps.now();
    const db = getDb();
    let sent = 0;

    const soonDue = db.select().from(schema.spaceEvents).where(and(
      isNull(schema.spaceEvents.cancelledAt),
      isNull(schema.spaceEvents.remindedSoonAt),
      lte(schema.spaceEvents.startsAt, now + SPACE_EVENT_REMINDER_LEAD_MS),
    )).all();
    for (const row of soonDue) {
      const stale = row.startsAt <= now;
      if (!this.claim(row.id, 'remindedSoonAt', now)) continue;
      if (!stale) sent += this.deliver(row, 'starting_soon');
    }

    const startDue = db.select().from(schema.spaceEvents).where(and(
      isNull(schema.spaceEvents.cancelledAt),
      isNull(schema.spaceEvents.remindedStartAt),
      lte(schema.spaceEvents.startsAt, now),
    )).all();
    for (const row of startDue) {
      const stale = now - row.startsAt > START_GRACE_MS || spaceEventEffectiveEnd(row) <= now;
      if (!this.claim(row.id, 'remindedStartAt', now)) continue;
      if (!stale) sent += this.deliver(row, 'started');
    }

    return sent;
  }

  /** Move one reminder column from NULL to `now`. True only for the caller that moved it. */
  private claim(eventId: string, column: ReminderColumn, now: number): boolean {
    const target = schema.spaceEvents[column];
    const result = getDb()
      .update(schema.spaceEvents)
      .set(column === 'remindedSoonAt' ? { remindedSoonAt: now } : { remindedStartAt: now })
      .where(and(
        eq(schema.spaceEvents.id, eventId),
        isNull(target),
        isNull(schema.spaceEvents.cancelledAt),
      ))
      .run();
    return result.changes === 1;
  }

  private deliver(row: SpaceEventRow, kind: SpaceEventReminderKind): number {
    const recipients = getReminderRecipients(row);
    for (const userId of recipients) {
      this.deps.send(userId, {
        type: 'space_event_reminder',
        spaceId: row.spaceId,
        eventId: row.id,
        channelId: row.channelId,
        title: row.title,
        startsAt: row.startsAt,
        kind,
      });
    }
    return recipients.length;
  }
}

/**
 * The reminder columns a session starts with, or gets when its `startsAt`
 * changes. A session that already starts inside the 15-minute window gets no
 * `starting_soon`: it was just announced, so its column is stamped now.
 */
export function initialReminderState(startsAt: number, now: number): { remindedSoonAt: number | null; remindedStartAt: null } {
  return {
    remindedSoonAt: startsAt - SPACE_EVENT_REMINDER_LEAD_MS <= now ? now : null,
    remindedStartAt: null,
  };
}

let scheduler: SpaceEventReminderScheduler | null = null;

/** Boot: create the process-wide scheduler and run its first sweep. */
export function startSpaceEventReminders(deps: ReminderSchedulerDeps): SpaceEventReminderScheduler {
  scheduler?.stop();
  scheduler = new SpaceEventReminderScheduler(deps);
  scheduler.start();
  return scheduler;
}

export function stopSpaceEventReminders(): void {
  scheduler?.stop();
  scheduler = null;
}

/** Called by the routes after a write that changes when a reminder is owed. */
export function pokeSpaceEventReminders(): void {
  scheduler?.poke();
}
