import {
  allSettled,
  createStore,
  createWatch,
  fork,
  scopeBind,
  serialize,
  type Scope,
  type Store,
} from 'effector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBarrier, createMutation, createQuery, inMemoryCache, type CacheEntry } from '../src';
import { deferredEffect } from './support/harness';

interface Activity {
  $inFlight: Store<number>;
  $pending: Store<boolean>;
  $fetching: Store<boolean>;
}

function check(scope: Scope, op: Activity, inFlight: number, fetching: boolean) {
  expect(scope.getState(op.$inFlight)).toBe(inFlight);
  expect(scope.getState(op.$pending)).toBe(inFlight > 0);
  expect(scope.getState(op.$fetching)).toBe(fetching);
}

describe('accepted calls and executing attempts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts identical writes separately through reverse settlement, isolated by operation and fork', async () => {
    const calls = deferredEffect<number, string>();
    const save = createMutation({ effect: calls.fx });
    const other = createQuery({ effect: calls.fx });
    const scope = fork();
    const start = scopeBind(save.mutateAsync, { scope });
    const first = start(1);
    const second = start(1);
    check(scope, save, 2, true);
    check(scope, other, 0, false);
    check(fork(), save, 0, false);
    const shape = save['@@unitShape']();
    expect(shape.fetching).toBe(save.$fetching);
    expect(shape.inFlight).toBe(save.$inFlight);
    calls.resolve(1, 'second');
    await second;
    check(scope, save, 1, true);
    calls.reject(0);
    await expect(first).rejects.toThrow();
    check(scope, save, 0, false);
  });

  it('counts queued entries behind a barrier and clears them without an effect on reset', async () => {
    const calls = deferredEffect<number, string>();
    const barrier = createBarrier({ active: true });
    const q = createQuery({ effect: calls.fx, barrier, concurrency: 'QUEUE' });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start(1);
    start(2);
    check(scope, q, 2, false);
    expect(scope.getState(q.$state)).toMatchObject({ inFlight: 2, fetching: false, pending: true });
    scopeBind(barrier.unlock, { scope })();
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 2, true);
    expect(calls.started).toEqual([1]);
    scopeBind(barrier.lock, { scope })();
    calls.resolve(0, 'first');
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 1, false);
    await allSettled(q.reset, { scope });
    check(scope, q, 0, false);
    await allSettled(barrier.unlock, { scope });
    expect(calls.started).toEqual([1]);
  });

  it('counts plain and async dedupe joins through retries without counting attempts', async () => {
    const calls = deferredEffect<void, number>();
    const q = createQuery({ effect: calls.fx, cache: { dedupe: true }, retry: { times: 1, delay: 100 } });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start();
    start();
    check(scope, q, 2, false);
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 2, true);
    calls.reject(0);
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 2, false);
    const joined = scopeBind(q.startAsync, { scope })();
    check(scope, q, 3, false);
    await vi.advanceTimersByTimeAsync(100);
    check(scope, q, 3, true);
    expect(calls.started).toHaveLength(2);
    calls.resolve(1, 42);
    await expect(joined).resolves.toBe(42);
    check(scope, q, 0, false);
  });

  it('keeps fetching while a sibling is running, then waits for the remaining retry', async () => {
    const calls = deferredEffect<number, string>();
    const q = createQuery({ effect: calls.fx, concurrency: 'TAKE_EVERY', retry: { times: 1, delay: 100 } });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start(1);
    start(2);
    calls.reject(0);
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 2, true);
    calls.resolve(1, 'second');
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 1, false);
    await vi.advanceTimersByTimeAsync(100);
    check(scope, q, 1, true);
    calls.reject(2);
    await allSettled(scope);
    check(scope, q, 0, false);
    expect(calls.started).toEqual([1, 2, 1]);
  });

  it('drops every caller sharing a superseded run and ignores a detached cache fill', async () => {
    const calls = deferredEffect<number, string>();
    const q = createQuery({ effect: calls.fx, cache: { dedupe: true, fillOnAbort: true } });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start(1);
    await vi.advanceTimersByTimeAsync(0);
    start(1);
    check(scope, q, 2, true);
    start(2);
    check(scope, q, 1, false);
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 1, true);
    calls.resolve(1, 'second');
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 0, false);
    calls.resolve(0, 'first');
    await allSettled(scope);
    expect(scope.getState(q.$data)).toBe('second');
    check(scope, q, 0, false);
  });

  it('excludes cache reads, cache hits, debounce and prefetch from fetching', async () => {
    const reads = deferredEffect<string, CacheEntry | null>();
    const calls = deferredEffect<number, string>();
    const q = createQuery({
      effect: calls.fx,
      debounce: 50,
      cache: { adapter: { ...inMemoryCache(), get: (key) => reads.fx(key) }, staleAfter: 1000 },
    });
    const scope = fork();
    const fetching: boolean[] = [];
    createWatch({ unit: q.$fetching.updates, scope, fn: (v) => fetching.push(v) });
    const start = scopeBind(q.start, { scope });
    start(1);
    check(scope, q, 1, false);
    reads.resolve(0, { value: 'cached', storedAt: Date.now() });
    await allSettled(scope);
    check(scope, q, 0, false);
    scopeBind(q.prefetch, { scope })(2);
    reads.resolve(1, null);
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 0, false);
    calls.resolve(0, 'warm');
    await allSettled(scope);
    start(3);
    reads.resolve(2, null);
    await vi.advanceTimersByTimeAsync(49);
    check(scope, q, 1, false);
    expect(fetching).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    check(scope, q, 1, true);
    calls.resolve(1, 'third');
    await allSettled(scope);
    check(scope, q, 0, false);
    expect(fetching).toEqual([true, false]);
  });

  it('releases discarded work immediately even if an old transport outlives its replacement', async () => {
    const calls = deferredEffect<number, string>();
    const q = createQuery({ name: 'activity', effect: calls.fx });
    const scope = fork();
    const counts: number[] = [];
    createWatch({ unit: q.$inFlight.updates, scope, fn: (v) => counts.push(v) });
    const start = scopeBind(q.start, { scope });
    start(1);
    start(2);
    check(scope, q, 1, true);
    expect(counts).toEqual([1]);
    const client = fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
    check(client, q, 0, false);
    calls.resolve(1, 'second');
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 0, false);
    start(3);
    calls.resolve(0, 'late');
    await vi.advanceTimersByTimeAsync(0);
    check(scope, q, 1, true);
    scopeBind(q.cancel, { scope })();
    check(scope, q, 0, false);
    calls.resolve(2, 'cancelled');
    await allSettled(scope);
    expect(counts).toEqual([1, 0, 1, 0]);
  });

  it('does not count disabled, mapping failures or TAKE_FIRST rejections', async () => {
    const calls = deferredEffect<number, string>();
    const q = createQuery({
      effect: calls.fx,
      concurrency: 'TAKE_FIRST',
      mapParams: (key: string) => {
        if (!key) throw new Error('bad key');
        return +key;
      },
    });
    const disabled = createMutation({ effect: calls.fx, enabled: createStore(false) });
    const scope = fork();
    await allSettled(disabled.start, { scope, params: 1 });
    check(scope, disabled, 0, false);
    await allSettled(q.start, { scope, params: '' });
    check(scope, q, 0, false);
    const start = scopeBind(q.start, { scope });
    start('1');
    start('2');
    expect(calls.started).toEqual([1]);
    check(scope, q, 1, true);
    calls.resolve(0, 'first');
    await allSettled(scope);
    check(scope, q, 0, false);
  });
});
