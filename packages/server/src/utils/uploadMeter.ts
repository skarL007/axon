import { opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';

type Usage = { totalFiles: number; totalSize: number };

// Same flat-file semantics as storageJanitor. Avoid blocking the event loop
// while counting, including the first poll after startup or cache expiry.
async function scan(dir: string): Promise<Usage> {
  const result = { totalFiles: 0, totalSize: 0 };
  const list = await opendir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!list) return result;
  for await (const entry of list) {
    if (!entry.isFile()) continue;
    try {
      const info = await stat(join(dir, entry.name));
      result.totalFiles++;
      result.totalSize += info.size;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return result;
}

export function createUploadMeter(dir: string, now = Date.now) {
  let reading: Promise<Usage> | undefined;
  let expires = 0;
  return () => {
    if (!reading || now() >= expires) {
      expires = Infinity;
      reading = scan(dir).then(result => {
        expires = now() + 60_000;
        return result;
      }, error => {
        reading = undefined;
        throw error;
      });
    }
    return reading;
  };
}
