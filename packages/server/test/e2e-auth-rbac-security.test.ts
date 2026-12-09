import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { bootSingleInstance, type SingleInstanceHarness } from './helpers/singleInstanceHarness.js';
import { registerLocal, type TestUser } from './helpers/testUsers.js';
import { connectWs } from './helpers/wsListener.js';
import { encodeTusMetadata, rawChunkedBodylessPost, rawHttpRequest } from './helpers/rawHttp.js';

vi.setConfig({ testTimeout: 30_000 });

async function uploadFixtureFile(origin: string, token: string, filename: string, content: Buffer): Promise<{ id: string; filename: string }> {
  const createRes = await rawChunkedBodylessPost(origin, '/api/files/', {
    authorization: `Bearer ${token}`,
    'tus-resumable': '1.0.0',
    'upload-length': String(content.length),
    'upload-metadata': encodeTusMetadata({ filename, filetype: 'image/png' }),
  });
  expect(createRes.statusCode).toBe(201);
  const location = createRes.headers.location as string;
  const patchRes = await rawHttpRequest(origin, location, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'tus-resumable': '1.0.0',
      'upload-offset': '0',
      'content-type': 'application/offset+octet-stream',
      'content-length': String(content.length),
    },
    body: content,
  });
  expect(patchRes.statusCode).toBe(200);
  return JSON.parse(patchRes.body) as { id: string; filename: string };
}

// 1x1 valid PNG so sharp/image checks accept it if invoked.
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000002050102a7432a2c0000000049454e44ae426082',
  'hex',
);

