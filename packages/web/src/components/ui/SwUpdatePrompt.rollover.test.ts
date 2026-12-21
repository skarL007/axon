import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// public/sw-rollover.js runs inside the generated service worker. It is plain
// script, so the test evaluates the real file against a fake worker scope.

const SOURCE = readFileSync(path.resolve(import.meta.dirname, '../../../public/sw-rollover.js'), 'utf8');

type LifecycleHandler = (event: { waitUntil: (promise: Promise<unknown>) => void }) => void;

class FakeCache {
  entries = new Map<string, Response>();

  put(request: Request | string, response: Response): Promise<void> {
    const key = typeof request === 'string' ? request : request.url;
    this.entries.set(key, response);
    return Promise.resolve();
  }
}

class FakeCacheStorage {
  names = new Set<string>();
  stores = new Map<string, FakeCache>();
  failWith: Error | null = null;

  has(name: string): Promise<boolean> {
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve(this.names.has(name));
  }

  open(name: string): Promise<FakeCache> {
    if (this.failWith) return Promise.reject(this.failWith);
    this.names.add(name);
    let cache = this.stores.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.stores.set(name, cache);
    }
    return Promise.resolve(cache);
  }

  delete(name: string): Promise<boolean> {
    if (this.failWith) return Promise.reject(this.failWith);
    this.stores.delete(name);
    return Promise.resolve(this.names.delete(name));
  }
}

/** One installed copy of sw-rollover.js: a worker scope with its own handlers. */
class FakeWorkerScope {
  private handlers = new Map<string, LifecycleHandler[]>();
  readonly skipWaiting = vi.fn(() => Promise.resolve());
  readonly location = { href: 'https://axon.test/sw.js' };

  constructor(
    readonly caches: FakeCacheStorage,
    readonly registration: { active: object | null },
  ) {
    new Function('self', SOURCE)(this);
  }

  addEventListener(type: string, handler: LifecycleHandler): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  /** Dispatches a lifecycle event and resolves once every waitUntil settles. */
  async dispatch(type: 'install' | 'activate'): Promise<void> {
    const pending: Promise<unknown>[] = [];
    for (const handler of this.handlers.get(type) ?? []) {
      handler({ waitUntil: (promise) => { pending.push(promise); } });
    }
    await Promise.all(pending);
  }
}

let caches: FakeCacheStorage;

beforeEach(() => {
  caches = new FakeCacheStorage();
});

describe('sw-rollover', () => {
  it('skips waiting when it replaces a worker from before the prompt flow', async () => {
    const scope = new FakeWorkerScope(caches, { active: {} });
    await scope.dispatch('install');
    expect(scope.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('waits for SKIP_WAITING when the active worker already runs the prompt flow', async () => {
    const first = new FakeWorkerScope(caches, { active: {} });
    await first.dispatch('install');
    await first.dispatch('activate');

    const next = new FakeWorkerScope(caches, { active: {} });
    await next.dispatch('install');
    expect(next.skipWaiting).not.toHaveBeenCalled();
  });

  it('does not skip waiting on a first install', async () => {
    const scope = new FakeWorkerScope(caches, { active: null });
    await scope.dispatch('install');
    expect(scope.skipWaiting).not.toHaveBeenCalled();
  });

  it('does not skip waiting on a first install after the desktop app cleared its workers', async () => {
    // The desktop app clears service workers on launch but not Cache Storage,
    // so the marker can outlive the worker that wrote it.
    const earlier = new FakeWorkerScope(caches, { active: null });
    await earlier.dispatch('install');
    await earlier.dispatch('activate');

    const relaunch = new FakeWorkerScope(caches, { active: null });
    await relaunch.dispatch('install');
    expect(relaunch.skipWaiting).not.toHaveBeenCalled();
  });

  it('rolls over once from legacy v3/v4 markers, cleans them up, and stays in prompt mode afterward (v5)', async () => {
    caches.names.add('backspace-sw-protocol-prompt-v3');
    caches.names.add('axon-sw-protocol-prompt-v4');

    const migration = new FakeWorkerScope(caches, { active: {} });
    await migration.dispatch('install');
    expect(migration.skipWaiting).toHaveBeenCalledTimes(1);

    await migration.dispatch('activate');
    expect(caches.names.has('axon-sw-protocol-prompt-v5')).toBe(true);
    expect(caches.names.has('backspace-sw-protocol-prompt-v3')).toBe(false);
    expect(caches.names.has('axon-sw-protocol-prompt-v4')).toBe(false);

    const next = new FakeWorkerScope(caches, { active: {} });
    await next.dispatch('install');
    expect(next.skipWaiting).not.toHaveBeenCalled();
  });

  it('writes a non-empty marker cache with a sentinel entry that workbox precache cleanup does not delete', async () => {
    const scope = new FakeWorkerScope(caches, { active: null });
    await scope.dispatch('activate');
    expect(caches.names.size).toBe(1);
    const [marker] = [...caches.names];
    expect(marker).not.toContain('-precache-');
    const store = caches.stores.get(marker!);
    expect(store).toBeDefined();
    expect(store!.entries.size).toBe(1);
    const sentinel = store!.entries.get('https://axon.test/__axon-sw-marker');
    expect(sentinel).toBeDefined();
    expect(await sentinel!.text()).toBe('1');
  });

  it('does not fail the install when Cache Storage throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    caches.failWith = new Error('quota');
    const scope = new FakeWorkerScope(caches, { active: {} });
    await expect(scope.dispatch('install')).resolves.toBeUndefined();
    await expect(scope.dispatch('activate')).resolves.toBeUndefined();
    expect(scope.skipWaiting).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
