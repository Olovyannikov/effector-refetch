import { allSettled, createEvent, createWatch, fork, sample, scopeBind, serialize } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createBarrier, createInfiniteQuery, type ConcurrencyStrategy } from '../src';
import { deferredEffect } from './support/harness';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup(
  options: {
    concurrency?: ConcurrencyStrategy;
    maxPages?: number;
    barrier?: ReturnType<typeof createBarrier>;
    accumulate?: boolean;
    retry?: { times: number; delay: number; suppressIntermediateErrors: boolean };
  } = {},
) {
  const calls = deferredEffect<{ params: string; pageParam: number }, number>();
  const feed = createInfiniteQuery<string, number, number, Error>({
    ...options,
    name: 'two-ends',
    effect: calls.fx,
    initialPageParam: 5,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 1,
  });
  const scope = fork();
  const start = scopeBind(feed.start, { scope });
  const run = (action: 'fetchNext' | 'fetchPrevious' | 'refetchAll' | 'cancel' | 'reset') =>
    scopeBind(feed[action], { scope })();
  start('A');
  calls.resolve(0, 5);
  await allSettled(scope);
  const events: string[] = [];
  createWatch({ scope, unit: feed.finished.done, fn: ({ direction }) => events.push(direction) });
  createWatch({ scope, unit: feed.finished.fail, fn: ({ direction }) => events.push('fail ' + direction) });
  const both = () => {
    run('fetchNext');
    run('fetchPrevious');
  };
  const flags = () =>
    [feed.$isFetchingNextPage, feed.$isFetchingPreviousPage, feed.$pending].map((s) => scope.getState(s));
  const checkWindow = (params: number[], pages = params) => {
    expect(scope.getState(feed.$pages)).toEqual(pages);
    expect(scope.getState(feed.$pageParams)).toEqual(params);
  };
  return { calls, feed, scope, start, run, both, events, flags, checkWindow };
}

