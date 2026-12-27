import {
  allSettled,
  createEffect,
  createEvent,
  createStore,
  createWatch,
  fork,
  scopeBind,
  serialize,
} from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { deferredEffect } from './support/harness';
import {
  createContract,
  $queryCache,
  cache,
  createBarrier,
  createQuery,
  dehydrate,
  inMemoryCache,
  ValidationError,
  type CacheAdapter,
} from '../src';

describe('query.cache', () => {
  it('seeds and inspects raw results by public params without running or selecting the query', async () => {
    const handler = vi.fn((id: number) => ({ id, name: 'server' }));
    const effect = createEffect(handler);
    const q = createQuery({
      name: 'profiles',
      effect,
      mapParams: (id: string) => Number(id),
      mapData: ({ result }) => result.name,
      cache: { key: (id) => id.toFixed(), serialize: true },
    });
    const scope = fork();
    const read = scopeBind(q.cache.read, { scope });
    const write = scopeBind(q.cache.write, { scope });
    const remove = scopeBind(q.cache.remove, { scope });
    const lifecycle = vi.fn();
    for (const unit of [q.started, q.settled, q.inspect.cacheHit, q.inspect.cacheMiss])
      createWatch({ unit, scope, fn: lifecycle });
    const original = scope.getState(q.$state);
    expect(await read('1')).toBeNull();
    const value = { id: 1, name: 'seed' };
    await write({ params: '01', value });
    await write({ params: '2', value: { id: 2, name: 'other' } });
    expect(await read('1')).toEqual({ value, storedAt: expect.any(Number), fresh: true });
    await remove('02');
    expect(await read('2')).toBeNull();
    expect(scope.getState(q.$state)).toBe(original);
    expect(lifecycle).not.toHaveBeenCalled();
    const client = fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
    expect(await scopeBind(q.startAsync, { scope: client })('1')).toBe('seed');
    expect(handler).not.toHaveBeenCalled();
  });

  it('distinguishes a cached null from a miss and measures freshness in the calling scope', async () => {
    const ttl = createStore(1000);
    const q = createQuery<void, null>({ handler: () => null, cache: { staleAfter: ttl } });
    const scope = fork({ values: [[ttl, 10]] });
    const read = scopeBind(q.cache.read, { scope });
    const time = vi.spyOn(Date, 'now').mockReturnValue(100);
    try {
      await scopeBind(q.cache.write, { scope })({ params: undefined, value: null });
      expect(await read()).toEqual({ value: null, storedAt: 100, fresh: true });
      time.mockReturnValue(110);
      expect(await read()).toEqual({ value: null, storedAt: 100, fresh: false });
      expect(await scopeBind(q.cache.read, { scope: fork() })()).toBeNull();
    } finally {
      time.mockRestore();
    }
  });

  it('keeps the displayed record when replacing or removing a cached response', async () => {
    const q = createQuery({ handler: (id: number) => id, cache: true });
    const scope = fork();
    const load = scopeBind(q.startAsync, { scope });
    await load(1);
    const original = scope.getState(q.$state);
    await scopeBind(q.cache.write, { scope })({ params: 2, value: 20 });
    await scopeBind(q.cache.remove, { scope })(1);
    expect(scope.getState(q.$state)).toBe(original);
    expect(await load(2)).toBe(20);
  });

  it('checks enabled storage and barrier state before mapping, even with late configuration', async () => {
    const barrier = createBarrier({ active: true });
    const mapParams = vi.fn((id: number) => id);
    const q = createQuery({ effect: createEffect((id: number) => id), mapParams, barrier });
    const access = q.cache;
    const scope = fork();
    const read = scopeBind(access.read, { scope });
    const write = scopeBind(access.write, { scope });
    const remove = scopeBind(access.remove, { scope });
    cache(q);
    expect(q.cache).toBe(access);
    expect(await read(1)).toBeNull();
    await expect(write({ params: 1, value: 1 })).rejects.toThrow();
    await expect(remove(1)).rejects.toThrow();
    expect(mapParams).not.toHaveBeenCalled();
    scopeBind(barrier.unlock, { scope })();
    await write({ params: 1, value: 1 });
    expect((await read(1))?.value).toBe(1);
    cache(q, false);
    expect(await read(1)).toBeNull();
    await expect(write({ params: 1, value: 1 })).rejects.toThrow();
    await expect(remove(1)).rejects.toThrow();
    expect(mapParams).toHaveBeenCalledTimes(2);
  });

  it('shares a namespace only on the chosen adapter and maps with the scoped source', async () => {
    const source = createStore('root');
    const adapter = inMemoryCache();
    const storage = inMemoryCache();
    const build = () =>
      createQuery({
        source,
        effect: createEffect((key: string) => key),
        mapParams: (id: number, user) => user + '/' + id,
        cache: { adapter, namespace: 'shared', key: (key) => key },
      });
    const a = build(),
      b = build();
    const scope = fork({
      values: [
        [$queryCache, storage],
        [source, 'Alice'],
      ],
    });
    const bob = fork({
      values: [
        [$queryCache, storage],
        [source, 'Bob'],
      ],
    });
    await scopeBind(a.cache.write, { scope })({ params: 7, value: 'Ada' });
    expect(dehydrate(adapter)).toEqual([]);
    expect(dehydrate(storage)[0]?.key).toMatch(/Alice\/7$/);
    expect(await scopeBind(b.cache.read, { scope: bob })(7)).toBeNull();
    expect((await scopeBind(b.cache.read, { scope })(7))?.value).toBe('Ada');
    await scopeBind(b.cache.remove, { scope })(7);
    expect(dehydrate(storage)).toEqual([]);
  });

  it('validates writes before mutation and ignores invalid external values', async () => {
    const adapter = inMemoryCache();
    const q = createQuery({
      handler: (id: number) => id,
      contract: createContract<number>({ isData: (n) => typeof n === 'number' && n > 0 }),
      validate: ({ result, params }) => {
        if (result === 3) throw new Error('invalid');
        return result === params;
      },
      cache: { adapter },
    });
    await q.cache.write({ params: 1, value: 1 });
    for (const value of [-1, 2, 3]) {
      await expect(q.cache.write({ params: 1, value })).rejects.toBeInstanceOf(ValidationError);
    }
    expect((await q.cache.read(1))?.value).toBe(1);
    await adapter.set(dehydrate(adapter)[0]!.key, -1, Date.now());
    expect(await q.cache.read(1)).toBeNull();
    expect(q.$error.getState()).toBeNull();
  });

  it('rejects explicit adapter failures without reporting a query failure', async () => {
    const error = new Error('storage');
    const fail = async () => {
      throw error;
    };
    const adapter: CacheAdapter = { ...inMemoryCache(), get: fail, set: fail, remove: fail };
    const q = createQuery({ handler: (id: number) => id, cache: { adapter } });
    await expect(q.cache.read(1)).rejects.toBe(error);
    await expect(q.cache.write({ params: 1, value: 1 })).rejects.toBe(error);
    await expect(q.cache.remove(1)).rejects.toBe(error);
    expect(q.$status.getState()).toBe('initial');
  });

  it('propagates the scoped adapter failure after parsing without writing to the default cache', async () => {
    const error = new Error('storage');
    const adapter: CacheAdapter = {
      ...inMemoryCache(),
      async set() {
        throw error;
      },
    };
    const q = createQuery({
      handler: (id: number) => String(id),
      contract: createContract({ parse: async (raw) => Number(raw) }),
      cache: true,
    });
    const scope = fork({ values: [[$queryCache, adapter]] });
    const write = scopeBind(q.cache.write, { scope });
    await expect(write({ params: 1, value: '42' })).rejects.toBe(error);
    expect(await q.cache.read(1)).toBeNull();
    expect(scope.getState(q.$status)).toBe('initial');
  });

  it.each(['store', 'adapter'])('prevents older prefetches from undoing edits in the %s', async (kind) => {
    const handler = deferredEffect<number, string>();
    const q = createQuery({
      effect: handler.fx,
      cache: kind === 'store' ? true : { adapter: inMemoryCache() },
    });
    const scope = fork();
    const warm = scopeBind(q.prefetch, { scope });
    const read = scopeBind(q.cache.read, { scope });
    warm(1);
    warm(2);
    warm(3);
    await vi.waitFor(() => expect(handler.started).toEqual([1, 2, 3]));
    await scopeBind(q.cache.write, { scope })({ params: 1, value: 'new' });
    await scopeBind(q.cache.remove, { scope })(2);
    handler.resolveAll('old');
    await allSettled(scope);
    expect((await read(1))?.value).toBe('new');
    expect(await read(2)).toBeNull();
    expect((await read(3))?.value).toBe('old');
  });

  it.each(['purge', 'relock', 'write', 'source'])('discards a delayed read across %s', async (action) => {
    const change = createEvent<string>();
    const source = createStore('Alice').on(change, (_, user) => user);
    const purge = createEvent();
    const barrier = createBarrier();
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const get = vi.fn(async () => {
      await wait;
      return { value: 'old', storedAt: 1 };
    });
    const q = createQuery({
      effect: createEffect((key: string) => key),
      barrier,
      source,
      mapParams: (id: number, user) => user + '/' + id,
      cache: { adapter: { ...inMemoryCache(), get }, purge },
    });
    const scope = fork();
    const reading = scopeBind(q.cache.read, { scope })(1);
    expect(get).toHaveBeenCalledOnce();
    if (action === 'purge') scopeBind(purge, { scope })();
    if (action === 'relock') {
      scopeBind(barrier.lock, { scope })();
      scopeBind(barrier.unlock, { scope })();
    }
    if (action === 'write') await scopeBind(q.cache.write, { scope })({ params: 1, value: 'new' });
    if (action === 'source') scopeBind(change, { scope })('Bob');
    finish();
    expect(await reading).toBeNull();
  });

  it('keeps a manual replacement after an earlier foreground request settles', async () => {
    const handler = deferredEffect<number, string>();
    const q = createQuery({ effect: handler.fx, cache: true });
    const scope = fork();
    const load = scopeBind(q.startAsync, { scope });
    const request = load(1);
    await vi.waitFor(() => expect(handler.started).toEqual([1]));
    await scopeBind(q.cache.write, { scope })({ params: 1, value: 'new' });
    handler.resolve(0, 'old');
    expect(await request).toBe('old');
    expect(await load(1)).toBe('new');
    expect(handler.started).toEqual([1]);
  });

  it('orders a queued replacement, removal and purge after an unfinished adapter write', async () => {
    const purge = createEvent();
    const storage = inMemoryCache();
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const adapter: CacheAdapter = {
      ...storage,
      async set(key, value, time) {
        await wait;
        await storage.set(key, value, time);
      },
    };
    const q = createQuery({ handler: (id: number) => id, cache: { adapter, purge } });
    const scope = fork();
    const write = scopeBind(q.cache.write, { scope });
    const first = write({ params: 1, value: 10 });
    const second = write({ params: 2, value: 20 });
    const removing = scopeBind(q.cache.remove, { scope })(1);
    const clearing = allSettled(purge, { scope });
    finish();
    await Promise.all([first, second, removing, clearing]);
    expect(dehydrate(storage)).toEqual([]);
  });

  it('waits for pending adapter writes and resumes in the original fork', async () => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const storage = inMemoryCache();
    const adapter: CacheAdapter = {
      ...storage,
      async set(key, value, time) {
        await wait;
        await storage.set(key, value, time);
      },
    };
    const q = createQuery({ handler: (id: number) => id, cache: true });
    const scope = fork({ values: [[$queryCache, adapter]] });
    const writing = scopeBind(q.cache.write, { scope })({ params: 1, value: 20 });
    const reading = scopeBind(q.cache.read, { scope })(1);
    finish();
    await writing;
    expect((await reading)?.value).toBe(20);
    expect(await q.cache.read(1)).toBeNull();
  });
});
