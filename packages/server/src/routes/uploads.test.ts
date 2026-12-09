import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let uploadDir: string;
let onLookup: () => void;
let mockAttachment: { originalName: string; mimetype: string } | undefined;
let app: FastifyInstance;

vi.mock('../config.js', () => ({ config: { get uploadDir() { return uploadDir; } } }));
vi.mock('../db/index.js', () => ({
  schema: { attachments: { filename: 'filename' } },
  getDb: () => ({
    select: () => ({ from: () => ({ where: () => ({ get: () => { onLookup(); return mockAttachment; } }) }) }),
  }),
}));

beforeEach(async () => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-upload-serving-'));
  onLookup = () => {};
  mockAttachment = undefined;
  fs.writeFileSync(path.join(uploadDir, 'avatar.webp'), 'image-bytes');
  const { uploadRoutes } = await import('./uploads.js');
  app = Fastify();
  await app.register(uploadRoutes);
});

afterEach(async () => {
  await app.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

describe('uploaded profile image serving', () => {
  it('serves the image with immutable caching only on success', async () => {
    const response = await app.inject('/api/uploads/avatar.webp');
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('image-bytes');
    expect(response.headers['cache-control']).toContain('immutable');
  });

  it('keeps the opened image readable if its path is removed during metadata lookup', async () => {
    onLookup = () => fs.unlinkSync(path.join(uploadDir, 'avatar.webp'));
    const response = await app.inject('/api/uploads/avatar.webp');
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('image-bytes');
  });

  it('never caches an error as an immutable image', async () => {
    onLookup = () => { throw new Error('Metadata unavailable'); };
    const response = await app.inject('/api/uploads/avatar.webp');
    expect(response.statusCode).toBe(500);
    expect(response.headers['cache-control'] ?? '').not.toContain('immutable');
  });

  it('returns an uncached 404 for a missing photo', async () => {
    const response = await app.inject('/api/uploads/missing.webp');
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control'] ?? '').not.toContain('immutable');
  });

  it('preserves byte range serving', async () => {
    const response = await app.inject({ url: '/api/uploads/avatar.webp', headers: { range: 'bytes=0-4' } });
    expect(response.statusCode).toBe(206);
    expect(response.headers['content-range']).toBe('bytes 0-4/11');
    expect(response.body).toBe('image');
  });

  it('supports suffix byte ranges and clamps end past EOF', async () => {
    const suffixRes = await app.inject({ url: '/api/uploads/avatar.webp', headers: { range: 'bytes=-5' } });
    expect(suffixRes.statusCode).toBe(206);
    expect(suffixRes.headers['content-range']).toBe('bytes 6-10/11');
    expect(suffixRes.body).toBe('bytes');

    const clampedRes = await app.inject({ url: '/api/uploads/avatar.webp', headers: { range: 'bytes=6-999' } });
    expect(clampedRes.statusCode).toBe(206);
    expect(clampedRes.headers['content-range']).toBe('bytes 6-10/11');
    expect(clampedRes.body).toBe('bytes');
  });

  it('returns uncached 416 for malformed, out-of-bounds, or 0-byte Range requests', async () => {
    for (const badRange of ['bytes=abc-def', 'bytes=99-100', 'bytes=5-2', 'bytes=-0', 'bytes=-']) {
      const res = await app.inject({ url: '/api/uploads/avatar.webp', headers: { range: badRange } });
      expect(res.statusCode).toBe(416);
      expect(res.headers['content-range']).toBe('bytes */11');
      expect(res.headers['cache-control']).toBe('no-store');
    }

    fs.writeFileSync(path.join(uploadDir, 'empty.txt'), '');
    const emptyRange = await app.inject({ url: '/api/uploads/empty.txt', headers: { range: 'bytes=0-0' } });
    expect(emptyRange.statusCode).toBe(416);
    expect(emptyRange.headers['content-range']).toBe('bytes */0');
    expect(emptyRange.headers['cache-control']).toBe('no-store');
  });

  it('sets RFC 5987 Content-Disposition filename* for non-media files with spaces and accents', async () => {
    fs.writeFileSync(path.join(uploadDir, 'doc123.pdf'), '%PDF-1.4');
    mockAttachment = { originalName: 'Relatório final (ação).pdf', mimetype: 'application/pdf' };

    const res = await app.inject('/api/uploads/doc123.pdf');
    expect(res.statusCode).toBe(200);
    const cd = res.headers['content-disposition'] as string;
    expect(cd).toContain('attachment; filename="Relat_rio final (a__o).pdf";');
    expect(cd).toContain("filename*=UTF-8''Relat%C3%B3rio%20final%20%28a%C3%A7%C3%A3o%29.pdf");
  });
});
