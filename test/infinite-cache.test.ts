import { allSettled, createEvent, createWatch, fork, scopeBind, serialize } from 'effector';
import { describe, expect, it } from 'vitest';
import {
  createBarrier,
  createInfiniteQuery,
  createMutation,
  invalidateTag,
  optimisticUpdate,
  update,
} from '../src';
import { deferredEffect } from './support/harness';

function setup(
  options: { maxEntries?: number; maxPages?: number; barrier?: ReturnType<typeof createBarrier> } = {},
) {
  const calls: string[] = [];
  let version = 0;
  let fail = false;
  const feed = createInfiniteQuery<string, number, string>({
    name: 'windows',
    initialPageParam: 0,
    handler: ({ params, pageParam }) => {
      const key = params + pageParam;
      calls.push(key);
      if (fail) throw Error('offline');
      return key + 'v' + version;
    },
    cache: { maxEntries: options.maxEntries ?? 2 },
    maxPages: options.maxPages,
    barrier: options.barrier,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 1,
    tags: ['feed'],
  });
  const scope = fork();
  const start = (params: string) => allSettled(feed.start, { scope, params });
  const run = (action: 'fetchNext' | 'fetchPrevious' | 'refetchAll' | 'cancel' | 'reset') =>
    allSettled(feed[action], { scope });
  const check = (pages: string[], cursors: number[]) => {
    expect(scope.getState(feed.$pages)).toEqual(pages);
    expect(scope.getState(feed.$pageParams)).toEqual(cursors);
    expect(scope.getState(feed.$status)).toBe('done');
    expect(scope.getState(feed.$pending)).toBe(false);
    expect(scope.getState(feed.$error)).toBeNull();
  };
  return {
    feed,
    scope,
    start,
    run,
    check,
    calls,
    bump: () => version++,
    offline: (value: boolean) => (fail = value),
  };
}