describe('E2E Auth, RBAC, IDOR, HTTP/2 chunked POSTs & SSRF', () => {
  let h: SingleInstanceHarness;
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;

  beforeAll(async () => {
    h = await bootSingleInstance({ registrationOpen: true });
    // First local user auto-becomes admin.
    admin = await registerLocal(h.instance, 'sec_admin');
    member = await registerLocal(h.instance, 'sec_member');
    outsider = await registerLocal(h.instance, 'sec_outsider');
  }, 90_000);

  afterAll(async () => {
    await h?.cleanup();
  });

  it('enforces closed registration, invite redemption, and chunked invite revocation (0x 415)', async () => {
    // Close registration via admin settings.
    const closeRes = await fetch(`${h.instance.origin}/api/settings/instance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ registrationOpen: false, federatedRegistrationOpen: false }),
    });
    expect(closeRes.status).toBe(200);

    // Anonymous signup without invite -> 403.
    const blocked = await fetch(`${h.instance.origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'blocked_user_1', password: 'StrongPassword123!' }),
    });
    expect(blocked.status).toBe(403);

    // Non-admin cannot create invites -> 403.
    const nonAdminInvite = await fetch(`${h.instance.origin}/api/admin/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ name: 'nope', maxUses: 1, expiresAt: null }),
    });
    expect(nonAdminInvite.status).toBe(403);

    // Admin creates invite -> 201.
    const invRes = await fetch(`${h.instance.origin}/api/admin/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ name: 'QA invite', maxUses: 2, expiresAt: null }),
    });
    expect(invRes.status).toBe(201);
    const inv = await invRes.json() as { id: string; token: string };

    // Signup WITH valid invite succeeds -> 201.
    const okReg = await fetch(`${h.instance.origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'invited_qa_user',
        password: 'StrongPassword123!',
        inviteToken: inv.token,
      }),
    });
    expect(okReg.status).toBe(201);

    // Revoke invite via bodyless HTTP/1.1 Transfer-Encoding: chunked POST without Content-Type
    // (exact Cloudflare HTTP/2 proxy failure mode — S-C3).
    const revokeRes = await rawChunkedBodylessPost(
      h.instance.origin,
      `/api/admin/invites/${inv.id}/revoke`,
      { authorization: `Bearer ${admin.token}` },
    );
    expect(revokeRes.statusCode).toBe(200);

    // Revoked invite must no longer allow registration.
    const reuse = await fetch(`${h.instance.origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'invited_qa_user_2',
        password: 'StrongPassword123!',
        inviteToken: inv.token,
      }),
    });
    expect(reuse.status).toBe(403);
  });

  it('handles ALL bodyless POST routes under Transfer-Encoding: chunked without Content-Type (0x 415)', async () => {
    // Create a public space owned by admin.
    const spRes = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ name: 'Chunked Test Space', visibility: 'public' }),
    });
    expect(spRes.status).toBe(201);
    const space = await spRes.json() as { id: string };

    // 1. POST /api/spaces/:id/invite (chunked, no Content-Type)
    const spaceInvite = await rawChunkedBodylessPost(
      h.instance.origin,
      `/api/spaces/${space.id}/invite`,
      { authorization: `Bearer ${admin.token}` },
    );
    expect(spaceInvite.statusCode).not.toBe(415);
    expect(spaceInvite.statusCode).toBe(200);

    // 2. POST /api/spaces/:id/public-join (chunked, no Content-Type)
    const pubJoin = await rawChunkedBodylessPost(
      h.instance.origin,
      `/api/spaces/${space.id}/public-join`,
      { authorization: `Bearer ${member.token}` },
    );
    expect(pubJoin.statusCode).not.toBe(415);
    expect([200, 201]).toContain(pubJoin.statusCode);

    // Create a voice channel & space event, then cancel via chunked bodyless POST.
    const chRes = await fetch(`${h.instance.origin}/api/spaces/${space.id}/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ name: 'event-voice', type: 'voice' }),
    });
    expect(chRes.status).toBe(201);
    const ch = await chRes.json() as { id: string };

    const evRes = await fetch(`${h.instance.origin}/api/spaces/${space.id}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({
        title: 'QA Event',
        channelId: ch.id,
        startsAt: Date.now() + 3_600_000,
      }),
    });
    expect(evRes.status).toBe(201);
    const ev = await evRes.json() as { id: string };

    // 3. POST /api/events/:eventId/cancel (chunked, no Content-Type)
    const cancelEv = await rawChunkedBodylessPost(
      h.instance.origin,
      `/api/events/${ev.id}/cancel`,
      { authorization: `Bearer ${admin.token}` },
    );
    expect(cancelEv.statusCode).not.toBe(415);
    expect(cancelEv.statusCode).toBe(200);

    // 4. POST /api/admin/users/:id/reset-password (chunked, no Content-Type)
    const resetRes = await rawChunkedBodylessPost(
      h.instance.origin,
      `/api/admin/users/${outsider.id}/reset-password`,
      { authorization: `Bearer ${admin.token}` },
    );
    expect(resetRes.statusCode).not.toBe(415);
    expect(resetRes.statusCode).toBe(200);
  });

  it('prevents IDOR attachment theft/deletion on PATCH /api/users/@me and POST/PATCH /api/spaces (S-C2)', async () => {
    // Admin uploads an image; member tries to hijack it as their avatar or space icon.
    const adminUpload = await uploadFixtureFile(h.instance.origin, admin.token, 'admin-secret.png', TINY_PNG);
    const fileOnDisk = path.join(h.instance.storagePath, adminUpload.filename);
    expect(existsSync(fileOnDisk)).toBe(true);

    const hijackUser = await fetch(`${h.instance.origin}/api/users/@me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ avatar: `/api/uploads/${adminUpload.filename}` }),
    });
    expect([400, 403, 404]).toContain(hijackUser.status);
    expect(existsSync(fileOnDisk)).toBe(true);

    const hijackSpaceCreate = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ name: 'Hijack Attempt', icon: `/api/uploads/${adminUpload.filename}` }),
    });
    expect([400, 403, 404]).toContain(hijackSpaceCreate.status);
    expect(existsSync(fileOnDisk)).toBe(true);

    const memberSpaceRes = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ name: 'Member Own Space' }),
    });
    expect(memberSpaceRes.status).toBe(201);
    const memberSpace = await memberSpaceRes.json() as { id: string };

    const hijackSpacePatch = await fetch(`${h.instance.origin}/api/spaces/${memberSpace.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
      body: JSON.stringify({ icon: `/api/uploads/${adminUpload.filename}` }),
    });
    expect([400, 403, 404]).toContain(hijackSpacePatch.status);
    expect(existsSync(fileOnDisk)).toBe(true);
  });

  it('invalidates prior JWT on password change and blocks SSRF targets in /api/utils/metadata', async () => {
    // Re-open registration briefly to create a throwaway user for password change.
    await fetch(`${h.instance.origin}/api/settings/instance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ registrationOpen: true }),
    });
    const victim = await registerLocal(h.instance, 'pw_rot');
    const ws = await connectWs(h.instance.origin, victim.token);

    // Ensure timestamp separation so iat < passwordChangedAt.
    await new Promise((r) => setTimeout(r, 1_100));

    const chRes = await fetch(`${h.instance.origin}/api/users/@me/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${victim.token}` },
      body: JSON.stringify({ currentPassword: victim.password, newPassword: 'NewStrongPassword456!' }),
    });
    expect(chRes.status).toBe(200);

    // Old JWT must be rejected on HTTP immediately.
    const afterHttp = await fetch(`${h.instance.origin}/api/users/@me`, {
      headers: { Authorization: `Bearer ${victim.token}` },
    });
    expect(afterHttp.status).toBe(401);
    ws.close();

    // SSRF proof: spin up a live loopback canary server; /api/utils/metadata must
    // NEVER hit it and must return empty `{}` for loopback/metadata/file URLs.
    let canaryHits = 0;
    const canary = createServer((_req, res) => {
      canaryHits++;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><head><title>SSRF_CANARY_LEAK</title></head></html>');
    });
    await new Promise<void>((resolve) => canary.listen(0, '127.0.0.1', () => resolve()));
    const canaryPort = (canary.address() as AddressInfo).port;
    try {
      for (const target of [
        `http://127.0.0.1:${canaryPort}/canary`,
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/',
        'file:///etc/passwd',
      ]) {
        const ssrf = await fetch(
          `${h.instance.origin}/api/utils/metadata?url=${encodeURIComponent(target)}`,
          { headers: { Authorization: `Bearer ${admin.token}` } },
        );
        const body = await ssrf.text();
        expect(body).not.toContain('SSRF_CANARY_LEAK');
        if (ssrf.status === 200) {
          expect(JSON.parse(body)).toEqual({});
        } else {
          expect([400, 403, 422, 502]).toContain(ssrf.status);
        }
      }
      expect(canaryHits).toBe(0);
    } finally {
      await new Promise<void>((resolve) => canary.close(() => resolve()));
    }
  });
});
