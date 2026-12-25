import { allSettled, createWatch, fork, is, scopeBind, serialize } from 'effector';
import { describe, it, expect, vi } from 'vitest';
import {
  createBarrier,
  createInfiniteQuery,
  AbortError,
  isAbortError,
  type ConcurrencyStrategy,
} from '../src';
import { deferredEffect } from './support/harness';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function setup(
  options: {
    concurrency?: ConcurrencyStrategy;
    maxPages?: number;
    barrier?: ReturnType<typeof createBarrier>;
    retry?: number;
    cache?: { maxEntries: number };
  } = {},
) {
  const calls = deferredEffect<{ params: string; pageParam: number }, string>();
  const feed = createInfiniteQuery<string, number, string, Error>({
    name: 'async-feed',
    effect: calls.fx,
    initialPageParam: 0,
    getNextPageParam: ({ lastPageParam }) => (lastPageParam < 2 ? lastPageParam + 1 : null),
    getPreviousPageParam: ({ firstPageParam }) => firstPageParam - 1,
    ...options,
  });
  const scope = fork();
  const start = scopeBind(feed.startAsync, { scope });
  const run = (action: 'fetchNextAsync' | 'fetchPreviousAsync' | 'refetchAllAsync') =>
    scopeBind(feed[action], { scope })();
  const warm = scopeBind(feed.prefetchAsync, { scope });
  const load = async () => {
    const initial = start('A');
    calls.resolve(0, 'A0');
    await expect(initial).resolves.toEqual(['A0']);
  };
  return { calls, feed, scope, start, run, warm, load };
}

