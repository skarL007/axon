import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { sendError } from '../utils/httpErrors.js';
import { parseByteRange } from '../utils/range.js';
import { getDb, schema } from '../db/index.js';
import { eq } from 'drizzle-orm';
import { isSvgOrXmlPayload } from '../utils/safeSharp.js';
import fs from 'fs';
import path from 'path';

const EXT_MIMETYPES: Record<string, string> = {
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.avif': 'image/avif', '.tiff': 'image/tiff', '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.flac': 'audio/flac', '.aac': 'audio/aac', '.opus': 'audio/opus',
  '.pdf': 'application/pdf',
};

function buildAttachmentDisposition(originalName: string): string {
  // Provide a quoted ASCII fallback plus RFC 5987 UTF-8 filename* so spaces
  // and accented characters download with their real name instead of %20/%C3%A3.
  const safeFallback = originalName
    .replace(/[\r\n"\\]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_');
  const rfc5987 = encodeURIComponent(originalName)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${safeFallback || 'download'}"; filename*=UTF-8''${rfc5987}`;
}

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  // Ensure upload directory exists
  if (!fs.existsSync(config.uploadDir)) {
    fs.mkdirSync(config.uploadDir, { recursive: true });
  }

  // GET /api/uploads/:filename - Serve uploaded file
  app.get<{ Params: { filename: string } }>('/api/uploads/:filename', async (request, reply) => {
    const { filename } = request.params;

    // Prevent directory traversal
    const safeName = path.basename(filename);
    const filepath = path.join(config.uploadDir, safeName);

    // Open once and read metadata/bytes from the same handle. A profile image
    // can be replaced or removed while this request is being served.
    let file: Awaited<ReturnType<typeof fs.promises.open>>;
    try {
      file = await fs.promises.open(filepath, 'r');
    } catch (err) {
      reply.header('Cache-Control', 'no-store');
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return sendError(reply, 404, 'file_not_found');
      throw err;
    }

    try {
    const stat = await file.stat();
    if (!stat.isFile()) {
      await file.close();
      reply.header('Cache-Control', 'no-store');
      return sendError(reply, 404, 'file_not_found');
    }

    // Get mimetype from DB, falling back to extension-based lookup for thumbnails/orphans.
    // Normalize away MIME parameters (e.g. `image/svg+xml; charset=utf-8`) before checking.
    const db = getDb();
    const attachment = db.select().from(schema.attachments).where(eq(schema.attachments.filename, safeName)).get();
    const originalName = attachment?.originalName ?? safeName;
    const rawMimetype = attachment?.mimetype
      ?? EXT_MIMETYPES[path.extname(safeName).toLowerCase()]
      ?? 'application/octet-stream';
    const normalizedMimetype = rawMimetype.split(';')[0]!.trim().toLowerCase() || 'application/octet-stream';

    // Support Range requests for audio/video seeking (validate before setting immutable cache)
    const fileSize = stat.size;
    let sniffedSvgOrXml = false;
    if (fileSize > 0) {
      const headerLen = Math.min(512, fileSize);
      const headerBuf = Buffer.alloc(headerLen);
      const { bytesRead } = await file.read(headerBuf, 0, headerLen, 0);
      sniffedSvgOrXml = isSvgOrXmlPayload(headerBuf.subarray(0, bytesRead));
    }

    const isSvgOrXml =
      normalizedMimetype === 'image/svg+xml' ||
      normalizedMimetype === 'application/xml' ||
      normalizedMimetype === 'text/xml' ||
      sniffedSvgOrXml;
    const servedContentType =
      sniffedSvgOrXml && normalizedMimetype.startsWith('image/') && normalizedMimetype !== 'image/svg+xml'
        ? 'application/octet-stream'
        : normalizedMimetype;
    const forceDownload =
      isSvgOrXml ||
      (!servedContentType.startsWith('image/') &&
        !servedContentType.startsWith('video/') &&
        !servedContentType.startsWith('audio/'));

    const rangeHeader = request.headers.range;

    if (rangeHeader) {
      const parsedRange = parseByteRange(rangeHeader, fileSize);
      if (!parsedRange) {
        await file.close();
        reply.header('Cache-Control', 'no-store');
        reply.header('Content-Range', `bytes */${fileSize}`);
        return reply.code(416).send();
      }

      const { start, end } = parsedRange;
      const chunkSize = end - start + 1;

      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      reply.header('Content-Type', servedContentType);
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'");
      reply.header('X-Frame-Options', 'DENY');
      if (forceDownload) {
        reply.header('Content-Disposition', buildAttachmentDisposition(originalName));
      }
      reply.header('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      reply.header('Accept-Ranges', 'bytes');
      reply.header('Content-Length', chunkSize);
      reply.code(206);

      const stream = file.createReadStream({ start, end });
      return reply.send(stream);
    }

    // Set caching and security headers
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header('Content-Type', servedContentType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'");
    reply.header('X-Frame-Options', 'DENY');

    // For non-media files and SVGs/XML, force download instead of inline rendering
    if (forceDownload) {
      reply.header('Content-Disposition', buildAttachmentDisposition(originalName));
    }

    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Length', fileSize);
    const stream = file.createReadStream({ start: 0 });
    return reply.send(stream);
    } catch (err) {
      await file.close();
      // A CDN must never keep a transient failure under the image's immutable URL.
      reply.header('Cache-Control', 'no-store');
      throw err;
    }
  });
}