describe('infinite filter cache', () => {
  it('restores a trimmed window and continues from its two boundaries without a transport call', async () => {
    const { feed, scope, start, run, check, calls } = setup({ maxPages: 2 });
    await start('A');
    await run('fetchNext');
    await run('fetchNext');
    await start('B');
    const seen: string[] = [];
    createWatch({ scope, unit: feed.finished.done, fn: ({ page }) => seen.push(page) });
    await start('A');
    expect(calls).toEqual(['A0', 'A1', 'A2', 'B0']);
    expect(seen).toEqual([]);
    check(['A1v0', 'A2v0'], [1, 2]);
    await run('fetchPrevious');
    check(['A0v0', 'A1v0'], [0, 1]);
    await start('B');
    await start('A');
    await run('fetchNext');
    check(['A1v0', 'A2v0'], [1, 2]);
    expect(calls.slice(4)).toEqual(['A0', 'A2']);
  });

  it('evicts the least recently used filter including the selected window in maxEntries', async () => {
    const { start, calls } = setup();
    for (const key of ['A', 'B', 'A', 'C', 'A', 'B']) await start(key);
    expect(calls).toEqual(['A0', 'B0', 'C0', 'B0']);
  });

  it.each([0, -1, 1.5, NaN, Infinity])('disables caching for an invalid capacity %s', async (maxEntries) => {
    const { start, calls } = setup({ maxEntries });
    await start('A');
    await start('A');
    expect(calls).toEqual(['A0', 'A0']);
  });

  it('keys equivalent JSON filters independently of property order', async () => {
    const calls: unknown[] = [];
    const feed = createInfiniteQuery<{ a: number; b: number }, number, number>({
      initialPageParam: 0,
      cache: { maxEntries: 2 },
      handler: ({ params }) => {
        calls.push(params);
        return params.a;
      },
      getNextPageParam: () => null,
    });
    const scope = fork();
    for (const params of [
      { a: 1, b: 2 },
      { a: 3, b: 2 },
      { b: 2, a: 1 },
    ])
      await allSettled(feed.start, { scope, params });
    expect(calls).toHaveLength(2);
    expect(scope.getState(feed.$pages)).toEqual([1]);
  });

  it('keeps caching opt-in and does not share filter entries across operations', async () => {
    const calls: string[] = [];
    const make = (name: string, cache?: { maxEntries: number }) =>
      createInfiniteQuery<void, number, string>({
        name,
        cache,
        initialPageParam: 0,
        getNextPageParam: () => null,
        handler: () => {
          calls.push(name);
          return name;
        },
      });
    const first = make('first', { maxEntries: 1 });
    const second = make('second', { maxEntries: 1 });
    const cold = make('cold');
    const scope = fork();
    for (const feed of [first, second, cold, first, second, cold]) {
      await allSettled(feed.start, { scope });
    }
    expect(calls).toEqual(['first', 'second', 'cold', 'cold']);
  });

  it.each(['TAKE_FIRST', 'QUEUE', 'TAKE_EVERY', 'TAKE_LATEST'] as const)(
    'checks %s before restoring a cached filter',
    async (concurrency) => {
      const calls = deferredEffect<{ params: string; pageParam: number }, string>();
      const feed = createInfiniteQuery({
        effect: calls.fx,
        initialPageParam: 0,
        getNextPageParam: () => null,
        cache: { maxEntries: 2 },
        concurrency,
      });
      const scope = fork();
      const start = scopeBind(feed.start, { scope });
      start('A');
      calls.resolve(0, 'cached');
      await allSettled(scope);
      start('B');
      start('A');
      expect(scope.getState(feed.$pages)).toEqual(
        concurrency === 'QUEUE' || concurrency === 'TAKE_FIRST' ? [] : ['cached'],
      );
      calls.resolveAll('B');
      await allSettled(scope);
      expect(scope.getState(feed.$pages)).toEqual(concurrency === 'TAKE_FIRST' ? ['B'] : ['cached']);
      expect(scope.getState(feed.$pending)).toBe(false);
      expect(calls.started.map((c) => c.params)).toEqual(['A', 'B']);
    },
  );

  it('treats a non-serializable filter as a miss', async () => {
    const calls: bigint[] = [];
    const feed = createInfiniteQuery<bigint, number, number>({
      initialPageParam: 0,
      getNextPageParam: () => null,
      cache: { maxEntries: 2 },
      handler: ({ params }) => {
        calls.push(params);
        return Number(params);
      },
    });
    const scope = fork();
    await allSettled(feed.start, { scope, params: 1n });
    await allSettled(feed.start, { scope, params: 1n });
    expect(calls).toEqual([1n, 1n]);
  });

  it('retains the last good window on failure, replaces it on reload and clears it on reset', async () => {
    const { start, run, calls, check, offline, bump } = setup();
    await start('A');
    await run('fetchNext');
    offline(true);
    await run('refetchAll');
    await start('A');
    check(['A0v0', 'A1v0'], [0, 1]);
    offline(false);
    bump();
    await run('refetchAll');
    await start('B');
    await run('cancel');
    await start('A');
    check(['A0v1', 'A1v1'], [0, 1]);
    await run('reset');
    await start('A');
    await start('B');
    expect(calls).toEqual(['A0', 'A1', 'A0', 'A0', 'A1', 'B0', 'A0', 'B0']);
  });

  it('shares confirmed warm-ups with starts and keeps inactive data out of SSR and other scopes', async () => {
    const { feed, scope, start, run, calls } = setup();
    await allSettled(feed.prefetch, { scope, params: 'secret' });
    await start('secret');
    await run('fetchNext');
    await start('B');
    const wire = JSON.stringify(serialize(scope));
    expect(wire).not.toContain('secret');
    const client = fork({ values: JSON.parse(wire) });
    expect(client.getState(feed.$pages)).toEqual(['B0v0']);
    for (const other of [client, fork()]) await allSettled(feed.start, { scope: other, params: 'secret' });
    await start('secret');
    expect(calls).toEqual(['secret0', 'secret1', 'B0', 'secret0', 'secret0']);
  });

  it('keeps cache hits behind the barrier and lets reset discard a waiting hit', async () => {
    const barrier = createBarrier();
    const { feed, scope, start, calls, check } = setup({ barrier });
    await start('A');
    await start('B');
    const lock = scopeBind(barrier.lock, { scope });
    const unlock = scopeBind(barrier.unlock, { scope });
    const select = scopeBind(feed.start, { scope });
    lock();
    select('A');
    expect(scope.getState(feed.$pages)).toEqual([]);
    expect(scope.getState(feed.$pending)).toBe(true);
    unlock();
    await allSettled(scope);
    check(['A0v0'], [0]);
    lock();
    select('B');
    scopeBind(feed.reset, { scope })();
    unlock();
    await allSettled(scope);
    expect(scope.getState(feed.$pages)).toEqual([]);
    await start('B');
    expect(calls).toEqual(['A0', 'B0', 'B0']);
  });

  it('invalidates current or all keys and keeps mark-only data visible without reusing it', async () => {
    const { scope, start, check, calls, bump } = setup();
    await start('A');
    await start('B');
    bump();
    await allSettled(invalidateTag, { scope, params: { tags: 'feed', keys: 'current', revalidate: false } });
    check(['B0v0'], [0]);
    await start('A');
    check(['A0v0'], [0]);
    await start('B');
    check(['B0v1'], [0]);
    bump();
    await allSettled(invalidateTag, { scope, params: 'feed' });
    check(['B0v2'], [0]);
    await start('B');
    await start('A');
    expect(calls).toEqual(['A0', 'B0', 'B0', 'B0', 'A0']);
  });

  it('repopulates only the current filter after a successful scoped tag refresh', async () => {
    const { scope, start, check, calls, bump } = setup();
    await start('A');
    await start('B');
    bump();
    await allSettled(invalidateTag, { scope, params: { tags: 'feed', keys: 'current' } });
    await start('A');
    check(['A0v0'], [0]);
    await start('B');
    check(['B0v1'], [0]);
    expect(calls).toEqual(['A0', 'B0', 'B0']);
  });

  it('does not revive a stale window when a later append succeeds after a failed refresh', async () => {
    const { scope, start, run, check, calls, bump, offline } = setup();
    await start('A');
    offline(true);
    await allSettled(invalidateTag, { scope, params: 'feed' });
    offline(false);
    bump();
    await run('fetchNext');
    await start('A');
    check(['A0v1'], [0]);
    expect(calls).toEqual(['A0', 'A0', 'A1', 'A0']);
  });

  it('restores a streamed page with its retained param as the new initial result', async () => {
    const feed = createInfiniteQuery<string, number, string>({
      cache: { maxEntries: 2 },
      accumulate: false,
      initialPageParam: 0,
      getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
      handler: ({ params, pageParam }) => params + pageParam,
    });
    const scope = fork();
    await allSettled(feed.start, { scope, params: 'A' });
    await allSettled(feed.fetchNext, { scope });
    await allSettled(feed.start, { scope, params: 'B' });
    const seen: unknown[] = [];
    createWatch({ scope, unit: feed.finished.done, fn: (page) => seen.push(page) });
    await allSettled(feed.start, { scope, params: 'A' });
    expect(seen).toEqual([{ direction: 'initial', params: 'A', page: 'A1', pageParam: 1 }]);
  });

  it('does not repopulate invalidated entries from a late completion', async () => {
    const calls = deferredEffect<{ params: string; pageParam: number }, string>();
    const feed = createInfiniteQuery({
      effect: calls.fx,
      initialPageParam: 0,
      getNextPageParam: () => null,
      tags: ['feed'],
      cache: { maxEntries: 2 },
      concurrency: 'TAKE_EVERY',
    });
    const scope = fork();
    const start = scopeBind(feed.start, { scope });
    start('A');
    start('B');
    scopeBind(invalidateTag, { scope })({ tags: 'feed', revalidate: false });
    calls.resolve(1, 'old B');
    calls.resolve(0, 'late A');
    await allSettled(scope);
    start('A');
    calls.resolveAll('A');
    await allSettled(scope);
    start('B');
    calls.resolveAll('B');
    await allSettled(scope);
    expect(calls.started.map((c) => c.params)).toEqual(['A', 'B', 'A', 'B']);
    expect(scope.getState(feed.$pages)).toEqual(['B']);
  });

  it('evicts confirmed edits by key without caching optimistic projections', async () => {
    const { feed, scope, calls, start, check, bump } = setup();
    const edit = createEvent();
    update({ query: feed, on: edit, fn: () => ['changed'] });
    const save = deferredEffect<string, string>();
    const mutation = createMutation({ effect: save.fx });
    optimisticUpdate({ query: feed, on: mutation, update: ({ data }) => data?.map((p) => p + '!') ?? [] });
    await start('A');
    const select = scopeBind(feed.start, { scope });
    const mutate = scopeBind(mutation.start, { scope });
    mutate('save');
    select('B');
    await new Promise((resolve) => setTimeout(resolve, 0));
    select('A');
    await new Promise((resolve) => setTimeout(resolve, 0));
    check(['A0v0!'], [0]);
    save.reject(0);
    await allSettled(scope);
    check(['A0v0'], [0]);
    mutate('save');
    select('B');
    save.resolve(1, 'saved');
    await allSettled(scope);
    bump();
    await start('A');
    check(['A0v1'], [0]);
    await allSettled(edit, { scope });
    check(['changed'], [0]);
    await start('B');
    await start('A');
    expect(calls).toEqual(['A0', 'B0', 'A0', 'A0']);
  });
});
