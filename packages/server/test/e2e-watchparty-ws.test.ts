import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { WatchPartySession } from '@backspace/shared';
import { bootSingleInstance, type SingleInstanceHarness } from './helpers/singleInstanceHarness.js';
import { registerLocal, type TestUser } from './helpers/testUsers.js';
import { connectWs, type WsCapture } from './helpers/wsListener.js';

vi.setConfig({ testTimeout: 30_000 });

interface WatchPartyStateEvent {
  type: 'watch_party_state';
  channelId: string;
  action: string;
  actorId?: string;
  session: WatchPartySession | null;
}

describe('E2E Watch Party over real WebSocket (multi-client, YouTube switch & CAS playlist)', () => {
  let h: SingleInstanceHarness;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let spaceId = '';
  let voiceChannelId = '';

  beforeAll(async () => {
    h = await bootSingleInstance();
    alice = await registerLocal(h.instance, 'wp_alice');
    bob = await registerLocal(h.instance, 'wp_bob');
    carol = await registerLocal(h.instance, 'wp_carol');

    // Alice creates a space with a voice channel; Bob and Carol join.
    const spRes = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ name: 'Watch Party Cinema', visibility: 'public' }),
    });
    expect(spRes.status).toBe(201);
    const sp = await spRes.json() as { id: string };
    spaceId = sp.id;

    for (const u of [bob, carol]) {
      const join = await fetch(`${h.instance.origin}/api/spaces/${spaceId}/public-join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${u.token}` },
      });
      expect([200, 201]).toContain(join.status);
    }

    const chRes = await fetch(`${h.instance.origin}/api/spaces/${spaceId}/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ name: 'cinema-room', type: 'voice' }),
    });
    expect(chRes.status).toBe(201);
    const ch = await chRes.json() as { id: string };
    voiceChannelId = ch.id;
  }, 90_000);

  afterAll(async () => {
    await h?.cleanup();
  });

  it('syncs YouTube switch, playlist queue operations, concurrent CAS autoAdvance, and non-participant isolation over real WS', async () => {
    const wsAlice: WsCapture = await connectWs(h.instance.origin, alice.token);
    const wsBob: WsCapture = await connectWs(h.instance.origin, bob.token);
    const wsCarol: WsCapture = await connectWs(h.instance.origin, carol.token);

    try {
      // Alice and Bob join the voice channel; Carol stays outside.
      wsAlice.send({ type: 'voice_join', channelId: voiceChannelId });
      await wsAlice.waitForNextEvent((e) => e.type === 'watch_party_state' && e.action === 'snapshot');
      wsBob.send({ type: 'voice_join', channelId: voiceChannelId });
      await wsBob.waitForNextEvent((e) => e.type === 'watch_party_state' && e.action === 'snapshot');

      // 1. Alice starts a YouTube Watch Party with timestamp.
      const bobMark1 = wsBob.mark();
      wsAlice.send({
        type: 'watch_party_start',
        channelId: voiceChannelId,
        url: 'https://youtu.be/dQw4w9WgXcQ?t=45',
        autoPlay: true,
      });

      const started = await wsBob.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'start',
        5_000,
        bobMark1,
      ) as unknown as WatchPartyStateEvent;
      expect(started.session?.source.kind).toBe('youtube');
      expect(started.session?.source.url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
      expect(started.session?.positionSec).toBe(45);
      expect(started.session?.isPlaying).toBe(true);
      expect(started.session?.queue).toHaveLength(1);

      // Carol (not in voice channel) tries to pause -> refused with watch_party_not_in_channel.
      wsCarol.send({ type: 'watch_party_pause', channelId: voiceChannelId, positionSec: 0 });
      const carolErr = await wsCarol.waitForEvent('watch_party_error', 5_000);
      expect(carolErr.code).toBe('watch_party_not_in_channel');
      expect(wsCarol.events.some((e) => e.type === 'watch_party_state')).toBe(false);

      // 2. Replace active YouTube link with a different YouTube link while playing.
      const bobMark2 = wsBob.mark();
      wsBob.send({
        type: 'watch_party_start',
        channelId: voiceChannelId,
        url: 'youtube.com/watch?v=aaaaaaaaaaa',
        autoPlay: true,
      });
      const switched = await wsBob.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'start',
        5_000,
        bobMark2,
      ) as unknown as WatchPartyStateEvent;
      expect(switched.session?.source.url).toBe('https://www.youtube.com/watch?v=aaaaaaaaaaa');
      expect(switched.session?.isPlaying).toBe(true);
      const item1Id = switched.session!.queue![0]!.id;

      // 3. Add two more tracks to the playlist queue.
      const aliceMark3 = wsAlice.mark();
      wsAlice.send({
        type: 'watch_party_queue_add',
        channelId: voiceChannelId,
        url: 'https://youtu.be/bbbbbbbbbbb',
      });
      const q1 = await wsAlice.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'queue_add',
        5_000,
        aliceMark3,
      ) as unknown as WatchPartyStateEvent;
      expect(q1.session?.queue).toHaveLength(2);

      const aliceMark4 = wsAlice.mark();
      wsBob.send({
        type: 'watch_party_queue_add',
        channelId: voiceChannelId,
        url: 'https://youtu.be/ccccccccccc',
      });
      const q2 = await wsAlice.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'queue_add',
        5_000,
        aliceMark4,
      ) as unknown as WatchPartyStateEvent;
      expect(q2.session?.queue).toHaveLength(3);
      const item3Id = q2.session!.queue![2]!.id;

      // 4. Concurrent autoAdvance CAS race: BOTH Alice and Bob finish track 1 at the exact same instant.
      const aliceRaceMark = wsAlice.mark();
      wsAlice.send({
        type: 'watch_party_next',
        channelId: voiceChannelId,
        expectedItemId: item1Id,
        autoAdvance: true,
      });
      wsBob.send({
        type: 'watch_party_next',
        channelId: voiceChannelId,
        expectedItemId: item1Id,
        autoAdvance: true,
      });

      const advanced = await wsAlice.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'next',
        5_000,
        aliceRaceMark,
      ) as unknown as WatchPartyStateEvent;
      expect(advanced.session?.currentIndex).toBe(1);
      expect(advanced.session?.source.url).toBe('https://www.youtube.com/watch?v=bbbbbbbbbbb');

      // Give any accidental duplicate broadcast time to arrive, then confirm ONLY 1 'next' occurred.
      await new Promise((r) => setTimeout(r, 250));
      const nextCount = wsAlice.events
        .slice(aliceRaceMark)
        .filter((e) => e.type === 'watch_party_state' && e.action === 'next').length;
      expect(nextCount).toBe(1);

      // 5. Select track 3, move prev back to track 2, clear queue -> keeps only active track.
      const markSelect = wsBob.mark();
      wsAlice.send({ type: 'watch_party_select', channelId: voiceChannelId, itemId: item3Id });
      const selected = await wsBob.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'select',
        5_000,
        markSelect,
      ) as unknown as WatchPartyStateEvent;
      expect(selected.session?.currentIndex).toBe(2);

      const markPrev = wsAlice.mark();
      wsBob.send({ type: 'watch_party_prev', channelId: voiceChannelId });
      const prev = await wsAlice.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'prev',
        5_000,
        markPrev,
      ) as unknown as WatchPartyStateEvent;
      expect(prev.session?.currentIndex).toBe(1);

      const markClear = wsAlice.mark();
      wsAlice.send({ type: 'watch_party_queue_clear', channelId: voiceChannelId });
      const cleared = await wsAlice.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'queue_clear',
        5_000,
        markClear,
      ) as unknown as WatchPartyStateEvent;
      expect(cleared.session?.queue).toHaveLength(1);
      expect(cleared.session?.currentIndex).toBe(0);

      // 6. Both leave voice -> Watch Party session cleaned up when room empties.
      wsAlice.send({ type: 'voice_leave' });
      wsBob.send({ type: 'voice_leave' });
      await new Promise((r) => setTimeout(r, 200));

      // Carol joins the now-empty room and receives session: null snapshot.
      const carolMark = wsCarol.mark();
      wsCarol.send({ type: 'voice_join', channelId: voiceChannelId });
      const snap = await wsCarol.waitForNextEvent(
        (e) => e.type === 'watch_party_state' && e.action === 'snapshot',
        5_000,
        carolMark,
      ) as unknown as WatchPartyStateEvent;
      expect(snap.session).toBeNull();
    } finally {
      wsAlice.close();
      wsBob.close();
      wsCarol.close();
    }
  });
});
