import { allSettled, createWatch, fork, scopeBind, serialize } from 'effector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBarrier, createInfiniteQuery, type ConcurrencyStrategy } from '../src';
import { abortableDeferred, deferredEffect } from './support/harness';

function setup(concurrency?: ConcurrencyStrategy, retry = 0, barrier?: ReturnType<typeof createBarrier>) {
  const calls = deferredEffect<{ params: string; pageParam: number }, string>();
  const feed = createInfiniteQuery<string, number, string, Error>({
    name: 'filtered-feed',
    effect: calls.fx,
    initialPageParam: 0,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 1,
    concurrency,
    barrier,
    retry: { times: retry, delay: 5000 },
  });
  const scope = fork();
  const events: string[] = [];
  createWatch({
    unit: feed.finished.done,
    scope,
    fn: ({ params, direction }) => events.push(params + ' ' + direction),
  });
  createWatch({
    unit: feed.finished.fail,
    scope,
    fn: ({ params, direction }) => events.push(params + ' failed ' + direction),
  });
  const read = () => ({
    params: scope.getState(feed.$params),
    pages: scope.getState(feed.$pages),
    cursors: scope.getState(feed.$pageParams),
    status: scope.getState(feed.$status),
    pending: scope.getState(feed.$pending),
    flags: [
      feed.$isInitialLoading,
      feed.$isFetchingNextPage,
      feed.$isFetchingPreviousPage,
      feed.$isRefetching,
      feed.$isPrefetching,
    ].map((store) => scope.getState(store)),
    errors: [feed.$error, feed.$initialError, feed.$nextPageError, feed.$previousPageError].map((store) =>
      scope.getState(store),
    ),
  });
  const start = scopeBind(feed.start, { scope });
  const run = (action: 'fetchNext' | 'fetchPrevious' | 'refetchAll' | 'reset' | 'cancel') =>
    scopeBind(feed[action], { scope })();
  const load = async () => {
    start('A');
    calls.resolve(0, 'A0');
    await allSettled(scope);
    events.length = 0;
  };
  return { calls, feed, scope, events, read, start, run, load, warm: scopeBind(feed.prefetch, { scope }) };
}

const empty = {
  params: null,
  pages: [],
  cursors: [],
  status: 'initial',
  pending: false,
  flags: [false, false, false, false, false],
  errors: [null, null, null, null],
};
const loaded = (params: string) => ({
  ...empty,
  params,
  pages: [params + '0'],
  cursors: [0],
  status: 'done',
});

