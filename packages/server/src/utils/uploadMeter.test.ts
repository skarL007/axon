import { expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUploadMeter } from './uploadMeter.js';

it('shares a scan, skips partial uploads and refreshes after a minute', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-meter-'));
  let now = 0;
  const get = createUploadMeter(root, () => now);
  try {
    await mkdir(join(root, '.tus'));
    await writeFile(join(root, '.tus', 'partial'), 'ignore');
    await writeFile(join(root, 'a.txt'), 'abc');
    const first = get();
    expect(get()).toBe(first);
    expect(await first).toEqual({ totalFiles: 1, totalSize: 3 });
    await writeFile(join(root, 'b.txt'), 'de');
    now = 59_999;
    expect(get()).toBe(first);
    now = 60_000;
    expect(await get()).toEqual({ totalFiles: 2, totalSize: 5 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
