import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allSettled, createEffect, createWatch, fork, scopeBind } from 'effector';
import { createQuery, inMemoryCache, type CacheEntry } from '../src';
import { deferredEffect } from './support/harness';

describe('request ordering across cache and retry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['hit', 'miss', 'error'] as const)('TAKE_LATEST ignores an older cache %s', async (kind) => {
    const reads = deferredEffect<string, CacheEntry | null>();
    const network = vi.fn((id: string) => 'network ' + id);
    const query = createQuery({
      effect: createEffect(network),
      cache: { adapter: { ...inMemoryCache(), get: (key) => reads.fx(key) } },
    });
    const scope = fork();
    const done: string[] = [];
    const aborted: unknown[] = [];
    createWatch({ unit: query.finished.done, scope, fn: ({ result }) => done.push(result) });
    createWatch({ unit: query.aborted, scope, fn: (e) => aborted.push(e) });
    const start = scopeBind(query.startAsync, { scope });
    const a = start('A').catch((e) => e);
    const b = start('B');
    reads.resolve(1, { value: 'cached B', storedAt: Date.now() });
    expect(await b).toBe('cached B');
    if (kind === 'error') reads.reject(0);
    else reads.resolve(0, kind === 'hit' ? { value: 'cached A', storedAt: Date.now() } : null);
    await allSettled(scope);
    expect(done).toEqual(['cached B']);
    expect(network).not.toHaveBeenCalled();
    expect(aborted).toEqual([{ params: 'A', reason: 'superseded' }]);
    expect(String(await a)).toContain('superseded');
    expect(scope.getState(query.$data)).toBe('cached B');
    expect(scope.getState(query.$params)).toBe('B');
    expect(scope.getState(query.$pending)).toBe(false);
  });

  it('QUEUE waits for the previous cache hit before reading the next key', async () => {
    const reads = deferredEffect<string, CacheEntry | null>();
    const query = createQuery({
      effect: createEffect((id: string) => id),
      cache: { adapter: { ...inMemoryCache(), get: (key) => reads.fx(key) } },
      concurrency: 'QUEUE',
    });
    const scope = fork();
    const start = scopeBind(query.startAsync, { scope });
    const a = start('A');
    const b = start('B');
    expect(reads.started).toHaveLength(1);
    reads.resolve(0, { value: 'cached A', storedAt: Date.now() });
    expect(await a).toBe('cached A');
    expect(reads.started).toHaveLength(2);
    expect(scope.getState(query.$params)).toBe('B');
    reads.resolve(1, null);
    expect(await b).toBe('B');
    expect(scope.getState(query.$pending)).toBe(false);
  });

  it('a forced refresh bypasses a pending cache read even with dedupe enabled', async () => {
    const reads = deferredEffect<string, CacheEntry | null>();
    const network = vi.fn((id: string) => 'network ' + id);
    const query = createQuery({
      effect: createEffect(network),
      cache: { dedupe: true, adapter: { ...inMemoryCache(), get: (key) => reads.fx(key) } },
    });
    const scope = fork();
    scopeBind(query.start, { scope })('A');
    scopeBind(query.refresh, { scope })('A');
    expect(network).toHaveBeenCalledTimes(1);
    reads.resolve(0, { value: 'cached A', storedAt: Date.now() });
    await allSettled(scope);
    expect(scope.getState(query.$data)).toBe('network A');
  });

  it('dedupes callers during retry backoff without repeating the cache read', async () => {
    const get = vi.fn(() => null);
    const network = vi
      .fn((id: string) => id)
      .mockImplementationOnce(() => {
        throw Error('again');
      });
    const query = createQuery({
      effect: createEffect(network),
      cache: { dedupe: true, adapter: { ...inMemoryCache(), get } },
      retry: { times: 1, delay: 100 },
    });
    const scope = fork();
    const start = scopeBind(query.startAsync, { scope });
    const a = start('A');
    await vi.advanceTimersByTimeAsync(1);
    const b = start('A');
    expect(get).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(await Promise.all([a, b])).toEqual(['A', 'A']);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('QUEUE keeps A through retry and stays pending until B finishes', async () => {
    const calls: string[] = [];
    const query = createQuery({
      effect: createEffect((id: string) => {
        calls.push(id);
        if (calls.length === 1) throw new Error('again');
        return id;
      }),
      concurrency: 'QUEUE',
      retry: { times: 1, delay: 100 },
    });
    const scope = fork();
    const pending: boolean[] = [];
    const done: string[] = [];
    createWatch({ unit: query.$pending.updates, scope, fn: (p) => pending.push(p) });
    createWatch({ unit: query.finished.done, scope, fn: (e) => done.push(e.params) });
    const a = allSettled(query.startAsync, { scope, params: 'A' });
    const b = allSettled(query.startAsync, { scope, params: 'B' });
    await vi.advanceTimersByTimeAsync(99);
    expect(calls).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([a, b]);
    expect(calls).toEqual(['A', 'A', 'B']);
    expect(done).toEqual(['A', 'B']);
    expect(pending).toEqual([true, false]);
  });

  it('TAKE_FIRST rejects a competitor during the retry delay', async () => {
    const calls: string[] = [];
    const query = createQuery({
      effect: createEffect((id: string) => {
        calls.push(id);
        if (calls.length === 1) throw new Error('again');
        return id;
      }),
      concurrency: 'TAKE_FIRST',
      retry: { times: 1, delay: 100 },
    });
    const scope = fork();
    const first = allSettled(query.startAsync, { scope, params: 'A' });
    await vi.advanceTimersByTimeAsync(1);
    const second = allSettled(query.startAsync, { scope, params: 'B' });
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(['A', 'A']);
    expect(await first).toEqual({ status: 'done', value: 'A' });
    expect(await second).toMatchObject({
      status: 'fail',
      value: expect.objectContaining({ message: expect.stringContaining('take-first-busy') }),
    });
  });

  it.each(['cancel', 'reset'] as const)(
    '%s clears the retry timer and queued work without advancing time',
    async (action) => {
      const effect = vi.fn((id: string): string => {
        throw Error(id);
      });
      const query = createQuery({
        effect: createEffect(effect),
        concurrency: 'QUEUE',
        retry: { times: 1, delay: 60000 },
      });
      const scope = fork();
      const reasons: unknown[] = [];
      createWatch({ unit: query.aborted, scope, fn: (e) => reasons.push(e) });
      const a = allSettled(query.startAsync, { scope, params: 'A' });
      await vi.advanceTimersByTimeAsync(1);
      const b = allSettled(query.startAsync, { scope, params: 'B' });
      const stop = allSettled(query[action], { scope });
      expect(vi.getTimerCount()).toBe(0);
      await stop;
      expect((await a).status).toBe('fail');
      expect((await b).status).toBe('fail');
      expect(effect).toHaveBeenCalledTimes(1);
      expect(reasons).toHaveLength(2);
      expect(reasons).toEqual(
        expect.arrayContaining([
          { params: 'A', reason: 'cancelled' },
          { params: 'B', reason: 'cancelled' },
        ]),
      );
      expect(scope.getState(query.$pending)).toBe(false);
    },
  );

  it('superseding a retry cancels its timer even with fillOnAbort', async () => {
    const calls: string[] = [];
    const query = createQuery({
      effect: createEffect((id: string) => {
        calls.push(id);
        if (id === 'A') throw Error('again');
        return id;
      }),
      cache: { fillOnAbort: true },
      retry: { times: 1, delay: 60000 },
    });
    const scope = fork();
    const start = scopeBind(query.startAsync, { scope });
    const a = start('A').catch((e) => e);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(1);
    expect(await start('B')).toBe('B');
    expect(String(await a)).toContain('superseded');
    expect(vi.getTimerCount()).toBe(0);
    expect(calls).toEqual(['A', 'B']);
    expect(scope.getState(query.$pending)).toBe(false);
  });

  it('TAKE_FIRST holds a lane during lookup and cancel ignores the late miss', async () => {
    const reads = deferredEffect<string, CacheEntry | null>();
    const network = vi.fn((id: string) => id);
    const query = createQuery({
      effect: createEffect(network),
      cache: { adapter: { ...inMemoryCache(), get: (key) => reads.fx(key) } },
      concurrency: 'TAKE_FIRST',
    });
    const scope = fork();
    const start = scopeBind(query.startAsync, { scope });
    const a = start('A').catch((e) => e);
    await expect(start('B')).rejects.toThrow('take-first-busy');
    expect(reads.started).toHaveLength(1);
    expect(scope.getState(query.$pending)).toBe(true);
    scopeBind(query.cancel, { scope })();
    expect(String(await a)).toContain('cancelled');
    expect(scope.getState(query.$pending)).toBe(false);
    reads.resolve(0, null);
    await allSettled(scope);
    expect(network).not.toHaveBeenCalled();
  });

  it('keeps pending true until every independent run settles', async () => {
    const d = deferredEffect<string, string>();
    const query = createQuery({ effect: d.fx, concurrency: 'TAKE_EVERY' });
    const scope = fork();
    const start = scopeBind(query.startAsync, { scope });
    const a = start('A');
    const b = start('B');
    d.resolve(1, 'B');
    await b;
    expect(scope.getState(query.$pending)).toBe(true);
    d.resolve(0, 'A');
    await a;
    expect(scope.getState(query.$pending)).toBe(false);
  });
});
