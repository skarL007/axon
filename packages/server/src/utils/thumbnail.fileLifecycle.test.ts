import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { generateThumbnail, probeImageDimensions, resizeProfileImage } from './thumbnail';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-image-lifecycle-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('real image processing releases source files', () => {
  it('allows tus to move a small cropped photo immediately after metadata processing', async () => {
    const src = path.join(dir, 'staged');
    const dst = path.join(dir, 'avatar.webp');
    const bytes = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#175873' } }).webp().toBuffer();
    fs.writeFileSync(src, bytes);
    expect(await generateThumbnail(src, 'image/webp', dir)).toBeNull();
    expect(await probeImageDimensions(src)).toEqual({ width: 256, height: 256 });
    fs.renameSync(src, dst);
    expect(fs.readFileSync(dst)).toEqual(bytes);
  });

  it('can resize and immediately replace a larger avatar', async () => {
    const src = path.join(dir, 'avatar.webp');
    const bytes = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#175873' } }).webp().toBuffer();
    fs.writeFileSync(src, bytes);
    await resizeProfileImage(src, 'avatar');
    expect(await probeImageDimensions(src)).toEqual({ width: 256, height: 256 });
    fs.renameSync(src, path.join(dir, 'replaced.webp'));
  });
});
