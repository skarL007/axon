import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerEvent } from '@backspace/shared';
import { PermissionBits, DEFAULT_EVERYONE_PERMISSIONS } from '@backspace/shared/src/permissions.js';
import { SPACE_EVENT_REMINDER_LEAD_MS } from '@backspace/shared/src/constants.js';
import * as schema from '../db/schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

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

const MIN = 60 * 1000;
const T0 = 1_800_000_000_000;
const SPACE_ID = 'space-1';
const VOICE_ID = 'voice-1';
const PRIVATE_ID = 'voice-private';

/** A fake clock and timer queue: the scheduler's only links to time. */
class FakeTime {
  now = T0;
  timers = new Map<number, { at: number; fn: () => void }>();
  private seq = 0;
  setTimer = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
  /** The time the single pending wake-up is set for, or null. */
  nextWake(): number | null {
    const ats = [...this.timers.values()].map(t => t.at);
    return ats.length === 0 ? null : Math.min(...ats);
  }
  /** Move the clock forward, firing wake-ups in order as they come due. */
  advanceTo(target: number): void {
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = Math.max(this.now, due[1].at);
      due[1].fn();
    }
    this.now = target;
  }
}

let time: FakeTime;
let sent: Array<{ userId: string; event: ServerEvent }>;

function deps() {
  return {
    now: () => time.now,
    send: (userId: string, event: ServerEvent) => { sent.push({ userId, event }); },
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
  };
}

function addEvent(id: string, startsAt: number, extra: Partial<typeof schema.spaceEvents.$inferInsert> = {}): void {
  testDb.insert(schema.spaceEvents).values({
    id, spaceId: SPACE_ID, channelId: VOICE_ID, title: `Session ${id}`, description: '',
    startsAt, endsAt: null, createdBy: 'host', createdAt: T0, updatedAt: T0, ...extra,
  }).run();
}

function rsvp(eventId: string, userId: string, status: 'going' | 'maybe' | 'declined'): void {
  testDb.insert(schema.spaceEventRsvps).values({ eventId, userId, status, updatedAt: T0 }).run();
}

function reminders(): Array<{ userId: string; eventId: string; kind: string }> {
  return sent.flatMap(({ userId, event }) => event.type === 'space_event_reminder'
    ? [{ userId, eventId: event.eventId, kind: event.kind }]
    : []);
}

beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  time = new FakeTime();
  sent = [];

  for (const id of ['owner', 'host', 'going', 'maybe', 'declined', 'left']) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: 1 }).run();
  }
  testDb.insert(schema.spaces).values({ id: SPACE_ID, name: 'Cinema', ownerId: 'owner', createdAt: 1 }).run();
  testDb.insert(schema.roles).values({ id: SPACE_ID, spaceId: SPACE_ID, name: '@everyone', position: 0, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString(), createdAt: 1 }).run();
  for (const id of ['owner', 'host', 'going', 'maybe', 'declined']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId: id, joinedAt: 1 }).run();
  }
  testDb.insert(schema.channels).values({ id: VOICE_ID, spaceId: SPACE_ID, name: 'cinema', type: 'voice', createdAt: 1 }).run();
  testDb.insert(schema.channels).values({ id: PRIVATE_ID, spaceId: SPACE_ID, name: 'staff', type: 'voice', createdAt: 1 }).run();
  testDb.insert(schema.channelOverrides).values({ channelId: PRIVATE_ID, targetType: 'role', targetId: SPACE_ID, allow: '0', deny: PermissionBits.VIEW_CHANNEL.toString() }).run();
});