describe('infinite query selection, reset and cancellation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const action of ['start', 'fetchNext', 'fetchPrevious', 'refetchAll', 'prefetch'] as const) {
    for (const stop of ['cancel', 'reset'] as const) {
      it.each(['resolve', 'reject'] as const)(
        stop + ' during ' + action + ' detaches a late %s',
        async (outcome) => {
          const { load, calls, read, run, start, warm, events, scope } = setup();
          if (action === 'start') start('A');
          else if (action === 'prefetch') warm('A');
          else {
            await load();
            run(action);
          }
          const index = calls.started.length - 1;
          run(stop);
          const expected =
            stop === 'reset' || action === 'prefetch'
              ? empty
              : action === 'start'
                ? { ...empty, params: 'A' }
                : loaded('A');
          const immediate = read();
          if (outcome === 'resolve') calls.resolve(index, 'stale');
          else calls.reject(index);
          await allSettled(scope);
          expect(read()).toEqual(expected);
          expect(events).toEqual([]);
          expect(immediate).toEqual(expected);
        },
      );
    }
  }

  it.each(['fetchNext', 'fetchPrevious', 'refetchAll'] as const)(
    'TAKE_EVERY ignores a stale %s error after a new start',
    async (action) => {
      const { load, calls, read, run, start, events, scope } = setup('TAKE_EVERY');
      await load();
      run(action);
      start('B');
      calls.resolve(2, 'B0');
      await vi.advanceTimersByTimeAsync(0);
      const beforeLate = read();
      calls.reject(1);
      await allSettled(scope);
      expect(read()).toEqual(loaded('B'));
      expect(events).toEqual(['B initial']);
      expect(beforeLate).toEqual(loaded('B'));
    },
  );

  it('TAKE_FIRST keeps the accepted filter when a competing start is dropped', async () => {
    const { calls, read, start, events, scope } = setup('TAKE_FIRST');
    start('A');
    start('B');
    expect(calls.started).toEqual([{ params: 'A', pageParam: 0 }]);
    calls.resolve(0, 'A0');
    await allSettled(scope);
    expect(read()).toEqual(loaded('A'));
    expect(events).toEqual(['A initial']);
  });

  it('TAKE_FIRST keeps the loaded window during an append and a dropped start', async () => {
    const { load, calls, read, start, run, scope } = setup('TAKE_FIRST');
    await load();
    run('fetchNext');
    start('B');
    calls.resolve(1, 'A1');
    await allSettled(scope);
    expect(read()).toEqual({ ...loaded('A'), pages: ['A0', 'A1'], cursors: [0, 1] });
  });

  it('TAKE_EVERY rejects the old run even if a filter is selected again', async () => {
    const { calls, read, start, events, scope } = setup('TAKE_EVERY');
    start('A');
    start('B');
    start('A');
    calls.resolve(2, 'A0');
    await vi.advanceTimersByTimeAsync(0);
    calls.resolve(0, 'stale A');
    calls.reject(1);
    await allSettled(scope);
    expect(events).toEqual(['A initial']);
    expect(read()).toEqual(loaded('A'));
  });

  it('QUEUE executes in order but publishes only the selected filter', async () => {
    const { calls, read, start, events, scope } = setup('QUEUE');
    start('A');
    start('B');
    expect(calls.started).toHaveLength(1);
    calls.resolve(0, 'old');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.started[1]).toEqual({ params: 'B', pageParam: 0 });
    const waiting = read();
    calls.resolve(1, 'B0');
    await allSettled(scope);
    expect(waiting).toMatchObject({ params: 'B', pages: [], pending: true, status: 'pending' });
    expect(events).toEqual(['B initial']);
    expect(read()).toEqual(loaded('B'));
  });

  it('does not request the rest of an obsolete reload window', async () => {
    const { load, calls, read, run, start, scope } = setup();
    await load();
    run('fetchNext');
    calls.resolve(1, 'A1');
    await allSettled(scope);
    run('refetchAll');
    start('B');
    calls.resolve(3, 'B0');
    calls.resolve(2, 'old');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.started).toHaveLength(4);
    expect(read()).toEqual(loaded('B'));
  });

  it('cancelling a new selection never restores the old filter, including after hydration', async () => {
    const { load, calls, start, read, run, scope, feed } = setup();
    await load();
    start('B');
    run('cancel');
    expect(read()).toEqual({ ...empty, params: 'B' });
    calls.resolve(1, 'late');
    await allSettled(scope);
    const client = fork({ values: serialize(scope) });
    expect(client.getState(feed.$params)).toBe('B');
    expect(client.getState(feed.$pages)).toEqual([]);
    expect(client.getState(feed.$status)).toBe('initial');
    expect(client.getState(feed.$pending)).toBe(false);
  });

  it('cancel releases TAKE_FIRST immediately and a stale completion cannot end the retry', async () => {
    const { load, calls, read, run, scope, events, feed } = setup('TAKE_FIRST');
    await load();
    run('fetchNext');
    expect(feed['@@unitShape']().cancel).toBe(feed.cancel);
    scopeBind(feed['@@unitShape']().cancel, { scope })();
    run('fetchNext');
    expect(calls.started[2]).toEqual({ params: 'A', pageParam: 1 });
    calls.resolve(1, 'stale');
    await vi.advanceTimersByTimeAsync(0);
    expect(read()).toMatchObject({ pending: true, pages: ['A0'] });
    calls.resolve(2, 'A1');
    await allSettled(scope);
    expect(read()).toEqual({ ...loaded('A'), pages: ['A0', 'A1'], cursors: [0, 1] });
    expect(events).toEqual(['A next']);
  });

  it('cancel restores the settled error after retrying a failed direction', async () => {
    const { load, calls, read, run, scope } = setup();
    await load();
    run('fetchPrevious');
    calls.reject(1, Error('previous failed'));
    await allSettled(scope);
    const failed = read();
    run('fetchPrevious');
    expect(read().errors).toEqual(empty.errors);
    run('cancel');
    expect(read()).toEqual(failed);
    calls.resolve(2, 'late');
    await allSettled(scope);
    expect(read()).toEqual(failed);
  });

  it('cancel drops a partial reload without scheduling the remaining cursors', async () => {
    const { load, calls, read, run, scope } = setup();
    await load();
    for (const index of [1, 2]) {
      run('fetchNext');
      calls.resolve(index, 'A' + index);
      await allSettled(scope);
    }
    const before = read();
    run('refetchAll');
    calls.resolve(3, 'replacement');
    await vi.advanceTimersByTimeAsync(0);
    run('cancel');
    calls.resolve(4, 'late');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.started).toHaveLength(5);
    expect(read()).toEqual(before);
  });

  it('cancel aborts only transports in the calling scope', async () => {
    const calls = abortableDeferred<{ params: string; pageParam: number }, string>();
    const feed = createInfiniteQuery<string, number, string>({
      effect: calls.fx,
      initialPageParam: 0,
      getNextPageParam: () => null,
    });
    const first = fork();
    const second = fork();
    scopeBind(feed.prefetch, { scope: first })('A');
    scopeBind(feed.start, { scope: second })('B');
    scopeBind(feed.cancel, { scope: first })();
    expect(calls.signals.map((s) => s.aborted)).toEqual([true, false]);
    calls.resolve(1, 'B0');
    await Promise.all([allSettled(first), allSettled(second)]);
    expect(first.getState(feed.$pages)).toEqual([]);
    expect(second.getState(feed.$pages)).toEqual(['B0']);
  });

  it.each(['reset', 'cancel'] as const)('%s releases the reload retry timer', async (stop) => {
    const { load, calls, read, run, scope } = setup('QUEUE', 1);
    await load();
    run('refetchAll');
    calls.reject(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    run(stop);
    expect(vi.getTimerCount()).toBe(0);
    await allSettled(scope);
    expect(calls.started).toHaveLength(2);
    expect(read()).toEqual(stop === 'reset' ? empty : loaded('A'));
  });

  it.each(['reset', 'cancel'] as const)(
    '%s detaches barrier waiters before they reach the transport',
    async (stop) => {
      const barrier = createBarrier({ active: true });
      const { calls, read, run, start, warm, scope } = setup('TAKE_FIRST', 0, barrier);
      warm('A');
      run(stop);
      start('B');
      run(stop);
      scopeBind(barrier.unlock, { scope })();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.started).toEqual([]);
      expect(read()).toEqual(stop === 'reset' ? empty : { ...empty, params: 'B' });
    },
  );

  it('only serializes the selected result when an older TAKE_EVERY request settles last', async () => {
    const { calls, read, start, feed, scope } = setup('TAKE_EVERY');
    start('A');
    start('B');
    calls.resolve(1, 'B0');
    await vi.advanceTimersByTimeAsync(0);
    calls.resolve(0, 'private-old-page');
    await allSettled(scope);
    expect(read()).toEqual(loaded('B'));
    const values = serialize(scope);
    expect(JSON.stringify(values)).not.toContain('private-old-page');
    const client = fork({ values });
    expect(client.getState(feed.$pages)).toEqual(['B0']);
    expect(client.getState(feed.$params)).toBe('B');
    expect(client.getState(feed.$status)).toBe('done');
  });

  it('an obsolete reload cannot end a newer reload or publish its failure', async () => {
    const { load, calls, read, run, start, events, scope } = setup('TAKE_FIRST');
    await load();
    run('refetchAll');
    start('B');
    calls.resolve(2, 'B0');
    await vi.advanceTimersByTimeAsync(0);
    run('refetchAll');
    calls.reject(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(read()).toMatchObject({
      params: 'B',
      pages: ['B0'],
      pending: true,
      flags: [false, false, false, true, false],
    });
    calls.resolve(3, 'B fresh');
    await allSettled(scope);
    expect(events).toEqual(['B initial']);
    expect(read()).toEqual({ ...loaded('B'), pages: ['B fresh'] });
  });

  it('a stale prefetch cannot block or terminate a second warm-up', async () => {
    const { calls, read, run, warm, events, scope } = setup();
    warm('A');
    run('reset');
    warm('B');
    calls.reject(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(read()).toMatchObject({ pending: false, flags: [false, false, false, false, true] });
    calls.resolve(1, 'B0');
    await allSettled(scope);
    expect(read()).toEqual(loaded('B'));
    expect(events).toEqual([]);
  });

  it.each(['reset', 'cancel'] as const)(
    '%s clears queued starts and runs the next filter immediately',
    async (stop) => {
      const { calls, read, start, run, scope, events } = setup('QUEUE');
      start('A');
      start('B');
      run(stop);
      start('C');
      expect(calls.started.map(({ params }) => params)).toEqual(['A', 'C']);
      calls.resolve(1, 'C0');
      calls.reject(0);
      await allSettled(scope);
      expect(events).toEqual(['C initial']);
      expect(read()).toEqual(loaded('C'));
    },
  );

  it('only surfaces intermediate retry errors for the selected request', async () => {
    const calls = deferredEffect<{ params: string; pageParam: number }, string>();
    const feed = createInfiniteQuery<string, number, string, Error>({
      effect: calls.fx,
      initialPageParam: 0,
      getNextPageParam: () => null,
      concurrency: 'TAKE_EVERY',
      retry: { times: 1, delay: 100, suppressIntermediateErrors: false },
    });
    const scope = fork();
    const start = scopeBind(feed.start, { scope });
    start('A');
    start('B');
    calls.reject(0, Error('old'));
    await vi.advanceTimersByTimeAsync(0);
    expect(scope.getState(feed.$error)).toBeNull();
    calls.reject(1, Error('B retry'));
    await vi.advanceTimersByTimeAsync(0);
    expect(scope.getState(feed.$error)?.message).toBe('B retry');
    expect(scope.getState(feed.$status)).toBe('pending');
    await vi.advanceTimersByTimeAsync(100);
    calls.resolveAll('ok');
    await allSettled(scope);
    expect(scope.getState(feed.$error)).toBeNull();
  });

  it('aborts a warm-up and times out each reload attempt without replacing the window', async () => {
    const calls = abortableDeferred<{ params: string; pageParam: number }, string>();
    const feed = createInfiniteQuery<string, number, string>({
      effect: calls.fx,
      initialPageParam: 0,
      getNextPageParam: () => null,
      timeout: 100,
      retry: 1,
    });
    const scope = fork();
    scopeBind(feed.prefetch, { scope })('A');
    scopeBind(feed.start, { scope })('B');
    expect(calls.signals[0].aborted).toBe(true);
    calls.resolve(1, 'B0');
    await allSettled(scope);
    scopeBind(feed.refetchAll, { scope })();
    await vi.advanceTimersByTimeAsync(202);
    await allSettled(scope);
    expect(calls.signals.map((s) => s.aborted)).toEqual([true, false, true, true]);
    expect(scope.getState(feed.$pages)).toEqual(['B0']);
    expect(scope.getState(feed.$status)).toBe('fail');
    expect(scope.getState(feed.$isRefetching)).toBe(false);
  });
});
