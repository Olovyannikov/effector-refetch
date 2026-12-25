import { afterEach, describe, expect, it, vi } from 'vitest';
import { allSettled, createEffect, createEvent, createStore, fork, scopeBind, serialize } from 'effector';
import { cache, concurrency, createMutation, createQuery, debounce, retry, timeout } from '../src';

afterEach(() => {
  vi.useRealTimers();
});

describe('operator settings in the active scope', () => {
  it('reads the current retry budget on each failure without sharing it between forks', async () => {
    const stop = createEvent();
    const $times = createStore(0).reset(stop);
    const fail = vi.fn((): number => {
      throw new Error('offline');
    });
    const q = createQuery({ effect: createEffect(fail) });
    retry(q, { times: $times });
    const scope = fork({ values: [[$times, 2]] });
    await allSettled(q.start, { scope });
    expect(fail).toHaveBeenCalledTimes(3);
    await allSettled(q.start, { scope: fork() });
    await allSettled(stop, { scope });
    await allSettled(q.start, { scope });
    expect(fail).toHaveBeenCalledTimes(5);
  });

  it('reads the replacement store after it changes during a request', async () => {
    const stop = createEvent();
    const $enabled = createStore(true).on(stop, () => false);
    const $times = $enabled.map((enabled) => (enabled ? 2 : 0));
    let fail!: (error: Error) => void;
    const pending = new Promise<number>((_, reject) => {
      fail = reject;
    });
    const run = vi.fn(() => pending);
    const q = createQuery({ effect: createEffect(run), retry: { times: createStore(3) } });
    retry(q, { times: $times });
    const scope = fork();
    const done = allSettled(q.start, { scope });
    scopeBind(stop, { scope })();
    fail(new Error('offline'));
    await done;
    expect(run).toHaveBeenCalledOnce();
    expect(scope.getState(q.$status)).toBe('fail');
  });

  it('uses the scoped freshness window for reads, starts and prefetch', async () => {
    const expire = createEvent();
    const $ttl = createStore(0).reset(expire);
    let count = 0;
    const q = createQuery({ effect: createEffect(() => ++count) });
    cache(q, { staleAfter: $ttl });
    const scope = fork({ values: [[$ttl, Infinity]] });
    const read = scopeBind(q.cache.read, { scope });
    await allSettled(q.start, { scope });
    expect(await read()).toMatchObject({ fresh: true });
    await allSettled(q.prefetch, { scope });
    await allSettled(q.start, { scope });
    expect(count).toBe(1);
    await allSettled(expire, { scope });
    expect(await read()).toMatchObject({ fresh: false });
    await allSettled(q.prefetch, { scope });
    await allSettled(q.start, { scope });
    expect(count).toBe(3);
  });

  it('applies a deadline only in the fork that enabled it', async () => {
    vi.useFakeTimers();
    const $ms = createStore(0);
    const q = createQuery({
      effect: createEffect(() => new Promise<number>((resolve) => setTimeout(() => resolve(1), 50))),
    });
    timeout(q, $ms);
    const slow = fork({ values: [[$ms, 10]] });
    const normal = fork();
    const runs = [slow, normal].map((scope) => allSettled(q.start, { scope }));
    await vi.advanceTimersByTimeAsync(60);
    await Promise.all(runs);
    expect(slow.getState(q.$status)).toBe('fail');
    expect(normal.getState(q.$status)).toBe('done');
  });

  it('debounces a mutation using the current fork value', async () => {
    vi.useFakeTimers();
    const $ms = createStore(0);
    const run = vi.fn(() => 1);
    const m = createMutation({ effect: createEffect(run) });
    debounce(m, $ms);
    const scope = fork({ values: [[$ms, 20]] });
    const done = allSettled(m.mutate, { scope });
    await vi.advanceTimersByTimeAsync(19);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(run).toHaveBeenCalledOnce();
  });

  it('replaces an inline strategy and preserves it when configuring only the lane key', async () => {
    const $strategy = createStore<'TAKE_FIRST' | 'TAKE_EVERY'>('TAKE_EVERY');
    const run = vi.fn((id: number) => id);
    const q = createQuery({ effect: createEffect(run), concurrency: createStore('TAKE_EVERY' as const) });
    concurrency(q, { strategy: $strategy });
    concurrency(q, { key: (id) => String(id) });
    const scope = fork({ values: [[$strategy, 'TAKE_FIRST']] });
    await Promise.all([1, 1, 2].map((params) => allSettled(q.start, { scope, params })));
    expect(run.mock.calls).toEqual([[1], [2]]);
  });

  it('replaces inline store settings with constants, including explicit zeros', async () => {
    vi.useFakeTimers();
    const $ms = createStore(20);
    const run = vi.fn(
      () => new Promise<number>((_, reject) => setTimeout(() => reject(new Error('offline')), 30)),
    );
    const q = createQuery({
      effect: createEffect(run),
      timeout: $ms,
      debounce: $ms,
      retry: { times: createStore(1) },
    });
    timeout(q, 0);
    debounce(q, 0);
    retry(q, 0);
    const scope = fork();
    const done = allSettled(q.start, { scope });
    expect(run).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    await done;
    expect(run).toHaveBeenCalledOnce();
    expect(scope.getState(q.$error)).toMatchObject({ message: 'offline' });
  });

  it('replaces cache freshness and retires earlier purge triggers', async () => {
    const old = createEvent();
    const current = createEvent();
    let count = 0;
    const q = createQuery({
      effect: createEffect(() => ++count),
      cache: { staleAfter: createStore(0), purge: old },
    });
    cache(q, { staleAfter: Infinity, purge: current });
    const scope = fork();
    await allSettled(q.start, { scope });
    await allSettled(old, { scope });
    expect(await scopeBind(q.cache.read, { scope })()).toMatchObject({ fresh: true });
    await allSettled(current, { scope });
    expect(await scopeBind(q.cache.read, { scope })()).toBeNull();
  });

  it('disabling a cache detaches its selected key and purge event without touching other users', async () => {
    const logout = createEvent();
    const q = createQuery({
      name: 'replaced',
      handler: (_: void) => 1,
      cache: { serialize: true, purge: logout },
    });
    const sibling = createQuery({ handler: (_: void) => 2, cache: { purge: logout } });
    cache(q, false);
    cache(q);
    const scope = fork();
    await allSettled(q.start, { scope });
    await allSettled(sibling.start, { scope });
    expect(serialize(scope)).not.toHaveProperty('er/replaced/$cacheKey');
    await allSettled(logout, { scope });
    expect(await scopeBind(q.cache.read, { scope })()).toMatchObject({ value: 1 });
    expect(await scopeBind(sibling.cache.read, { scope })()).toBeNull();
    await allSettled(q.reset, { scope });
    expect(scope.getState(q.$status)).toBe('initial');
  });
});
