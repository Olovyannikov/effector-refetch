import { allSettled, createEffect, createEvent, createStore, fork, scopeBind, serialize } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import {
  createQuery,
  createQueryFactory,
  createMutation,
  createInfiniteQuery,
  invalidate,
  invalidateTag,
  optimisticUpdate,
  inMemoryCache,
  type InvalidationPolicy,
} from '../src';
import { deferredEffect } from './support/harness';

const modes = ['explicit', 'factory', 'tag'] as const;
let id = 0;
function model(mode: (typeof modes)[number], policy: InvalidationPolicy = {}) {
  const tag = 'items-' + ++id;
  const factory = createQueryFactory({ cache: true });
  const handler = vi.fn((name: string) => name);
  const query = factory.createQuery({ effect: createEffect(handler), tags: [tag] });
  const changed = createEvent<void>();
  if (mode === 'explicit') invalidate({ on: changed, refetch: query, ...policy });
  const scope = fork();
  const fire = () => {
    if (mode === 'explicit') return allSettled(changed, { scope });
    if (mode === 'factory') return allSettled(factory.invalidate, { scope, params: policy });
    return allSettled(invalidateTag, { scope, params: { tags: [tag], ...policy } });
  };
  return {
    query,
    scope,
    handler,
    fire,
    load: scopeBind(query.startAsync, { scope }),
    read: scopeBind(query.cache.read, { scope }),
    warm: (key: string) => allSettled(query.prefetch, { scope, params: key }),
  };
}

describe.each(modes)('%s invalidation', (mode) => {
  it('clears every key, revalidates the last input, and leaves another fork intact', async () => {
    const { scope, query, handler, load, read, warm, fire } = model(mode);
    const other = fork();
    await allSettled(query.start, { scope: other, params: 'old' });
    await load('old');
    await warm('prefetched');
    await load('current');
    handler.mockClear();
    await fire();
    expect(handler.mock.calls).toEqual([['current']]);
    expect(await read('old')).toBeNull();
    expect(await read('prefetched')).toBeNull();
    expect((await read('current'))?.value).toBe('current');
    expect(scope.getState(query.$stale)).toBe(false);
    expect((await scopeBind(query.cache.read, { scope: other })('old'))?.value).toBe('old');
  });

  it('clears prefetch-only entries without starting an idle query', async () => {
    const { query, scope, handler, read, warm, fire } = model(mode);
    await warm('idle');
    await fire();
    expect(await read('idle')).toBeNull();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$status)).toBe('initial');
    expect(scope.getState(query.$stale)).toBe(false);
  });

  it('can mark the displayed key stale without refetching or discarding other keys', async () => {
    const { query, scope, handler, load, read, fire } = model(mode, { keys: 'current', revalidate: false });
    await load('old');
    await load('current');
    await fire();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(scope.getState(query.$stale)).toBe(true);
    expect(scope.getState(query.$data)).toBe('current');
    expect(await read('current')).toBeNull();
    expect((await read('old'))?.value).toBe('old');
    await load('current');
    expect(handler).toHaveBeenCalledTimes(3);
    expect(scope.getState(query.$stale)).toBe(false);
  });
});

it('uses the captured mapped key after the source changes, without rerunning mapParams', async () => {
  const change = createEvent<string>();
  const source = createStore('A').on(change, (_, x) => x);
  const mapParams = vi.fn((_: void, key: string) => key);
  const q = createQuery({ effect: createEffect((key: string) => key), source, mapParams, cache: true });
  const changed = createEvent();
  invalidate({ on: changed, refetch: q, keys: 'current', revalidate: false });
  const scope = fork();
  await allSettled(q.start, { scope });
  await allSettled(change, { scope, params: 'B' });
  await allSettled(q.prefetch, { scope });
  mapParams.mockClear();
  await allSettled(changed, { scope });
  expect(mapParams).not.toHaveBeenCalled();
  expect((await scopeBind(q.cache.read, { scope })())?.value).toBe('B');
  await allSettled(change, { scope, params: 'A' });
  expect(await scopeBind(q.cache.read, { scope })()).toBeNull();
});

it('does not drop an optimistic edit while invalidating a shared adapter namespace', async () => {
  const calls = deferredEffect<string, string>();
  const write = createMutation({ effect: calls.fx });
  let list = ['old'];
  const q = createQuery({
    effect: createEffect(() => list),
    cache: { adapter: inMemoryCache() },
    tags: ['edits'],
  });
  optimisticUpdate({ query: q, on: write, update: ({ data, params }) => [...(data ?? []), params] });
  const scope = fork();
  await allSettled(q.start, { scope });
  const pending = scopeBind(write.mutateAsync, { scope })('pending');
  list = ['new'];
  scopeBind(invalidateTag, { scope })('edits');
  await vi.waitFor(() => expect(scope.getState(q.$data)).toEqual(['new', 'pending']));
  calls.resolve(0, 'ok');
  await pending;
  expect(scope.getState(q.$data)).toEqual(['new', 'pending']);
  expect(await scopeBind(q.cache.read, { scope })()).toBeNull();
});

