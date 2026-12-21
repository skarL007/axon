import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import { bootSingleInstance, type SingleInstanceHarness } from './helpers/singleInstanceHarness.js';
import { registerLocal, type TestUser } from './helpers/testUsers.js';
import { connectWs } from './helpers/wsListener.js';

vi.setConfig({ testTimeout: 30_000 });

interface DecodedLiveKitPayload {
  sub?: string;
  video?: {
    room?: string;
    roomJoin?: boolean;
    canPublish?: boolean;
    canPublishSources?: string[];
    canSubscribe?: boolean;
  };
}

function decodeJwtPayload(token: string): DecodedLiveKitPayload {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) throw new Error('Invalid JWT');
  const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as DecodedLiveKitPayload;
}

describe('E2E Chat, DM, Search (isolation + LIKE escape + has=link) & LiveKit Grants', () => {
  let h: SingleInstanceHarness;
  let owner: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let spaceId = '';
  let textChannelId = '';
  let voiceChannelId = '';
  let privateTextChannelId = '';

  beforeAll(async () => {
    h = await bootSingleInstance({ enableLiveKit: true });
    owner = await registerLocal(h.instance, 'chat_owner');
    member = await registerLocal(h.instance, 'chat_member');
    outsider = await registerLocal(h.instance, 'chat_outsider');

    const spRes = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ name: 'Core Space', visibility: 'public' }),
    });
    expect(spRes.status).toBe(201);
    const sp = await spRes.json() as { id: string };
    spaceId = sp.id;

    // Member joins; outsider stays out.
    const joinRes = await fetch(`${h.instance.origin}/api/spaces/${spaceId}/public-join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
    });
    expect([200, 201]).toContain(joinRes.status);

    const details = await (await fetch(`${h.instance.origin}/api/spaces/${spaceId}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    })).json() as { channels: Array<{ id: string; type: string }> };
    textChannelId = details.channels.find((c) => c.type === 'text')!.id;

    const voiceRes = await fetch(`${h.instance.origin}/api/spaces/${spaceId}/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ name: 'voice-lounge', type: 'voice' }),
    });
    expect(voiceRes.status).toBe(201);
    voiceChannelId = ((await voiceRes.json()) as { id: string }).id;

    const privRes = await fetch(`${h.instance.origin}/api/spaces/${spaceId}/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ name: 'owner-only', type: 'text' }),
    });
    expect(privRes.status).toBe(201);
    privateTextChannelId = ((await privRes.json()) as { id: string }).id;

    // Deny VIEW_CHANNEL on privateTextChannelId for member.
    const denyRes = await fetch(`${h.instance.origin}/api/channels/${privateTextChannelId}/overrides`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({
        targetType: 'member',
        targetId: member.id,
        allow: '0',
        deny: permissionsToString(PermissionBits.VIEW_CHANNEL),
      }),
    });
    expect([200, 201]).toContain(denyRes.status);
  }, 90_000);

  afterAll(async () => {
    await h?.cleanup();
  });

  it('delivers channel messages over WS, enforces search permission isolation, escapes LIKE wildcards, and filters has=link', async () => {
    const wsMember = await connectWs(h.instance.origin, member.token);
    try {
      const m1 = await fetch(`${h.instance.origin}/api/channels/${textChannelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ content: 'Discount 100% legit_promo today' }),
      });
      expect(m1.status).toBe(201);
      const createdWs = await wsMember.waitForEvent('message_created', 5_000);
      const wsMsg = createdWs.message as { channelId?: string; content?: string } | undefined;
      expect(wsMsg?.channelId).toBe(textChannelId);
      expect(wsMsg?.content).toContain('100%');

      const m2 = await fetch(`${h.instance.origin}/api/channels/${textChannelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ content: 'Plain text without any url or percent sign' }),
      });
      expect(m2.status).toBe(201);

      const m3 = await fetch(`${h.instance.origin}/api/channels/${textChannelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ content: 'Check https://axon.example/docs for details' }),
      });
      expect(m3.status).toBe(201);

      // Post secret in private channel.
      const privMsg = await fetch(`${h.instance.origin}/api/channels/${privateTextChannelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ content: 'TOP_SECRET_COORDINATES' }),
      });
      expect(privMsg.status).toBe(201);

      // Member & outsider cannot search private channel -> 403.
      const memberSearchPriv = await fetch(
        `${h.instance.origin}/api/channels/${privateTextChannelId}/search?q=SECRET`,
        { headers: { Authorization: `Bearer ${member.token}` } },
      );
      expect(memberSearchPriv.status).toBe(403);

      const outsiderSearch = await fetch(
        `${h.instance.origin}/api/channels/${textChannelId}/search?q=Discount`,
        { headers: { Authorization: `Bearer ${outsider.token}` } },
      );
      expect(outsiderSearch.status).toBe(403);

      // LIKE wildcard escape (S-M5): searching for literal "%" must NOT match all messages!
      const pctRes = await fetch(
        `${h.instance.origin}/api/channels/${textChannelId}/search?q=${encodeURIComponent('%')}`,
        { headers: { Authorization: `Bearer ${member.token}` } },
      );
      expect(pctRes.status).toBe(200);
      const pctJson = await pctRes.json() as { results: Array<{ content: string }>; totalCount: number };
      expect(pctJson.totalCount).toBe(1);
      expect(pctJson.results[0]?.content).toContain('100%');

      // has=link (S-M5): must return ONLY messages containing http/https link, NOT plain text!
      const linkRes = await fetch(
        `${h.instance.origin}/api/channels/${textChannelId}/search?has=link`,
        { headers: { Authorization: `Bearer ${member.token}` } },
      );
      expect(linkRes.status).toBe(200);
      const linkJson = await linkRes.json() as { results: Array<{ content: string }>; totalCount: number };
      expect(linkJson.totalCount).toBe(1);
      expect(linkJson.results[0]?.content).toContain('https://axon.example/docs');
    } finally {
      wsMember.close();
    }
  });

  it('isolates DM search & LiveKit DM tokens strictly to DM members', async () => {
    const dmRes = await fetch(`${h.instance.origin}/api/dm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ userId: member.id }),
    });
    expect([200, 201]).toContain(dmRes.status);
    const dm = await dmRes.json() as { id: string; federatedId?: string | null };

    const msgRes = await fetch(`${h.instance.origin}/api/dm/${dm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ content: 'DM link https://dm.example/secret and 50% off' }),
    });
    expect(msgRes.status).toBe(201);

    // Outsider cannot search DM or request DM LiveKit token -> 403.
    const outSearch = await fetch(`${h.instance.origin}/api/dm/${dm.id}/search?q=secret`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    expect(outSearch.status).toBe(403);

    const outLk = await fetch(`${h.instance.origin}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${outsider.token}` },
      body: JSON.stringify({ dmChannelId: dm.id }),
    });
    expect(outLk.status).toBe(403);

    // Member gets DM LiveKit token scoped to dm-<id>.
    const memLk = await fetch(`${h.instance.origin}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ dmChannelId: dm.id }),
    });
    expect(memLk.status).toBe(200);
    const memLkJson = await memLk.json() as { token: string; url: string };
    expect(memLkJson.url).toBe('wss://livekit.test.local');
    const claims = decodeJwtPayload(memLkJson.token);
    const expectedRoom = dm.federatedId ? `dm-fed-${dm.federatedId}` : `dm-${dm.id}`;
    expect(claims.video?.room).toBe(expectedRoom);
    expect(claims.video?.roomJoin).toBe(true);
    expect(claims.video?.canPublish).toBe(true);
  });

  it('enforces LiveKit voice channel.type, CONNECT, SPEAK and STREAM permission grants (S-M1)', async () => {
    // Unauthenticated -> 401.
    const unauth = await fetch(`${h.instance.origin}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: voiceChannelId }),
    });
    expect(unauth.status).toBe(401);

    // Outsider (no CONNECT) -> 403.
    const outVoice = await fetch(`${h.instance.origin}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${outsider.token}` },
      body: JSON.stringify({ channelId: voiceChannelId }),
    });
    expect(outVoice.status).toBe(403);

    // Requesting LiveKit token for a TEXT channel must be rejected (S-M1).
    const textVoice = await fetch(`${h.instance.origin}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ channelId: textChannelId }),
    });
    expect(textVoice.status).toBe(400);

    // Deny STREAM (keep CONNECT + SPEAK) for member on voiceChannelId.
    const overrideRes = await fetch(`${h.instance.origin}/api/channels/${voiceChannelId}/overrides`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({
        targetType: 'member',
        targetId: member.id,
        allow: permissionsToString(PermissionBits.CONNECT | PermissionBits.SPEAK),
        deny: permissionsToString(PermissionBits.STREAM),
      }),
    });
    expect([200, 201]).toContain(overrideRes.status);

    const tokenRes = await fetch(`${h.instance.origin}/api/livekit/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ channelId: voiceChannelId }),
    });
    expect(tokenRes.status).toBe(200);
    const { token } = await tokenRes.json() as { token: string };
    const claims = decodeJwtPayload(token);
    expect(claims.video?.room).toBe(`space-${voiceChannelId}`);
    expect(claims.video?.canPublish).toBe(true);
    const sources = claims.video?.canPublishSources ?? [];
    expect(sources).toContain('microphone');
    expect(sources).not.toContain('screen_share');
  });
});
