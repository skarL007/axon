import sharp, { type Sharp, type Metadata } from 'sharp';

// Bound libvips internal thread pool so concurrent image uploads cannot starve
// the Node event loop or exhaust container CPU/memory limits.
sharp.concurrency(2);

/**
 * Maximum pixels per single frame (e.g. 5000x5000 = 25M pixels).
 * Defends against image decompression bombs (pixel floods) without rejecting
 * normal photographs, avatars, banners, or chat uploads.
 */
export const SAFE_SHARP_MAX_PIXELS = 25_000_000;

/**
 * Maximum frames allowed in an animated image (GIF / animated WebP).
 */
export const SAFE_SHARP_MAX_ANIMATED_PAGES = 150;

/**
 * Maximum total decoded pixels across all frames of an animated image
 * (`width * pageHeight * pages`). Because libvips stacks animated frames
 * vertically into a single buffer, this caps worst-case decoded RAM.
 */
export const SAFE_SHARP_MAX_TOTAL_ANIMATED_PIXELS = 50_000_000;

export interface SafeSharpOptions {
  animated?: boolean;
  pages?: number;
}

/**
 * Detect SVG or XML payloads by inspecting leading bytes (case-insensitive,
 * stripping optional UTF-8 BOM). Rejects SVG/XML before libvips/librsvg ever
 * parses the buffer, eliminating XML/SVG parser abuse (XXE/billion-laughs/DoS).
 */
export function isSvgOrXmlPayload(input: Buffer): boolean {
  const head = input
    .subarray(0, Math.min(input.length, 1024))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (!head) return false;
  return (
    head.startsWith('<?xml') ||
    head.startsWith('<svg') ||
    head.startsWith('<!doctype svg') ||
    head.includes('<svg') ||
    head.includes('<!entity')
  );
}

/**
 * Create a hardened `sharp` instance with bounded pixel limits and sequential
 * reads enabled so hostile/corrupt images cannot exhaust server memory.
 * Rejects SVG/XML payloads before passing bytes to sharp.
 */
export function safeSharp(input: Buffer, opts?: SafeSharpOptions): Sharp {
  if (isSvgOrXmlPayload(input)) {
    throw new Error('SVG/XML payloads are not permitted for raster image processing');
  }
  if (opts?.animated) {
    const pages = Math.max(1, Math.min(opts.pages ?? SAFE_SHARP_MAX_ANIMATED_PAGES, SAFE_SHARP_MAX_ANIMATED_PAGES));
    return sharp(input, {
      animated: true,
      pages,
      limitInputPixels: SAFE_SHARP_MAX_TOTAL_ANIMATED_PIXELS,
      sequentialRead: true,
    });
  }
  return sharp(input, {
    limitInputPixels: SAFE_SHARP_MAX_PIXELS,
    sequentialRead: true,
  });
}

/**
 * Explicit allowlist of raster formats permitted for Sharp metadata probing
 * and image processing. Rejects SVG, PDF, or unexpected libvips loaders even
 * if leading-byte sniffing was bypassed.
 */
export const ALLOWED_RASTER_IMAGE_FORMATS = new Set([
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'tiff',
  'heif',
  'bmp',
]);

/**
 * Inspect image header metadata safely without decoding all animated frames.
 * Throws if payload is SVG/XML, single-frame dimensions exceed
 * `SAFE_SHARP_MAX_PIXELS`, or (when `animated: true`) if frame count or total
 * stacked pixel count exceed caps.
 */
export async function probeSafeImageMetadata(
  input: Buffer,
  opts?: { animated?: boolean },
): Promise<Metadata> {
  if (isSvgOrXmlPayload(input)) {
    throw new Error('SVG/XML payloads are not permitted for raster image processing');
  }

  // Read header metadata on page 0 first so an animated bomb with hundreds of
  // frames never allocates a giant stacked pixel buffer just to read metadata.
  const meta = await sharp(input, {
    limitInputPixels: SAFE_SHARP_MAX_PIXELS,
    sequentialRead: true,
  }).metadata();

  if (!meta.format || !ALLOWED_RASTER_IMAGE_FORMATS.has(meta.format)) {
    throw new Error(`Unsupported or non-raster image format: ${meta.format ?? 'unknown'}`);
  }

  const width = meta.width ?? 0;
  const pageHeight = meta.pageHeight ?? meta.height ?? 0;
  const pages = meta.pages ?? 1;

  if (width <= 0 || pageHeight <= 0) {
    throw new Error('Invalid image dimensions');
  }

  if (width * pageHeight > SAFE_SHARP_MAX_PIXELS) {
    throw new Error('Image exceeds maximum allowed pixel count');
  }

  if (opts?.animated && pages > 1) {
    if (pages > SAFE_SHARP_MAX_ANIMATED_PAGES) {
      throw new Error('Animated image exceeds maximum allowed frame count');
    }
    if (width * pageHeight * pages > SAFE_SHARP_MAX_TOTAL_ANIMATED_PIXELS) {
      throw new Error('Animated image exceeds maximum allowed total pixel count');
    }
  }

  return meta;
}
