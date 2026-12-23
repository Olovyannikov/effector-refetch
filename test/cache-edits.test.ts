import { allSettled, createEffect, createEvent, createStore, fork, scopeBind, serialize } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import {
  $queryCache,
  createMutation,
  createQuery,
  dehydrate,
  inMemoryCache,
  invalidate,
  optimisticUpdate,
  setQueryData,
  update,
  type CacheAdapter,
} from '../src';
import { deferredEffect } from './support/harness';

describe('confirmed edits and cached responses', () => {
  it.each(['setData', 'updateData', 'setQueryData', 'update'] as const)(
    'evicts the current key only on %s',
    async (action) => {
      const handler = vi.fn((id: number) => ({ name: 'server-' + id }));
      const effect = createEffect(handler);
      const q = createQuery({ effect, cache: true, mapData: ({ result }) => result.name });
      const edit = createEvent<string>();
      update({ query: q, on: edit, fn: ({ payload }) => payload });
      const scope = fork();
      const read = scopeBind(q.startAsync, { scope });
      await read(2);
      await read(1);
      if (action === 'setData') await allSettled(q.setData, { scope, params: 'edited' });
      if (action === 'updateData') await allSettled(q.updateData, { scope, params: () => 'edited' });
      if (action === 'setQueryData')
        await allSettled(
          createEffect(() => setQueryData(q, 'edited')),
          { scope },
        );
      if (action === 'update') await allSettled(edit, { scope, params: 'edited' });
      expect(scope.getState(q.$state)).toMatchObject({ data: 'edited', dataParams: 1, status: 'done' });
      expect(handler).toHaveBeenCalledTimes(2);
      await read(2);
      await read(1);
      expect(handler.mock.calls).toEqual([[2], [1], [1]]);
    },
  );
  it('uses the frozen mapped key after the source changes and the next request fails', async () => {
    const adapter = inMemoryCache();
    const change = createEvent<string>();
    const $account = createStore('Alice').on(change, (_, user) => user);
    const effect = createEffect((key: string) => {
      if (key.endsWith('/3')) throw Error('missing');
      return key;
    });
    const q = createQuery({
      effect,
      source: $account,
      mapParams: (id: number, user) => user + '/' + id,
      cache: { adapter, key: (key) => 'custom-' + key },
    });
    const scope = fork();
    await allSettled(q.start, { scope, params: 1 });
    await allSettled(change, { scope, params: 'Bob' });
    await allSettled(q.prefetch, { scope, params: 1 });
    await allSettled(q.start, { scope, params: 3 });
    await allSettled(q.setData, { scope, params: 'edit' });
    expect(scope.getState(q.$state)).toMatchObject({
      status: 'fail',
      dataParams: 1,
      params: 3,
      data: 'edit',
    });
    expect(dehydrate(adapter).map((e) => e.value)).toEqual(['Bob/1']);
  });

  it('evicts the captured key on optimistic success and never evicts on rollback', async () => {
    const adapter = inMemoryCache();
    const q = createQuery({ handler: (key: string) => key, cache: { adapter } });
    const writes = deferredEffect<string, string>();
    const save = createMutation({ effect: writes.fx });
    optimisticUpdate({ query: q, on: save, update: ({ params }) => params });
    const scope = fork();
    const read = scopeBind(q.startAsync, { scope });
    const mutate = scopeBind(save.mutateAsync, { scope });
    const values = () =>
      dehydrate(adapter)
        .map((e) => e.value)
        .sort();
    await read('A');
    const pending = mutate('temp');
    await read('B');
    expect(values()).toEqual(['A', 'B']);
    writes.resolve(0, 'ok');
    await pending;
    expect(values()).toEqual(['B']);
    expect(scope.getState(q.$data)).toBe('B');
    const next = mutate('draft');
    writes.reject(1);
    await expect(next).rejects.toThrow();
    expect(scope.getState(q.$data)).toBe('B');
    expect(values()).toEqual(['B']);
  });

  it('does not guess a key for initial data, prefetch-only data, or edits after reset', async () => {
    const adapter = inMemoryCache();
    const q = createQuery<void, string>({ handler: () => 'server', cache: { adapter } });
    const scope = fork();
    await allSettled(q.prefetch, { scope });
    await allSettled(q.setData, { scope, params: 'before' });
    expect(dehydrate(adapter)).toHaveLength(1);
    await allSettled(q.start, { scope });
    await allSettled(q.reset, { scope });
    await allSettled(q.setData, { scope, params: 'reset' });
    expect(dehydrate(adapter)).toHaveLength(1);
    await allSettled(q.start, { scope });
    await allSettled(q.setData, { scope, params: null });
    expect(dehydrate(adapter)).toHaveLength(0);
  });

  it('keeps the original owner across SSR without guessing from a changed source', async () => {
    const $account = createStore('Alice', { serialize: 'ignore' });
    const q = createQuery({
      name: 'editSSR',
      effect: createEffect((key: string) => key),
      source: $account,
      mapParams: (id: number, user) => user + '/' + id,
      cache: { serialize: true },
    });
    const server = fork();
    await allSettled(q.start, { scope: server, params: 1 });
    await allSettled($account, { scope: server, params: 'Bob' });
    await allSettled(q.prefetch, { scope: server, params: 1 });
    const snapshot = JSON.parse(JSON.stringify(serialize(server)));
    const client = fork({ values: snapshot });
    await allSettled($account, { scope: client, params: 'Bob' });
    await allSettled(q.setData, { scope: client, params: 'edit' });
    expect(JSON.parse(JSON.stringify(serialize(client)))['er/editSSR/$cache']).toEqual([
      expect.objectContaining({ value: 'Bob/1' }),
    ]);
    expect(snapshot['er/editSSR/$cache']).toHaveLength(2);
  });

  it.each(['store', 'adapter'] as const)(
    'discards a late prefetch without dropping an unrelated fill on the %s',
    async (mode) => {
      const handler = deferredEffect<number, string>();
      const adapter = mode === 'adapter' ? inMemoryCache() : undefined;
      const q = createQuery({
        name: 'fills',
        effect: handler.fx,
        cache: { adapter, serialize: !adapter, staleAfter: 0 },
      });
      const scope = fork();
      const start = scopeBind(q.refresh, { scope });
      start(1);
      handler.resolve(0, 'first');
      await allSettled(scope);
      const prefetch = scopeBind(q.prefetch, { scope });
      prefetch(1);
      prefetch(2);
      await vi.waitFor(() => expect(handler.started).toEqual([1, 1, 2]));
      scopeBind(q.setData, { scope })('edited');
      handler.resolve(1, 'old');
      handler.resolve(2, 'other');
      await allSettled(scope);
      const entries = adapter
        ? dehydrate(adapter)
        : JSON.parse(JSON.stringify(serialize(scope)))['er/fills/$cache'];
      expect(entries).toEqual([expect.objectContaining({ value: 'other' })]);
    },
  );

  it('keeps new callers from joining an earlier same-key refresh after an edit', async () => {
    const handler = deferredEffect<number, string>();
    const q = createQuery({
      effect: handler.fx,
      cache: { dedupe: true, fillOnAbort: true },
      concurrency: 'TAKE_LATEST',
    });
    const scope = fork();
    const refresh = scopeBind(q.refresh, { scope });
    refresh(1);
    handler.resolve(0, 'first');
    await allSettled(scope);
    refresh(1);
    scopeBind(q.setData, { scope })('edit');
    refresh(1);
    expect(handler.started).toEqual([1, 1, 1]);
    handler.resolve(2, 'new');
    handler.resolve(1, 'old');
    await allSettled(scope);
    await allSettled(q.start, { scope, params: 1 });
    expect(scope.getState(q.$data)).toBe('new');
  });

  it('discards a delayed shared hit for the edited key', async () => {
    const inner = inMemoryCache();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: CacheAdapter = {
      ...inner,
      async get(key) {
        const entry = inner.get(key);
        await wait;
        return entry;
      },
    };
    const cache = { adapter, namespace: 'shared' };
    const a = createQuery({ handler: (id: number) => 'old' + id, cache });
    const b = createQuery({ handler: (id: number) => 'new' + id, cache });
    const scope = fork();
    await allSettled(a.refresh, { scope, params: 1 });
    const load = allSettled(b.start, { scope, params: 1 });
    const edit = allSettled(a.setData, { scope, params: 'edit' });
    release();
    await Promise.all([load, edit]);
    expect(scope.getState(b.$data)).toBe('new1');
    expect(dehydrate(adapter)).toEqual([]);
  });

  it.each(['optimistic', 'direct'] as const)(
    'caches a refetch triggered by the same mutation as the %s edit',
    async (kind) => {
      let calls = 0;
      const q = createQuery<void, number>({ handler: () => ++calls, cache: true });
      const save = createMutation({ effect: createEffect(() => 1) });
      invalidate({ on: save, refetch: q });
      if (kind === 'optimistic') optimisticUpdate({ query: q, on: save, update: () => 10 });
      else update({ query: q, on: save, fn: () => 10 });
      const scope = fork();
      await allSettled(q.start, { scope });
      await allSettled(save.mutate, { scope });
      expect(scope.getState(q.$data)).toBe(2);
      await allSettled(q.start, { scope });
      expect(calls).toBe(2);
    },
  );

  it('bypasses a failed removal only for that key until the next successful write', async () => {
    const inner = inMemoryCache();
    const adapter: CacheAdapter = {
      ...inner,
      remove: async () => {
        throw Error('remove failed');
      },
    };
    let calls = 0;
    const q = createQuery({ handler: (id: number) => id + '-' + ++calls, cache: { adapter } });
    const scope = fork();
    const read = scopeBind(q.startAsync, { scope });
    await read(2);
    await read(1);
    await allSettled(q.setData, { scope, params: 'edit' });
    expect(await read(2)).toBe('2-1');
    expect(await read(1)).toBe('1-3');
    expect(await read(1)).toBe('1-3');
  });

  it('does not evict an identically keyed record in a replacement adapter', async () => {
    const a = inMemoryCache();
    const b = inMemoryCache();
    const q = createQuery({ handler: (id: number) => id, cache: true });
    const scope = fork({ values: [[$queryCache, a]] });
    await allSettled(q.start, { scope, params: 1 });
    await allSettled($queryCache, { scope, params: b });
    await allSettled(q.prefetch, { scope, params: 1 });
    await allSettled(q.setData, { scope, params: 10 });
    expect(dehydrate(b)).toHaveLength(1);
  });

  it('orders a removal between an earlier async write and the next refresh', async () => {
    const storage = inMemoryCache();
    let finishWrite!: () => void;
    let finishRemove!: () => void;
    const writes = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const removing = new Promise<void>((resolve) => {
      finishRemove = resolve;
    });
    const log: string[] = [];
    const adapter: CacheAdapter = {
      ...storage,
      async set(key, value, time) {
        log.push('set ' + value);
        await writes;
        await storage.set(key, value, time);
      },
      async remove(key) {
        log.push('remove');
        await removing;
        await storage.remove(key);
      },
    };
    let calls = 0;
    const q = createQuery<void, number>({ handler: () => ++calls, cache: { adapter } });
    const scope = fork();
    await scopeBind(q.startAsync, { scope })();
    const pending = allSettled(q.setData, { scope, params: 100 });
    const next = allSettled(q.refresh, { scope });
    expect(log).toEqual(['set 1']);
    finishWrite();
    await vi.waitFor(() => expect(log).toEqual(['set 1', 'remove']));
    finishRemove();
    await Promise.all([pending, next]);
    expect(log).toEqual(['set 1', 'remove', 'set 2']);
    expect(dehydrate(adapter)).toEqual([expect.objectContaining({ value: 2 })]);
  });

  it('preserves the other fork and excludes the selected key from default snapshots', async () => {
    let calls = 0;
    const q = createQuery({
      name: 'private-owner',
      handler: (id: number) => id + '-' + ++calls,
      cache: { key: (id) => 'hidden-' + id },
    });
    const a = fork();
    const b = fork();
    await allSettled(q.start, { scope: a, params: 7 });
    await allSettled(q.start, { scope: b, params: 7 });
    expect(JSON.stringify(serialize(a))).not.toContain('hidden-7');
    await allSettled(q.updateData, { scope: a, params: () => 'edited' });
    await allSettled(q.start, { scope: b, params: 7 });
    expect(b.getState(q.$data)).toBe('7-2');
    await allSettled(q.start, { scope: a, params: 7 });
    expect(a.getState(q.$data)).toBe('7-3');
  });
});