it('protects filter and predicate misses even when only a prefetched entry exists', async () => {
  const factory = createQueryFactory({ cache: true });
  const q = factory.createQuery({ effect: createEffect(() => 42) });
  const changed = createEvent();
  invalidate({ on: changed, refetch: q, filter: () => false });
  const scope = fork();
  await allSettled(q.prefetch, { scope });
  await allSettled(changed, { scope });
  await allSettled(factory.invalidate, {
    scope,
    params: {
      predicate: () => {
        throw Error('skip');
      },
    },
  });
  expect((await scopeBind(q.cache.read, { scope })())?.value).toBe(42);
});

it('leaves a tagged infinite window alone when revalidation is disabled', async () => {
  const handler = vi.fn(({ pageParam }: { params: void; pageParam: number }) => pageParam);
  const q = createInfiniteQuery({
    effect: createEffect(handler),
    initialPageParam: 0,
    getNextPageParam: () => 1,
    tags: ['pages'],
  });
  const scope = fork();
  await allSettled(q.start, { scope });
  await allSettled(invalidateTag, { scope, params: { tags: 'pages', revalidate: false } });
  expect(handler).toHaveBeenCalledTimes(1);
  await allSettled(invalidateTag, { scope, params: { tags: 'pages' } });
  expect(handler).toHaveBeenCalledTimes(2);
});

it.each(['all', 'current'] as const)('keeps an earlier response stale after marking %s', async (keys) => {
  const load = deferredEffect<string, string>();
  const q = createQuery({ effect: load.fx, cache: true });
  const changed = createEvent();
  invalidate({ on: changed, refetch: q, keys, revalidate: false });
  const scope = fork();
  const run = scopeBind(q.startAsync, { scope });
  const first = run('A');
  await vi.waitFor(() => expect(load.started).toHaveLength(1));
  load.resolve(0, 'first');
  await first;
  scopeBind(q.refresh, { scope })('A');
  expect(load.started).toHaveLength(2);
  scopeBind(changed, { scope })();
  expect(scope.getState(q.$stale)).toBe(true);
  load.resolve(1, 'old');
  await allSettled(scope);
  expect(await scopeBind(q.cache.read, { scope })('A')).toBeNull();
  expect(scope.getState(q.$stale)).toBe(true);
  const next = run('A');
  await vi.waitFor(() => expect(load.started).toHaveLength(3));
  load.resolve(2, 'new');
  await next;
  expect(scope.getState(q.$stale)).toBe(false);
});

it('revalidates the displayed record after a different input failed', async () => {
  const handler = vi.fn((key: string) => {
    if (key === 'missing') throw Error('missing');
    return key;
  });
  const q = createQuery({
    name: 'invalidated-record',
    effect: createEffect(handler),
    cache: { serialize: true },
  });
  const changed = createEvent();
  invalidate({ on: changed, refetch: q, keys: 'current' });
  const scope = fork();
  await allSettled(q.start, { scope, params: 'visible' });
  await allSettled(q.start, { scope, params: 'missing' });
  const client = fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
  await allSettled(changed, { scope: client });
  expect(handler.mock.calls).toEqual([['visible'], ['missing'], ['visible']]);
  expect(client.getState(q.$status)).toBe('done');
});

it('keeps a pending optimistic layer across automatic cache invalidation', async () => {
  const calls = deferredEffect<string, string>();
  const write = createMutation({ effect: calls.fx });
  let list = ['old'];
  const q = createQuery({ effect: createEffect(() => list), cache: true });
  const changed = createEvent();
  invalidate({ on: changed, refetch: q });
  optimisticUpdate({ query: q, on: write, update: ({ data, params }) => [...(data ?? []), params] });
  const scope = fork();
  await allSettled(q.start, { scope });
  const pending = scopeBind(write.mutateAsync, { scope })('pending').catch((error) => error);
  list = ['new'];
  scopeBind(changed, { scope })();
  await vi.waitFor(() => expect(scope.getState(q.$data)).toEqual(['new', 'pending']));
  calls.reject(0);
  await pending;
  expect(scope.getState(q.$data)).toEqual(['new']);
  expect((await scopeBind(q.cache.read, { scope })())?.value).toEqual(['new']);
});
