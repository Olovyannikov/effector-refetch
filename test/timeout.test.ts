import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { allSettled, createEffect, createStore, createWatch, fork } from 'effector';
import {
  $queryDefaults,
  $queryServer,
  createBarrier,
  createInfiniteQuery,
  createQueryFactory,
  createMutation,
  timeout,
  createQuery,
  createRequestFx,
  isTimeoutError,
} from '../src';

describe('timeout', () => {
  it('fails the run when the request exceeds the deadline', async () => {
    const slowFx = createEffect((): Promise<number> => new Promise((res) => setTimeout(() => res(1), 60)));
    const q = createQuery({ effect: slowFx, timeout: 10 });
    const scope = fork();

    await allSettled(q.start, { scope, params: undefined });

    expect(scope.getState(q.$status)).toBe('fail');
    expect((scope.getState(q.$error) as Error).message).toMatch(/timed out/i);
  });

  it('aborts an abort-aware request on timeout', async () => {
    let aborted = false;
    const fx = createRequestFx<void, number>(
      (_p, { signal }) =>
        new Promise((res) => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
          setTimeout(() => res(1), 60);
        }),
    );
    const q = createQuery({ effect: fx, timeout: 10 });
    const events: string[] = [];
    q.aborted.watch(() => events.push('aborted'));
    q.finished.fail.watch(() => events.push('finished.fail'));
    q.settled.watch(({ status }) => events.push('settled.' + status));
    const scope = fork();

    await allSettled(q.start, { scope, params: undefined });

    expect(aborted).toBe(true);
    expect(isTimeoutError(scope.getState(q.$error))).toBe(true);
    expect(events.sort()).toEqual(['finished.fail', 'settled.fail']);
    expect(scope.getState(q.$status)).toBe('fail');
  });

  it('does not time out a request that completes in time', async () => {
    const fastFx = createEffect((): Promise<number> => new Promise((res) => setTimeout(() => res(42), 5)));
    const q = createQuery({ effect: fastFx, timeout: 100 });
    const scope = fork();

    await allSettled(q.start, { scope, params: undefined });

    expect(scope.getState(q.$status)).toBe('done');
    expect(scope.getState(q.$data)).toBe(42);
  });
});

describe('deadlines on typed effects', () => {
  type Domain = { code: string };
  const slow = () => new Promise<number>((resolve) => setTimeout(() => resolve(1), 50));

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the original deadline through retry filtering, fallback and recovery', async () => {
    const effect = createEffect<void, number, Domain>(slow);
    const filter = vi.fn(() => false);
    const fallback = vi.fn(() => 0);
    const query = createQuery({ effect, timeout: 10, retry: { times: 1, filter }, fallback });
    const recovered = vi.fn();
    const scope = fork();
    createWatch({ unit: query.finished.recovered, scope, fn: recovered });
    const done = allSettled(query.startAsync, { scope });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ status: 'done', value: 0 });
    const error = recovered.mock.calls[0]![0].originalError;
    expect(isTimeoutError(error)).toBe(true);
    expect(filter).toHaveBeenCalledWith(expect.objectContaining({ error }));
    expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ error }));
    expect(scope.getState(query.$error)).toBeNull();
  });

  it('applies store, operator and scope deadlines without changing the original effect', async () => {
    const effect = createEffect<void, number, Domain>(slow);
    const $ms = createStore(0);
    const read = createQueryFactory().createQuery({ effect, timeout: $ms });
    const late = createQuery({ effect });
    expect(timeout(late, 10)).toBe(late);
    const write = createMutation({ effect });
    const scope = fork({ values: [[$ms, 10]] });
    const defaults = fork({ values: [[$queryDefaults, { timeout: 10 }]] });
    const failed = vi.fn();
    createWatch({ unit: effect.fail, scope, fn: failed });

    const runs = [
      [read, scope],
      [late, scope],
      [write, defaults],
    ] as const;
    const pending = runs.map(([op, scope]) => allSettled(op.startAsync, { scope }));
    await vi.runAllTimersAsync();
    const outcomes = await Promise.all(pending);
    for (const [index, [operation, runScope]] of runs.entries()) {
      const error = runScope.getState(operation.$error);
      expect(isTimeoutError(error)).toBe(true);
      expect(outcomes[index]!.status).toBe('fail');
      expect(outcomes[index]!.value).toBe(error);
    }
    expect(failed).not.toHaveBeenCalled();
    const other = fork();
    const success = allSettled(write.mutateAsync, { scope: other });
    await vi.runAllTimersAsync();
    expect(await success).toEqual({ status: 'done', value: 1 });
  });

  it('maps a server barrier timeout without attempting or retrying the write', async () => {
    const run = vi.fn(slow);
    const filter = vi.fn(() => true);
    const write = createQueryFactory({ barrier: createBarrier({ active: true }) }).createMutation({
      effect: createEffect<void, number, Domain>(run),
      retry: { times: 1, filter },
      mapError: ({ error }) => (isTimeoutError(error) ? 'expired' : error.code),
    });
    const scope = fork({ values: [[$queryServer, { barrierTimeout: 10 }]] });
    const done = allSettled(write.mutateAsync, { scope });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ status: 'fail', value: 'expired' });
    expect(scope.getState(write.$error)).toBe('expired');
    expect(run).not.toHaveBeenCalled();
    expect(filter).not.toHaveBeenCalled();
  });

  it('reports the page deadline to the direction store, fail event and async caller', async () => {
    const feed = createInfiniteQuery({
      effect: createEffect<{ params: void; pageParam: number }, number, Domain>(async ({ pageParam }) =>
        pageParam ? slow() : 0,
      ),
      initialPageParam: 0,
      getNextPageParam: () => 1,
      timeout: 10,
    });
    const scope = fork();
    const failed = vi.fn();
    createWatch({ unit: feed.finished.fail, scope, fn: failed });
    await allSettled(feed.start, { scope });
    const done = allSettled(feed.fetchNextAsync, { scope });
    await vi.runAllTimersAsync();
    const error = scope.getState(feed.$nextPageError);
    expect(isTimeoutError(error)).toBe(true);
    expect(await done).toEqual({ status: 'fail', value: error });
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ error, direction: 'next' }));
    expect(scope.getState(feed.$pages)).toEqual([0]);
  });
});