describe('parallel infinite query directions', () => {
  it.each(['next', 'previous'])('merges both ends when %s finishes first', async (first) => {
    const { calls, feed, scope, both, run, events, flags, checkWindow } = await setup();
    both();
    both();
    run('refetchAll');
    expect(calls.started.map((p) => p.pageParam)).toEqual([5, 6, 4]);
    expect(flags()).toEqual([true, true, true]);
    const next = first === 'next';
    calls.resolve(next ? 1 : 2, next ? 6 : 4);
    await tick();
    checkWindow(next ? [5, 6] : [4, 5]);
    expect(flags()).toEqual([!next, next, true]);
    expect(scope.getState(feed.$status)).toBe('pending');
    const client = fork({ values: serialize(scope) });
    expect(client.getState(feed.$pending)).toBe(false);
    expect(client.getState(feed.$status)).toBe('done');
    calls.resolve(next ? 2 : 1, next ? 4 : 6);
    await allSettled(scope);
    expect(flags()).toEqual([false, false, false]);
    expect(scope.getState(feed.$status)).toBe('done');
    expect(events).toEqual([first, next ? 'previous' : 'next']);
    checkWindow([4, 5, 6]);
  });

  it('accepts distinct edges fired from one clock and cancels both without publishing late results', async () => {
    const { calls, scope, feed, flags, events, run, checkWindow } = await setup();
    const trigger = createEvent();
    sample({ clock: trigger, target: [feed.fetchPrevious, feed.fetchNext] });
    scopeBind(trigger, { scope })();
    expect(flags()).toEqual([true, true, true]);
    expect(
      calls.started
        .slice(1)
        .map((call) => call.pageParam)
        .sort(),
    ).toEqual([4, 6]);
    run('cancel');
    expect(flags()).toEqual([false, false, false]);
    calls.resolve(1, 4);
    calls.reject(2);
    await allSettled(scope);
    expect(events).toEqual([]);
    checkWindow([5]);
  });

  it('delivers both pages in stream mode and keeps the last completion', async () => {
    const { calls, both, events, scope, checkWindow } = await setup({ accumulate: false });
    both();
    calls.resolve(2, 4);
    await tick();
    calls.resolve(1, 6);
    await allSettled(scope);
    expect(events).toEqual(['previous', 'next']);
    checkWindow([6]);
  });

  it('keeps cursor reservations local to the launching scope', async () => {
    const { calls, scope, feed, run, both, flags } = await setup();
    const second = fork({ values: serialize(scope) });
    both();
    scopeBind(feed.fetchNext, { scope: second })();
    expect(calls.started.map((p) => p.pageParam)).toEqual([5, 6, 4, 6]);
    run('cancel');
    expect(second.getState(feed.$pending)).toBe(true);
    calls.resolveAll(6);
    await Promise.all([allSettled(scope), allSettled(second)]);
    expect(flags()).toEqual([false, false, false]);
    expect(second.getState(feed.$pageParams)).toEqual([5, 6]);
  });

  it('keeps unsuppressed retry failures visible after the other side has settled', async () => {
    const { calls, feed, both, scope, flags, run, checkWindow } = await setup({
      retry: { times: 1, delay: 100, suppressIntermediateErrors: false },
    });
    vi.useFakeTimers();
    try {
      both();
      calls.resolve(1, 6);
      await vi.advanceTimersByTimeAsync(0);
      const error = Error('retry previous');
      calls.reject(2, error);
      await vi.advanceTimersByTimeAsync(0);
      expect(scope.getState(feed.$error)).toBe(error);
      expect(flags()).toEqual([false, true, true]);
      run('fetchPrevious');
      await vi.advanceTimersByTimeAsync(100);
      expect(calls.started.map((p) => p.pageParam)).toEqual([5, 6, 4, 4]);
      calls.resolve(3, 4);
      await allSettled(scope);
      expect(scope.getState(feed.$error)).toBeNull();
      checkWindow([4, 5, 6]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a failed end retry while the other is still loading', async () => {
    const { calls, scope, feed, run, both, flags, events, checkWindow } = await setup();
    both();
    const error = Error('next');
    calls.reject(1, error);
    await tick();
    expect(flags()).toEqual([false, true, true]);
    expect(scope.getState(feed.$nextPageError)).toBe(error);
    run('fetchNext');
    expect(scope.getState(feed.$nextPageError)).toBeNull();
    calls.reject(2, Error('previous'));
    await tick();
    expect(flags()).toEqual([true, false, true]);
    calls.resolve(3, 6);
    await allSettled(scope);
    expect(events).toEqual(['fail next', 'fail previous', 'next']);
    expect(scope.getState(feed.$previousPageError)?.message).toBe('previous');
    checkWindow([5, 6]);
  });

  it.each(['TAKE_LATEST', 'TAKE_EVERY', 'TAKE_FIRST', 'QUEUE'] as const)(
    'preserves %s for a competing start',
    async (concurrency) => {
      const { calls, scope, feed, both, start, events, checkWindow } = await setup({ concurrency });
      both();
      start('B');
      const dropped = concurrency === 'TAKE_FIRST';
      expect(scope.getState(feed.$params)).toBe(dropped ? 'A' : 'B');
      expect(calls.started).toHaveLength(dropped || concurrency === 'QUEUE' ? 3 : 4);
      calls.resolve(1, 6);
      await tick();
      if (concurrency === 'QUEUE') expect(calls.started).toHaveLength(3);
      calls.reject(2);
      await tick();
      if (!dropped) calls.resolve(3, 50);
      await allSettled(scope);
      if (dropped) checkWindow([5, 6]);
      else checkWindow([5], [50]);
      expect(events).toEqual(dropped ? ['next', 'fail previous'] : ['initial']);
    },
  );

  it.each(['cancel', 'reset'] as const)('%s invalidates both directions behind a barrier', async (action) => {
    const barrier = createBarrier();
    const { calls, scope, flags, both, run, events, checkWindow } = await setup({ barrier });
    scopeBind(barrier.lock, { scope })();
    both();
    expect(flags()).toEqual([true, true, true]);
    run(action);
    scopeBind(barrier.unlock, { scope })();
    await allSettled(scope);
    expect(flags()).toEqual([false, false, false]);
    expect(calls.started).toHaveLength(1);
    expect(events).toEqual([]);
    checkWindow(action === 'cancel' ? [5] : []);
  });

  it.each(['next', 'previous'])(
    'ignores a stale opposite result when %s evicts its boundary',
    async (first) => {
      const { calls, scope, run, both, events, checkWindow } = await setup({ maxPages: 2 });
      run('fetchNext');
      calls.resolve(1, 6);
      await allSettled(scope);
      both();
      const next = first === 'next';
      expect(calls.started.map((p) => p.pageParam)).toEqual([5, 6, 7, 4]);
      calls.resolve(next ? 2 : 3, next ? 7 : 4);
      await tick();
      calls.resolve(next ? 3 : 2, next ? 4 : 7);
      await allSettled(scope);
      expect(events).toEqual(['next', first]);
      checkWindow(next ? [6, 7] : [4, 5]);
      run(next ? 'fetchPrevious' : 'fetchNext');
      expect(calls.started[4].pageParam).toBe(next ? 5 : 6);
      calls.resolve(4, next ? 5 : 6);
      await allSettled(scope);
      checkWindow([5, 6]);
    },
  );

  it('discards a late failure after eviction and releases both loading flags', async () => {
    const { calls, scope, feed, both, events, flags, checkWindow } = await setup({ maxPages: 1 });
    both();
    calls.resolve(2, 4);
    await tick();
    calls.reject(1);
    await allSettled(scope);
    expect(events).toEqual(['previous']);
    expect(flags()).toEqual([false, false, false]);
    expect(scope.getState(feed.$nextPageError)).toBeNull();
    expect(scope.getState(feed.$status)).toBe('done');
    checkWindow([4]);
  });

  it('stops a fresh reload if its cursor chain contains a cycle', async () => {
    let cycle = false;
    const calls: number[] = [];
    const feed = createInfiniteQuery<void, number, number>({
      initialPageParam: 0,
      handler: ({ pageParam }) => {
        calls.push(pageParam);
        return pageParam;
      },
      getNextPageParam: ({ lastPage }) => (cycle && lastPage === 1 ? 0 : lastPage + 1),
    });
    const scope = fork();
    await allSettled(feed.start, { scope });
    await allSettled(feed.fetchNext, { scope });
    await allSettled(feed.fetchNext, { scope });
    cycle = true;
    calls.length = 0;
    await allSettled(feed.refetchAll, { scope });
    expect(calls).toEqual([0, 1]);
    expect(scope.getState(feed.$pageParams)).toEqual([0, 1]);
    expect(scope.getState(feed.$hasNextPage)).toBe(false);
  });

  it('deduplicates equivalent JSON cursors across both directions and the retained window', async () => {
    const cursor = { a: 1, b: 2 };
    const effect = deferredEffect<{ params: void; pageParam: typeof cursor }, number>();
    const feed = createInfiniteQuery({
      effect: effect.fx,
      initialPageParam: { a: 0, b: 0 },
      getNextPageParam: () => cursor,
      getPreviousPageParam: () => ({ b: 2, a: 1 }),
    });
    const trigger = createEvent();
    sample({ clock: trigger, target: [feed.fetchNext, feed.fetchPrevious] });
    const scope = fork();
    scopeBind(feed.start, { scope })();
    effect.resolve(0, 0);
    await allSettled(scope);
    scopeBind(trigger, { scope })();
    expect(effect.started).toHaveLength(2);
    effect.resolve(1, 1);
    await allSettled(scope);
    expect(scope.getState(feed.$hasNextPage)).toBe(false);
    expect(scope.getState(feed.$hasPreviousPage)).toBe(false);
    await allSettled(trigger, { scope });
    expect(effect.started).toHaveLength(2);
  });
});
