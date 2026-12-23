import { allSettled, createEffect, createEvent, createWatch, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { cache, createBarrier, createQuery, createQueryFactory, inMemoryCache, invalidate } from '../src';
import { deferredEffect } from './support/harness';

describe('default deduplication for cached reads', () => {
  it('uses one lookup and one execution while tracking each public caller', async () => {
    const get = vi.fn(() => null);
    const handler = vi.fn((id: number) => id);
    const q = createQuery({
      effect: createEffect(handler),
      mapParams: (id: string) => Number(id),
      cache: { adapter: { ...inMemoryCache(), get } },
    });
    const scope = fork();
    const settled: unknown[] = [];
    createWatch({ unit: q.settled, scope, fn: (e) => settled.push(e) });
    scopeBind(q.start, { scope })('01');
    const pending = scopeBind(q.startAsync, { scope })('1');
    const count = scope.getState(q.$inFlight);
    expect(await pending).toBe(1);
    expect(count).toBe(2);
    expect(get).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    expect(settled).toEqual([
      { runId: 1, params: '01', status: 'done', result: 1 },
      { runId: 2, params: '1', status: 'done', result: 1 },
    ]);
    expect(scope.getState(q.$inFlight)).toBe(0);
  });
  it('lets invalidation replace a transport started before a write', async () => {
    const changed = createEvent();
    const handler = deferredEffect<number, string>();
    const q = createQuery({ effect: handler.fx, cache: true });
    invalidate({ on: changed, refetch: q });
    const scope = fork();
    const first = scopeBind(q.startAsync, { scope })(1).catch((error) => error);
    await vi.waitFor(() => expect(handler.started).toEqual([1]));
    scopeBind(changed, { scope })();
    expect(handler.started).toEqual([1, 1]);
    handler.resolve(1, 'after');
    handler.resolve(0, 'before');
    await allSettled(scope);
    expect(await first).toMatchObject({ reason: 'superseded' });
    expect(scope.getState(q.$data)).toBe('after');
  });
  it.each(['TAKE_LATEST', 'TAKE_FIRST', 'TAKE_EVERY'] as const)(
    'shares a void request under %s, including its failure',
    async (concurrency) => {
      const error = new Error('offline');
      const handler = vi.fn((_: void): number => {
        throw error;
      });
      const q = createQuery({ handler, cache: true, concurrency });
      const scope = fork();
      const start = scopeBind(q.startAsync, { scope });
      const failures = await Promise.allSettled([start(), start()]);
      expect(failures).toEqual(Array(2).fill({ status: 'rejected', reason: error }));
      expect(handler).toHaveBeenCalledOnce();
    },
  );

  it.each(['opt-out', 'uncached', 'queue'] as const)('keeps calls separate for %s', async (mode) => {
    let n = 0;
    const q = createQuery({
      handler: (id: number) => [id, ++n],
      cache: mode === 'uncached' ? false : { staleAfter: 0, ...(mode === 'opt-out' && { dedupe: false }) },
      concurrency: mode === 'queue' ? 'QUEUE' : 'TAKE_EVERY',
    });
    const start = scopeBind(q.startAsync, { scope: fork() });
    expect(await Promise.all([start(7), start(7)])).toEqual([
      [7, 1],
      [7, 2],
    ]);
  });

  it('shares reads configured through the operator after barrier mapping and through retry backoff', async () => {
    vi.useFakeTimers();
    try {
      const barrier = createBarrier({ active: true });
      const handler = vi
        .fn((id: number) => id)
        .mockImplementationOnce(() => {
          throw Error('retry');
        });
      const q = cache(
        createQuery({
          effect: createEffect(handler),
          mapParams: (id: string) => Number(id),
          barrier,
          retry: { times: 1, delay: 100 },
        }),
      );
      const scope = fork();
      const start = scopeBind(q.startAsync, { scope });
      const waiting = Promise.all([start('01'), start('1')]);
      scopeBind(barrier.unlock, { scope })();
      await vi.advanceTimersByTimeAsync(1);
      expect(handler).toHaveBeenCalledOnce();
      const joined = start('001');
      expect(scope.getState(q.$inFlight)).toBe(3);
      await vi.advanceTimersByTimeAsync(99);
      expect(await waiting).toEqual([1, 1]);
      expect(await joined).toBe(1);
      expect(handler.mock.calls).toEqual([[1], [1]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels every joined caller in one fork and leaves independent lanes and forks alone', async () => {
    const factory = createQueryFactory({ cache: { key: () => 'shared' } });
    const handler = deferredEffect<string, string>();
    const q = factory.createQuery({ effect: handler.fx, concurrency: { key: (lane) => lane } });
    const scope = fork();
    const other = fork();
    const start = scopeBind(q.startAsync, { scope });
    const pending = Promise.allSettled([start('A'), start('A'), start('B')]);
    const separate = scopeBind(q.startAsync, { scope: other })('A');
    await vi.waitFor(() => expect(handler.started).toEqual(['A', 'B', 'A']));
    scopeBind(q.cancel, { scope })();
    for (const result of await pending)
      expect(result).toMatchObject({ status: 'rejected', reason: { reason: 'cancelled' } });
    expect(scope.getState(q.$inFlight)).toBe(0);
    handler.resolveAll('ok');
    expect(await separate).toBe('ok');
    await allSettled(scope);
    expect(scope.getState(q.$data)).toBeNull();
  });

  it('uses the owner’s mapped result for a shared key and supports independent projections', async () => {
    const handler = vi.fn((id: number) => id);
    const config = {
      effect: createEffect(handler),
      mapParams: (key: string) => Number(key),
      mapData: ({ params, result }: { params: string; result: number }) => params + '/' + result,
      concurrency: 'TAKE_EVERY' as const,
    };
    const shared = createQuery({ ...config, cache: true });
    const independent = createQuery({ ...config, cache: { dedupe: false } });
    const scope = fork();
    const read = scopeBind(shared.startAsync, { scope });
    const project = scopeBind(independent.startAsync, { scope });
    expect(await Promise.all([read('01'), read('1')])).toEqual(['01/1', '01/1']);
    expect(await Promise.all([project('01'), project('1')])).toEqual(['01/1', '1/1']);
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('keeps prefetch independent from overlapping foreground reads', async () => {
    const handler = deferredEffect<number, string>();
    const q = createQuery({ effect: handler.fx, cache: true });
    const scope = fork();
    scopeBind(q.prefetch, { scope })(1);
    const start = scopeBind(q.startAsync, { scope });
    const pending = Promise.all([start(1), start(1)]);
    await vi.waitFor(() => expect(handler.started).toEqual([1, 1]));
    handler.resolveAll('result');
    expect(await pending).toEqual(['result', 'result']);
    await allSettled(scope);
  });

  it.each(['remove', 'purge'] as const)('does not share earlier work across %s', async (action) => {
    const purge = createEvent();
    const handler = deferredEffect<number, string>();
    const q = createQuery({ effect: handler.fx, cache: { purge }, concurrency: 'TAKE_EVERY' });
    const scope = fork();
    const start = scopeBind(q.startAsync, { scope });
    const first = start(1);
    await vi.waitFor(() => expect(handler.started).toEqual([1]));
    if (action === 'purge') scopeBind(purge, { scope })();
    else await scopeBind(q.cache.remove, { scope })(1);
    const second = start(1);
    await vi.waitFor(() => expect(handler.started).toEqual([1, 1]));
    handler.resolve(0, 'first');
    handler.resolve(1, 'second');
    expect(await Promise.all([first, second])).toEqual(['first', 'second']);
  });

  it.each([true, false, undefined])('respects dedupe=%s for overlapping forced requests', async (dedupe) => {
    const handler = vi.fn((id: number) => id);
    const q = createQuery({ handler, cache: { dedupe }, concurrency: 'TAKE_EVERY' });
    const scope = fork();
    scopeBind(q.refresh, { scope })(1);
    scopeBind(q.refetch, { scope })(1);
    await allSettled(scope);
    expect(handler).toHaveBeenCalledTimes(dedupe ? 1 : 2);
  });
});
