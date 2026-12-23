import { allSettled, createEvent, fork } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import {
  $queryCache,
  createBarrier,
  createQuery,
  dehydrate,
  inMemoryCache,
  invalidateTag,
  type CacheAdapter,
} from '../src';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe('purge during cache activity', () => {
  it('clears a write already in progress when the user logs out', async () => {
    const logout = createEvent();
    const writing = gate();
    const finish = gate();
    const storage = inMemoryCache();
    const adapter: CacheAdapter = {
      ...storage,
      async set(key, value, time) {
        writing.open();
        await finish.wait;
        return storage.set(key, value, time);
      },
    };
    const q = createQuery({ handler: (_: void) => 'Alice', cache: { adapter, purge: logout } });
    const scope = fork();
    const load = allSettled(q.start, { scope });
    await writing.wait;
    const clear = allSettled(logout, { scope });
    finish.open();
    await Promise.all([load, clear]);
    expect(dehydrate(adapter)).toEqual([]);
  });

  it('holds reads and writes behind cleanup only on the same adapter and namespace', async () => {
    const logout = createEvent();
    const storage = inMemoryCache();
    const cleaning = gate();
    const finish = gate();
    const adapter: CacheAdapter = Object.freeze({
      ...storage,
      async purgePrefix(prefix: string) {
        cleaning.open();
        await finish.wait;
        for (const { key } of dehydrate(storage)) if (key.startsWith(prefix)) await storage.remove(key);
      },
    });
    const cache = { namespace: 'profile' };
    const a = createQuery({
      handler: (id: number) => (id === 1 ? 'Alice' : 'Bob-2'),
      cache: { ...cache, purge: logout },
    });
    const b = createQuery({ handler: (_id: number) => 'Bob', cache });
    const publicQuery = createQuery({ handler: (_: void) => 'public', cache: true });
    const scope = fork({ values: [[$queryCache, adapter]] });
    await allSettled(a.start, { scope, params: 1 });
    const clear = allSettled(logout, { scope });
    await cleaning.wait;
    const read = allSettled(b.start, { scope, params: 1 });
    const write = allSettled(a.refresh, { scope, params: 2 });
    const unrelated = allSettled(publicQuery.start, { scope });
    const separate = fork({ values: [[$queryCache, inMemoryCache()]] });
    await allSettled(b.start, { scope: separate, params: 1 });
    const during = { public: scope.getState(publicQuery.$data), private: scope.getState(b.$data) };
    finish.open();
    await Promise.all([read, write, clear, unrelated]);
    expect(during).toEqual({ public: 'public', private: null });
    expect(scope.getState(b.$data)).toBe('Bob');
    expect(
      dehydrate(storage)
        .map((e) => e.value)
        .sort(),
    ).toEqual(['Bob', 'Bob-2', 'public']);
  });

  it('keeps a tag refetch after asynchronous removal of the previous result', async () => {
    const storage = inMemoryCache();
    const finish = gate();
    const cleaning = gate();
    const adapter: CacheAdapter = {
      ...storage,
      async remove(key) {
        cleaning.open();
        await finish.wait;
        return storage.remove(key);
      },
    };
    let calls = 0;
    const q = createQuery({ handler: (_: void) => ++calls, tags: ['purge-profile'], cache: { adapter } });
    const scope = fork();
    await allSettled(q.start, { scope });
    const invalidation = allSettled(invalidateTag, { scope, params: 'purge-profile' });
    await cleaning.wait;
    finish.open();
    await invalidation;
    await allSettled(q.start, { scope });
    expect(calls).toBe(2);
    expect(scope.getState(q.$data)).toBe(2);
  });

  it.each(['start', 'prefetch', 'refresh'] as const)(
    'does not refill an automatic cache with a late %s result',
    async (action) => {
      const logout = createEvent();
      const running = gate();
      const finish = gate();
      let calls = 0;
      const q = createQuery({
        handler: async (_: void) => {
          if (++calls > 1) return 'Bob';
          running.open();
          await finish.wait;
          return 'Alice';
        },
        cache: { purge: logout },
      });
      const scope = fork();
      const first = allSettled(q[action], { scope });
      await running.wait;
      const clear = allSettled(logout, { scope });
      finish.open();
      await Promise.all([first, clear]);
      await allSettled(q.start, { scope });
      expect(scope.getState(q.$data)).toBe('Bob');
    },
  );

  it('does not join an earlier request or refill from a superseded run across logout', async () => {
    const logout = createEvent();
    const running = gate();
    const finish = gate();
    const adapter = inMemoryCache();
    let calls = 0;
    const q = createQuery({
      handler: async (_: void) => {
        if (++calls > 1) return 'Bob';
        running.open();
        await finish.wait;
        return 'Alice';
      },
      concurrency: 'TAKE_LATEST',
      cache: { adapter, purge: logout, fillOnAbort: true, dedupe: true },
    });
    const scope = fork();
    const old = allSettled(q.start, { scope });
    await running.wait;
    const clear = allSettled(logout, { scope });
    const next = allSettled(q.start, { scope });
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish.open();
    await Promise.all([old, clear, next]);
    expect(scope.getState(q.$data)).toBe('Bob');
    expect(dehydrate(adapter).map((e) => e.value)).toEqual(['Bob']);
  });

  it('discards a delayed hit purged through another query sharing the namespace', async () => {
    const logout = createEvent();
    const reading = gate();
    const finish = gate();
    const storage = inMemoryCache();
    const adapter: CacheAdapter = {
      ...storage,
      async get(key) {
        const entry = await storage.get(key);
        reading.open();
        await finish.wait;
        return entry;
      },
    };
    const cache = { adapter, namespace: 'shared' };
    const a = createQuery({ handler: (_: void) => 'Alice', cache: { ...cache, purge: logout } });
    const b = createQuery({ handler: (_: void) => 'Bob', cache });
    const scope = fork();
    await allSettled(a.refresh, { scope });
    const load = allSettled(b.start, { scope });
    await reading.wait;
    const clear = allSettled(logout, { scope });
    finish.open();
    await Promise.all([load, clear]);
    expect(scope.getState(b.$data)).toBe('Bob');
    expect(dehydrate(adapter)).toEqual([]);
  });
  it('waits for every removal and bypasses a failed purge until cleanup succeeds', async () => {
    const logout = createEvent();
    const storage = inMemoryCache();
    const removing = gate();
    const finish = gate();
    let fail = true;
    const adapter: CacheAdapter = {
      ...storage,
      dump: undefined,
      async remove(key) {
        if (key.endsWith(':1') && fail) throw new Error('removal failed');
        removing.open();
        await finish.wait;
        return storage.remove(key);
      },
    };
    let user = 'Alice';
    const q = createQuery({ handler: (id: number) => user + id, cache: { adapter, purge: logout } });
    const scope = fork();
    for (const id of [1, 2]) await allSettled(q.start, { scope, params: id });
    let settled = false;
    const clear = allSettled(logout, { scope }).then(() => {
      settled = true;
    });
    await removing.wait;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const early = settled;
    finish.open();
    await clear;
    expect(early).toBe(false);
    user = 'Bob';
    await allSettled(q.start, { scope, params: 1 });
    expect(scope.getState(q.$data)).toBe('Bob1');
    fail = false;
    await allSettled(logout, { scope });
    expect(dehydrate(storage)).toEqual([]);
    await allSettled(q.start, { scope, params: 1 });
    user = 'Carol';
    await allSettled(q.start, { scope, params: 1 });
    expect(scope.getState(q.$data)).toBe('Bob1');
  });

  it('drops prefetches waiting at a barrier when their cache was purged', async () => {
    const logout = createEvent();
    const barrier = createBarrier({ active: true });
    const adapter = inMemoryCache();
    const q = createQuery({ handler: (id: number) => id, barrier, cache: { adapter, purge: logout } });
    const scope = fork();
    const pending = allSettled(q.prefetch, { scope, params: 1 });
    const clear = allSettled(logout, { scope });
    await Promise.all([pending, clear]);
    expect(scope.getState(barrier.$locked)).toBe(true);
    await allSettled(barrier.unlock, { scope });
    expect(dehydrate(adapter)).toEqual([]);
  });

  it('checks the barrier again before reading a namespace that was being cleaned', async () => {
    const logout = createEvent();
    const barrier = createBarrier();
    const cleaning = gate();
    const finish = gate();
    const get = vi.fn(() => null);
    const adapter: CacheAdapter = {
      ...inMemoryCache(),
      get,
      async purgePrefix() {
        cleaning.open();
        await finish.wait;
      },
    };
    const q = createQuery({ handler: (id: number) => id, barrier, cache: { adapter, purge: logout } });
    const scope = fork();
    const clear = allSettled(logout, { scope });
    await cleaning.wait;
    const pending = allSettled(q.start, { scope, params: 1 });
    const lock = allSettled(barrier.lock, { scope });
    finish.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const whileLocked = get.mock.calls.length;
    await allSettled(barrier.unlock, { scope });
    await Promise.all([pending, clear, lock]);
    expect(whileLocked).toBe(0);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('clears keys being read for the first time on an adapter without enumeration', async () => {
    const logout = createEvent();
    const reading = gate();
    const finish = gate();
    let value: string | null = 'Alice';
    const adapter: CacheAdapter = {
      ...inMemoryCache(),
      dump: undefined,
      async get() {
        const previous = value;
        reading.open();
        await finish.wait;
        return previous ? { value: previous, storedAt: Date.now() } : null;
      },
      remove() {
        value = null;
      },
    };
    const q = createQuery({ handler: (_: void) => 'Bob', cache: { adapter, purge: logout } });
    const scope = fork();
    const first = allSettled(q.start, { scope });
    await reading.wait;
    const purge = allSettled(logout, { scope });
    finish.open();
    await Promise.all([first, purge]);
    expect(value).toBeNull();
    await allSettled(q.start, { scope });
    expect(scope.getState(q.$data)).toBe('Bob');
  });

  it('a rejected write does not break the next purge or a later write', async () => {
    const logout = createEvent();
    const writing = gate();
    const finish = gate();
    const storage = inMemoryCache();
    let calls = 0;
    const adapter: CacheAdapter = {
      ...storage,
      async set(key, value, time) {
        await storage.set(key, value, time);
        if (value === 1) {
          writing.open();
          await finish.wait;
          throw new Error('partial write');
        }
      },
    };
    const q = createQuery({ handler: (_: void) => ++calls, cache: { adapter, purge: logout } });
    const scope = fork();
    const first = allSettled(q.start, { scope });
    await writing.wait;
    const clear = allSettled(logout, { scope });
    finish.open();
    await Promise.all([first, clear]);
    expect(dehydrate(storage)).toEqual([]);
    await allSettled(q.start, { scope });
    expect(dehydrate(storage).map((e) => e.value)).toEqual([2]);
  });

  it('keeps both refreshed keys when the same tag clears a shared namespace', async () => {
    const adapter = inMemoryCache();
    let calls = 0;
    const config = {
      cache: { adapter, namespace: 'shared-tag' },
      tags: ['shared-tag'],
      handler: (id: number) => ({ id, revision: ++calls }),
    };
    const a = createQuery(config);
    const b = createQuery(config);
    const scope = fork();
    await allSettled(a.start, { scope, params: 1 });
    await allSettled(b.start, { scope, params: 2 });
    await allSettled(invalidateTag, { scope, params: 'shared-tag' });
    await allSettled(a.start, { scope, params: 1 });
    await allSettled(b.start, { scope, params: 2 });
    expect(calls).toBe(4);
    expect(scope.getState(a.$data)?.id).toBe(1);
    expect(scope.getState(b.$data)?.id).toBe(2);
  });

  it('reserves the write before an adapter callback can trigger logout', async () => {
    const logout = createEvent();
    const storage = inMemoryCache();
    const adapter: CacheAdapter = {
      ...storage,
      async set(key, value, time) {
        logout();
        await Promise.resolve();
        return storage.set(key, value, time);
      },
    };
    const q = createQuery({ handler: (_: void) => 'Alice', cache: { adapter, purge: logout } });
    await allSettled(q.start, { scope: fork() });
    expect(dehydrate(adapter)).toEqual([]);
  });
});