describe('SpaceEventReminderScheduler', () => {
  it('sends "starting soon" 15 minutes before and "started" at the start, to going and maybe only', async () => {
    const { SpaceEventReminderScheduler } = await import('./spaceEventReminders.js');
    addEvent('e1', T0 + 60 * MIN);
    for (const [user, status] of [['host', 'going'], ['going', 'going'], ['maybe', 'maybe'], ['declined', 'declined']] as const) rsvp('e1', user, status);
    // An answer from someone who has since left the space does not count.
    rsvp('e1', 'left', 'going');

    const scheduler = new SpaceEventReminderScheduler(deps());
    scheduler.start();
    expect(reminders()).toEqual([]);
    expect(time.nextWake()).toBe(T0 + 45 * MIN);

    time.advanceTo(T0 + 45 * MIN);
    expect(reminders().map(r => `${r.userId}:${r.kind}`).sort()).toEqual(['going:starting_soon', 'host:starting_soon', 'maybe:starting_soon']);
    expect(time.nextWake()).toBe(T0 + 60 * MIN);

    sent = [];
    time.advanceTo(T0 + 60 * MIN);
    expect(reminders().map(r => `${r.userId}:${r.kind}`).sort()).toEqual(['going:started', 'host:started', 'maybe:started']);
    expect(time.nextWake()).toBeNull();
    scheduler.stop();
  });

  it('never fires a reminder twice: repeated sweeps, pokes and a second scheduler find it claimed', async () => {
    const { SpaceEventReminderScheduler } = await import('./spaceEventReminders.js');
    addEvent('e1', T0 + 10 * MIN);
    rsvp('e1', 'going', 'going');

    const a = new SpaceEventReminderScheduler(deps());
    const b = new SpaceEventReminderScheduler(deps());
    a.start();
    b.start();
    a.poke();
    expect(a.sweep()).toBe(0);
    expect(reminders()).toEqual([{ userId: 'going', eventId: 'e1', kind: 'starting_soon' }]);

    time.advanceTo(T0 + 10 * MIN);
    a.poke();
    b.poke();
    expect(b.sweep()).toBe(0);
    expect(reminders().filter(r => r.kind === 'started')).toEqual([{ userId: 'going', eventId: 'e1', kind: 'started' }]);
    a.stop();
    b.stop();
  });

  it('reschedules from the database on boot and delivers what came due while down', async () => {
    const { SpaceEventReminderScheduler } = await import('./spaceEventReminders.js');
    addEvent('due-soon', T0 + 5 * MIN);          // its 15-minute mark passed while the server was down
    addEvent('just-started', T0 - 3 * MIN);      // started 3 minutes ago, within the grace period
    addEvent('long-started', T0 - 40 * MIN);     // started 40 minutes ago: too late to say "starts now"
    addEvent('future', T0 + 3 * 60 * MIN);
    for (const id of ['due-soon', 'just-started', 'long-started', 'future']) rsvp(id, 'going', 'going');

    // First process: nothing ran yet. Simulate a crash by never starting it.
    const booted = new SpaceEventReminderScheduler(deps());
    booted.start();
    expect(reminders().map(r => `${r.eventId}:${r.kind}`).sort()).toEqual([
      'due-soon:starting_soon',
      'just-started:started',
    ]);
    // Every stale reminder was stamped, so nothing is left owed but the future session.
    for (const id of ['just-started', 'long-started']) {
      const row = testDb.select().from(schema.spaceEvents).where(eq(schema.spaceEvents.id, id)).get();
      expect(row?.remindedSoonAt).not.toBeNull();
      expect(row?.remindedStartAt).not.toBeNull();
    }
    expect(time.nextWake()).toBe(T0 + 5 * MIN);
    booted.stop();
    expect(time.nextWake()).toBeNull();

    // Restart: a fresh scheduler re-arms from the rows alone and repeats nothing.
    sent = [];
    const restarted = new SpaceEventReminderScheduler(deps());
    restarted.start();
    expect(reminders()).toEqual([]);
    expect(time.nextWake()).toBe(T0 + 5 * MIN);
    time.advanceTo(T0 + 5 * MIN);
    expect(reminders()).toEqual([{ userId: 'going', eventId: 'due-soon', kind: 'started' }]);
    restarted.stop();
  });

  it('caps the sleep at an hour so a far session is re-checked', async () => {
    const { SpaceEventReminderScheduler, MAX_SLEEP_MS } = await import('./spaceEventReminders.js');
    addEvent('far', T0 + 7 * 24 * 60 * MIN);
    const scheduler = new SpaceEventReminderScheduler(deps());
    scheduler.start();
    expect(time.nextWake()).toBe(T0 + MAX_SLEEP_MS);
    scheduler.stop();
  });

  it('a cancelled session sends nothing, and a poke after cancelling drops its wake-up', async () => {
    const { SpaceEventReminderScheduler } = await import('./spaceEventReminders.js');
    addEvent('e1', T0 + 60 * MIN);
    rsvp('e1', 'going', 'going');
    const scheduler = new SpaceEventReminderScheduler(deps());
    scheduler.start();
    expect(time.nextWake()).toBe(T0 + 45 * MIN);
    testDb.update(schema.spaceEvents).set({ cancelledAt: T0 }).where(eq(schema.spaceEvents.id, 'e1')).run();
    scheduler.poke();
    expect(time.nextWake()).toBeNull();
    time.advanceTo(T0 + 2 * 60 * MIN);
    expect(scheduler.sweep()).toBe(0);
    expect(reminders()).toEqual([]);
    scheduler.stop();
  });

  it('skips members who can no longer view the channel', async () => {
    const { SpaceEventReminderScheduler } = await import('./spaceEventReminders.js');
    addEvent('staff', T0 + 10 * MIN, { channelId: PRIVATE_ID });
    rsvp('staff', 'going', 'going');
    rsvp('staff', 'owner', 'going');
    const scheduler = new SpaceEventReminderScheduler(deps());
    scheduler.start();
    expect(reminders()).toEqual([{ userId: 'owner', eventId: 'staff', kind: 'starting_soon' }]);
    scheduler.stop();
  });

  it('a stopped scheduler ignores pokes; the module helpers start, poke and stop one', async () => {
    const mod = await import('./spaceEventReminders.js');
    addEvent('e1', T0 + 5 * MIN);
    rsvp('e1', 'going', 'going');
    mod.pokeSpaceEventReminders();
    expect(reminders()).toEqual([]);
    mod.startSpaceEventReminders(deps());
    expect(reminders()).toHaveLength(1);
    mod.stopSpaceEventReminders();
    expect(time.nextWake()).toBeNull();
  });

  it('initialReminderState stamps "starting soon" only inside the window', async () => {
    const { initialReminderState } = await import('./spaceEventReminders.js');
    expect(initialReminderState(T0 + SPACE_EVENT_REMINDER_LEAD_MS, T0)).toEqual({ remindedSoonAt: T0, remindedStartAt: null });
    expect(initialReminderState(T0 + SPACE_EVENT_REMINDER_LEAD_MS + 1, T0)).toEqual({ remindedSoonAt: null, remindedStartAt: null });
  });
});