describe('infinite async triggers', () => {
  it('exposes all async effects through the unit shape and fires the event triggers', async () => {
    const { scope, feed, load } = setup();
    const shape = feed['@@unitShape']();
    for (const action of [
      'startAsync',
      'fetchNextAsync',
      'fetchPreviousAsync',
      'prefetchAsync',
      'refetchAllAsync',
    ] as const) {
      expect(is.effect(feed[action])).toBe(true);
      expect(shape[action]).toBe(feed[action]);
    }
    const seen: string[] = [];
    createWatch({ unit: feed.start, scope, fn: (p) => seen.push(p) });
    await load();
    expect(seen).toEqual(['A']);
  });

  it('returns the window at each commit and settles skipped calls without attaching to active work', async () => {
    const { calls, run, warm, load } = setup();
    await expect(run('refetchAllAsync')).resolves.toBeNull();
    await expect(run('fetchNextAsync')).resolves.toBeNull();
    await load();
    await expect(warm('B')).resolves.toBeNull();
    const next = run('fetchNextAsync');
    const previous = run('fetchPreviousAsync');
    await expect(run('fetchNextAsync')).resolves.toBeNull();
    await expect(run('refetchAllAsync')).resolves.toBeNull();
    calls.resolve(2, 'A-1');
    await expect(previous).resolves.toEqual(['A-1', 'A0']);
    calls.resolve(1, 'A1');
    await expect(next).resolves.toEqual(['A-1', 'A0', 'A1']);
    const last = run('fetchNextAsync');
    calls.resolve(3, 'A2');
    await last;
    await expect(run('fetchNextAsync')).resolves.toBeNull();
    expect(calls.started).toHaveLength(4);
  });

  it('resolves a cache hit without page events and waits until a multi-page reload commits', async () => {
    const { calls, feed, scope, start, run, load } = setup({ cache: { maxEntries: 2 } });
    await load();
    const next = run('fetchNextAsync');
    calls.resolve(1, 'A1');
    await next;
    const b = start('B');
    calls.resolve(2, 'B0');
    await b;
    const done = vi.fn();
    createWatch({ unit: feed.finished.done, scope, fn: done });
    await expect(start('A')).resolves.toEqual(['A0', 'A1']);
    expect(done).not.toHaveBeenCalled();
    const settled = vi.fn();
    const reload = run('refetchAllAsync').then((value) => {
      settled();
      return value;
    });
    calls.resolve(3, 'new0');
    await tick();
    expect(settled).not.toHaveBeenCalled();
    expect(scope.getState(feed.$pages)).toEqual(['A0', 'A1']);
    calls.resolve(4, 'new1');
    await expect(reload).resolves.toEqual(['new0', 'new1']);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it.each(['cancel', 'reset'] as const)(
    'rejects both pending edges immediately on %s and ignores late completions',
    async (action) => {
      const { calls, load, run, feed, scope } = setup();
      await load();
      const pending = Promise.all([
        run('fetchNextAsync').catch((e) => e),
        run('fetchPreviousAsync').catch((e) => e),
      ]);
      scopeBind(feed[action], { scope })();
      for (const error of await pending) {
        expect(isAbortError(error)).toBe(true);
        expect(error.reason).toBe('cancelled');
      }
      calls.resolve(1, 'late');
      calls.reject(2);
      await allSettled(scope);
      expect(scope.getState(feed.$error)).toBeNull();
      expect(scope.getState(feed.$pages)).toEqual(action === 'reset' ? [] : ['A0']);
    },
  );

  it.each(['TAKE_LATEST', 'TAKE_EVERY', 'QUEUE'] as const)(
    'supersedes the previous selection under %s even for identical params',
    async (concurrency) => {
      const { start, calls, scope, feed } = setup({ concurrency });
      const old = start('A').catch((e) => e);
      const current = start('A');
      expect(await old).toMatchObject({ name: 'AbortError', reason: 'superseded' });
      calls.reject(0);
      await tick();
      calls.resolve(1, 'current');
      await expect(current).resolves.toEqual(['current']);
      await allSettled(scope);
      expect(scope.getState(feed.$error)).toBeNull();
    },
  );

  it('rejects a dropped start with the regular TAKE_FIRST reason', async () => {
    const { start, calls } = setup({ concurrency: 'TAKE_FIRST' });
    const first = start('A');
    await expect(start('B')).rejects.toMatchObject({ name: 'AbortError', reason: 'take-first-busy' });
    calls.resolve(0, 'A0');
    await expect(first).resolves.toEqual(['A0']);
  });

  it.each(['resolve', 'reject'] as const)(
    'rejects an obsolete %s when maxPages evicts its boundary',
    async (outcome) => {
      const { run, load, calls } = setup({ maxPages: 1 });
      await load();
      const next = run('fetchNextAsync');
      const previous = run('fetchPreviousAsync').catch((e) => e);
      calls.resolve(1, 'A1');
      await expect(next).resolves.toEqual(['A1']);
      if (outcome === 'resolve') calls.resolve(2, 'late');
      else calls.reject(2);
      expect(await previous).toMatchObject({ name: 'AbortError', reason: 'superseded' });
    },
  );

  it.each(['prefetch', 'reload'] as const)('an event start supersedes async %s', async (mode) => {
    const { run, load, calls, warm, scope, feed } = setup();
    if (mode === 'reload') await load();
    const old = (mode === 'reload' ? run('refetchAllAsync') : warm('A')).catch((e) => e);
    scopeBind(feed.start, { scope })('B');
    expect(await old).toMatchObject({ name: 'AbortError', reason: 'superseded' });
    calls.resolveAll('B0');
    await allSettled(scope);
    expect(scope.getState(feed.$pages)).toEqual(['B0']);
  });

  it('isolates barrier waits and asynchronous callers by scope', async () => {
    const barrier = createBarrier({ active: true });
    const { feed, start, calls, scope } = setup({ barrier });
    const other = fork();
    const a = start('A').catch((e) => e);
    const b = scopeBind(feed.startAsync, { scope: other })('B');
    await allSettled(feed.cancel, { scope });
    expect(await a).toBeInstanceOf(AbortError);
    expect(scope.getState(barrier.$locked)).toBe(true);
    scopeBind(barrier.unlock, { scope: other })();
    await tick();
    expect(calls.started).toEqual([{ params: 'B', pageParam: 0 }]);
    calls.resolve(0, 'B0');
    await expect(b).resolves.toEqual(['B0']);
    expect(JSON.stringify(serialize(scope))).not.toContain('B0');
  });

  it('resolves a background load and keeps in-flight callbacks out of SSR', async () => {
    const { warm, calls, feed, scope } = setup();
    const result = warm('A');
    await expect(warm('B')).resolves.toBeNull();
    expect(serialize(scope)).toEqual({});
    calls.resolve(0, 'first');
    await expect(result).resolves.toEqual(['first']);
    expect(scope.getState(feed.$params)).toBe('A');
    expect(scope.getState(feed.$pages)).toEqual(['first']);
  });

  it('rejects mapped async failures while leaving warm-up failures invisible', async () => {
    const error = Error('fail');
    const mapError = vi.fn(({ error, params }: { error: Error; params: string }) => params + error.message);
    const feed = createInfiniteQuery<string, number, string, Error, string>({
      handler: () => {
        throw error;
      },
      initialPageParam: 0,
      getNextPageParam: () => null,
      mapError,
    });
    const scope = fork();
    const fail = vi.fn();
    createWatch({ unit: feed.finished.fail, scope, fn: fail });
    await allSettled(feed.prefetch, { scope, params: 'silent' });
    expect(mapError).not.toHaveBeenCalled();
    await expect(allSettled(feed.prefetchAsync, { scope, params: 'A' })).resolves.toEqual({
      status: 'fail',
      value: 'Afail',
    });
    expect(scope.getState(feed.$error)).toBeNull();
    expect(scope.getState(feed.$status)).toBe('initial');
    expect(fail).not.toHaveBeenCalled();
    expect(mapError).toHaveBeenCalledTimes(1);
    await expect(allSettled(feed.startAsync, { scope, params: 'B' })).resolves.toEqual({
      status: 'fail',
      value: 'Bfail',
    });
    expect(scope.getState(feed.$error)).toBe('Bfail');
  });

  it('returns the last page failure after retry and preserves the visible window on reload failure', async () => {
    const { feed, scope, load, run, calls } = setup({ retry: 1 });
    await load();
    const error = Error('last');
    const result = run('refetchAllAsync').catch((e) => e);
    calls.reject(1);
    await vi.waitFor(() => expect(calls.started).toHaveLength(3));
    calls.reject(2, error);
    expect(await result).toBe(error);
    expect(scope.getState(feed.$pages)).toEqual(['A0']);
    expect(scope.getState(feed.$error)).toBe(error);
  });
});
