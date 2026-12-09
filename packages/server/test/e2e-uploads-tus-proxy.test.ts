import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { bootSingleInstance, type SingleInstanceHarness } from './helpers/singleInstanceHarness.js';
import { registerLocal, type TestUser } from './helpers/testUsers.js';
import { encodeTusMetadata, rawChunkedBodylessPost, rawHttpRequest } from './helpers/rawHttp.js';

vi.setConfig({ testTimeout: 45_000 });

describe('E2E Uploads: tus over HTTP/2 chunked proxy, MAX_UPLOAD_SIZE & Range/RFC5987', () => {
  let h: SingleInstanceHarness;
  let alice: TestUser;
  let bob: TestUser;
  const MAX_BYTES = 2 * 1024 * 1024; // 2 MiB ceiling for fast oversize/defer tests

  beforeAll(async () => {
    h = await bootSingleInstance({ maxUploadSizeBytes: MAX_BYTES });
    alice = await registerLocal(h.instance, 'tus_alice');
    bob = await registerLocal(h.instance, 'tus_bob');

    // Sync instance_settings.maxUploadSizeBytes with MAX_BYTES via admin settings.
    const patch = await fetch(`${h.instance.origin}/api/settings/instance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ maxUploadSizeBytes: MAX_BYTES }),
    });
    expect(patch.status).toBe(200);
  }, 90_000);

  afterAll(async () => {
    await h?.cleanup();
  });

  it('completes multi-chunk tus upload with HEAD resume behind chunked proxy, preserves PT-BR filename, Range/416 & sandbox CSP', async () => {
    const part1 = Buffer.alloc(600 * 1024, 0x41); // 600 KiB
    const part2 = Buffer.alloc(700 * 1024, 0x42); // 700 KiB (total 1.3 MiB > Fastify 1 MiB default bodyLimit)
    const total = Buffer.concat([part1, part2]);
    const ptFilename = 'Relatório ação — versão final (cópia).pdf';

    // 1. Bodyless chunked POST without Content-Type (Cloudflare HTTP/2 proxy).
    const createRes = await rawChunkedBodylessPost(h.instance.origin, '/api/files/', {
      authorization: `Bearer ${alice.token}`,
      'tus-resumable': '1.0.0',
      'upload-length': String(total.length),
      'upload-metadata': encodeTusMetadata({ filename: ptFilename, filetype: 'application/pdf' }),
    });
    expect(createRes.statusCode).toBe(201);
    const uploadPath = createRes.headers.location as string;
    expect(uploadPath).toMatch(/^\/api\/files\/[A-Za-z0-9_-]+$/);

    // 2. Non-owner HEAD/PATCH/DELETE must be rejected with 403.
    const bobHead = await rawHttpRequest(h.instance.origin, uploadPath, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${bob.token}`, 'tus-resumable': '1.0.0' },
    });
    expect(bobHead.statusCode).toBe(403);

    // 3. First chunk PATCH (chunked, no Content-Length).
    const patch1 = await rawHttpRequest(h.instance.origin, uploadPath, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${alice.token}`,
        'tus-resumable': '1.0.0',
        'upload-offset': '0',
        'content-type': 'application/offset+octet-stream',
        'transfer-encoding': 'chunked',
      },
      body: part1,
    });
    expect(patch1.statusCode).toBe(204);
    expect(patch1.headers['upload-offset']).toBe(String(part1.length));

    // 4. HEAD resume probe reports exact offset.
    const headRes = await rawHttpRequest(h.instance.origin, uploadPath, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${alice.token}`, 'tus-resumable': '1.0.0' },
    });
    expect(headRes.statusCode).toBe(200);
    expect(headRes.headers['upload-offset']).toBe(String(part1.length));

    // 5. Final chunk PATCH commits file and returns Attachment JSON.
    const patch2 = await rawHttpRequest(h.instance.origin, uploadPath, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${alice.token}`,
        'tus-resumable': '1.0.0',
        'upload-offset': String(part1.length),
        'content-type': 'application/offset+octet-stream',
        'content-length': String(part2.length),
      },
      body: part2,
    });
    expect(patch2.statusCode).toBe(200);
    const att = JSON.parse(patch2.body) as { id: string; filename: string; originalName: string; size: number };
    expect(att.originalName).toBe(ptFilename);
    expect(att.size).toBe(total.length);
    const diskPath = path.join(h.instance.storagePath, att.filename);
    expect(existsSync(diskPath)).toBe(true);
    expect(statSync(diskPath).size).toBe(total.length);

    // 6. Download verifies sandbox CSP, RFC 5987 Content-Disposition, Range 206 & invalid Range 416.
    const getFull = await fetch(`${h.instance.origin}/api/uploads/${encodeURIComponent(att.filename)}`);
    expect(getFull.status).toBe(200);
    expect(getFull.headers.get('content-security-policy') ?? '').toContain("default-src 'none'");
    expect(getFull.headers.get('x-content-type-options')).toBe('nosniff');
    const disp = getFull.headers.get('content-disposition') ?? '';
    const rfc5987 = /filename\*=UTF-8''([^;\s]+)/i.exec(disp);
    expect(rfc5987?.[1]).toBeTruthy();
    expect(decodeURIComponent(rfc5987![1]!)).toBe(ptFilename);

    const rangeHead = await fetch(`${h.instance.origin}/api/uploads/${encodeURIComponent(att.filename)}`, {
      headers: { Range: 'bytes=0-15' },
    });
    expect(rangeHead.status).toBe(206);
    expect(Buffer.from(await rangeHead.arrayBuffer())).toEqual(total.subarray(0, 16));

    const rangeSuffix = await fetch(`${h.instance.origin}/api/uploads/${encodeURIComponent(att.filename)}`, {
      headers: { Range: 'bytes=-10' },
    });
    expect(rangeSuffix.status).toBe(206);
    expect(Buffer.from(await rangeSuffix.arrayBuffer())).toEqual(total.subarray(total.length - 10));

    for (const badRange of ['bytes=99999999-', 'bytes=abc-def', 'bytes=50-10']) {
      const r416 = await fetch(`${h.instance.origin}/api/uploads/${encodeURIComponent(att.filename)}`, {
        headers: { Range: badRange },
      });
      expect(r416.status).toBe(416);
      expect(r416.headers.get('cache-control') ?? '').toContain('no-store');
    }

    // 7. Attach to a real message in a channel.
    const spRes = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ name: 'Upload Space' }),
    });
    const sp = await spRes.json() as { id: string };
    const spDetails = await (await fetch(`${h.instance.origin}/api/spaces/${sp.id}`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    })).json() as { channels: Array<{ id: string; type: string }> };
    const textChannel = spDetails.channels.find((c) => c.type === 'text')!;

    const msgRes = await fetch(`${h.instance.origin}/api/channels/${textChannel.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ content: 'Segue o relatório', attachments: [att.id] }),
    });
    expect(msgRes.status).toBe(201);
    const msg = await msgRes.json() as { attachments?: Array<{ id: string }> };
    expect(msg.attachments?.some((a) => a.id === att.id)).toBe(true);
  });

  it('handles 0-byte chunked POST upload cleanly with 201 + Location + Attachment JSON', async () => {
    const res = await rawChunkedBodylessPost(h.instance.origin, '/api/files/', {
      authorization: `Bearer ${alice.token}`,
      'tus-resumable': '1.0.0',
      'upload-length': '0',
      'upload-metadata': encodeTusMetadata({ filename: 'vazio.txt', filetype: 'text/plain' }),
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toMatch(/^\/api\/files\/[A-Za-z0-9_-]+$/);
    const att = JSON.parse(res.body) as { id: string; size: number; filename: string };
    expect(att.size).toBe(0);
    expect(existsSync(path.join(h.instance.storagePath, att.filename))).toBe(true);
  });

  it('enforces MAX_UPLOAD_SIZE on explicit Upload-Length AND blocks Upload-Defer-Length bypass (S-C1)', async () => {
    // Explicit oversize -> 413.
    const overExplicit = await rawChunkedBodylessPost(h.instance.origin, '/api/files/', {
      authorization: `Bearer ${alice.token}`,
      'tus-resumable': '1.0.0',
      'upload-length': String(MAX_BYTES + 1024),
      'upload-metadata': encodeTusMetadata({ filename: 'too-big.bin' }),
    });
    expect(overExplicit.statusCode).toBe(413);

    // Deferred-length bypass attempt (S-C1): either rejected at POST (400/413/501)
    // OR rejected as soon as PATCH exceeds MAX_BYTES.
    const deferCreate = await rawChunkedBodylessPost(h.instance.origin, '/api/files/', {
      authorization: `Bearer ${alice.token}`,
      'tus-resumable': '1.0.0',
      'upload-defer-length': '1',
      'upload-metadata': encodeTusMetadata({ filename: 'defer-bomb.bin' }),
    });
    if (deferCreate.statusCode === 201) {
      const loc = deferCreate.headers.location as string;
      const oversizePayload = Buffer.alloc(MAX_BYTES + 64 * 1024, 0x58);
      const patchBomb = await rawHttpRequest(h.instance.origin, loc, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${alice.token}`,
          'tus-resumable': '1.0.0',
          'upload-offset': '0',
          'upload-length': String(oversizePayload.length),
          'content-type': 'application/offset+octet-stream',
          'content-length': String(oversizePayload.length),
        },
        body: oversizePayload,
      });
      expect([400, 413]).toContain(patchBomb.statusCode);
    } else {
      expect([400, 413, 501]).toContain(deferCreate.statusCode);
    }
  });
});
