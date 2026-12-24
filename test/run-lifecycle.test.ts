import {
  createEvent,
  sample,
  createEffect,
  allSettled,
  createStore,
  createWatch,
  fork,
  scopeBind,
  type Event,
  type Scope,
} from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createBarrier, createMutation, createQuery, fallback } from '../src';
import { deferredEffect } from './support/harness';

function collect<T>(scope: Scope, unit: Event<T>) {
  const values: T[] = [];
  createWatch({ scope, unit, fn: (value) => values.push(value) });
  return values;
}

describe('per-call lifecycle', () => {
  it('correlates identical writes in reverse completion order and starts numbering afresh in each fork', async () => {
    const calls = deferredEffect<number, string>();
    const save = createMutation({ effect: calls.fx, mapData: ({ result }) => result.toUpperCase() });
    const a = fork();
    const b = fork();
    const started = collect(a, save.started);
    const settled = collect(a, save.settled);
    const other = collect(b, save.settled);
    const mutate = scopeBind(save.mutateAsync, { scope: a });
    const first = mutate(1);
    const second = mutate(1);
    scopeBind(save.mutate, { scope: b })(2);
    expect(started).toEqual([
      { runId: 1, params: 1 },
      { runId: 2, params: 1 },
    ]);
    calls.resolve(1, 'two');
    await expect(second).resolves.toBe('TWO');
    expect(settled).toEqual([{ runId: 2, params: 1, status: 'done', result: 'TWO' }]);
    const error = new Error('one');
    calls.reject(0, error);
    await expect(first).rejects.toBe(error);
    expect(settled[1]).toEqual({ runId: 1, params: 1, status: 'fail', error });
    calls.resolve(2, 'other');
    await allSettled(b);
    expect(other).toEqual([{ runId: 1, params: 2, status: 'done', result: 'OTHER' }]);
    expect(settled).toHaveLength(2);
  });

  it('identifies mapping failures and disabled starts without changing legacy events', async () => {
    const error = new Error('bad params');
    const q = createQuery({
      effect: createEffect(async (id: number) => id),
      mapParams: (key: string) => {
        if (!key) throw error;
        return +key;
      },
      enabled: createStore(false),
    });
    const scope = fork();
    const started = collect(scope, q.started);
    const settled = collect(scope, q.settled);
    const finished = collect(scope, q.finished.finally);
    const skipped = collect(scope, q.finished.skip);
    const run = scopeBind(q.startAsync, { scope });
    const mapped = await run('').catch((failure: unknown) => failure);
    expect(mapped).toMatchObject({ name: 'MappingError', stage: 'mapParams', cause: error });
    expect(mapped).toBe(scope.getState(q.$error));
    await expect(run('1')).rejects.toThrow('disabled');
    expect(started).toEqual([
      { runId: 1, params: '' },
      { runId: 2, params: '1' },
    ]);
    expect(settled).toEqual([
      { runId: 1, params: '', status: 'fail', error: mapped },
      { runId: 2, params: '1', status: 'skipped', reason: 'disabled' },
    ]);
    expect(finished).toEqual([{ params: '', status: 'fail' }]);
    expect(skipped).toEqual([{ params: '1' }]);
  });

  it('keeps caller params across a deduplicated retry, fallback and data mapping', async () => {
    const originalError = new Error('offline');
    const handler = vi.fn(async (_id: number): Promise<number> => {
      throw originalError;
    });
    const q = createQuery({
      effect: createEffect(handler),
      mapParams: (key: string) => +key,
      mapData: ({ result }) => String(result),
      cache: { dedupe: true },
      retry: { times: 1, delay: 0 },
    });
    fallback(q, 42);
    const scope = fork();
    const started = collect(scope, q.started);
    const settled = collect(scope, q.settled);
    const finished = collect(scope, q.finished.finally);
    scopeBind(q.start, { scope })('01');
    await expect(scopeBind(q.startAsync, { scope })('1')).resolves.toBe('42');
    expect(handler).toHaveBeenCalledTimes(2);
    expect(started).toEqual([
      { runId: 1, params: '01' },
      { runId: 2, params: '1' },
    ]);
    expect(settled).toEqual([
      { runId: 1, params: '01', status: 'recovered', result: '42', originalError },
      { runId: 2, params: '1', status: 'recovered', result: '42', originalError },
    ]);
    expect(finished).toEqual([{ params: '01', status: 'recovered' }]);
    expect(scope.getState(q.$inFlight)).toBe(0);
  });

  it('aborts every caller behind a barrier once and never reuses ids after reset', async () => {
    const barrier = createBarrier({ active: true });
    const handler = vi.fn(async (id: number) => id);
    const q = createQuery({ handler, barrier, cache: { dedupe: true } });
    const scope = fork();
    const settled = collect(scope, q.settled);
    const start = scopeBind(q.start, { scope });
    start(1);
    start(1);
    start(2);
    await allSettled(q.reset, { scope });
    await allSettled(barrier.unlock, { scope });
    await allSettled(q.refresh, { scope, params: 3 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([
      { runId: 1, params: 1, status: 'aborted', reason: 'superseded' },
      { runId: 2, params: 1, status: 'aborted', reason: 'superseded' },
      { runId: 3, params: 2, status: 'aborted', reason: 'cancelled' },
      { runId: 4, params: 3, status: 'done', result: 3 },
    ]);
  });

  it('settles the active wait and every queued write on cancel without unlocking', async () => {
    const barrier = createBarrier({ active: true });
    const handler = vi.fn(async (id: number) => id);
    const save = createMutation({ handler, barrier, concurrency: 'QUEUE' });
    const scope = fork();
    const settled = collect(scope, save.settled);
    const mutate = scopeBind(save.mutateAsync, { scope });
    const pending = Promise.allSettled([mutate(1), mutate(2)]);
    expect(scope.getState(save.$inFlight)).toBe(2);
    await allSettled(save.cancel, { scope });
    expect((await pending).map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);
    expect(settled).toEqual([
      { runId: 1, params: 1, status: 'aborted', reason: 'cancelled' },
      { runId: 2, params: 2, status: 'aborted', reason: 'cancelled' },
    ]);
    expect(scope.getState(save.$inFlight)).toBe(0);
    expect(handler).not.toHaveBeenCalled();
  });

  it('settles only on the final revalidation error after a stale snapshot and a retry', async () => {
    const error = new Error('offline');
    const handler = vi.fn<() => Promise<string>>().mockResolvedValueOnce('cached').mockRejectedValue(error);
    const q = createQuery<void, string>({
      handler,
      cache: { staleAfter: 0, swr: { silent: true } },
      retry: { times: 1, delay: 0, suppressIntermediateErrors: false },
    });
    const scope = fork();
    const settled = collect(scope, q.settled);
    await allSettled(q.prefetch, { scope });
    await allSettled(q.start, { scope });
    expect(handler).toHaveBeenCalledTimes(3);
    expect(scope.getState(q.$data)).toBe('cached');
    expect(settled).toEqual([{ runId: 1, params: undefined, status: 'fail', error }]);
  });

  it('reports a busy lane and cancellation, ignoring late replies', async () => {
    const calls = deferredEffect<number, string>();
    const q = createQuery({ effect: calls.fx, concurrency: 'TAKE_FIRST' });
    const scope = fork();
    const settled = collect(scope, q.settled);
    const start = scopeBind(q.start, { scope });
    start(1);
    start(2);
    scopeBind(q.cancel, { scope })();
    calls.resolve(0, 'late');
    await allSettled(scope);
    expect(settled).toEqual([
      { runId: 2, params: 2, status: 'aborted', reason: 'take-first-busy' },
      { runId: 1, params: 1, status: 'aborted', reason: 'cancelled' },
    ]);
  });

  it('distinguishes two writes launched by the same clock', async () => {
    const save = createMutation({ handler: async (id: number) => id });
    const both = createEvent<number>();
    sample({ clock: both, target: [save.start, save.mutate] });
    const scope = fork();
    const started = collect(scope, save.started);
    const settled = collect(scope, save.settled);
    await allSettled(both, { scope, params: 1 });
    expect(started).toEqual([
      { runId: 1, params: 1 },
      { runId: 2, params: 1 },
    ]);
    expect(settled).toEqual(started.map((run) => ({ ...run, status: 'done', result: 1 })));
  });

  it('registers a call before a synchronous start observer cancels it', async () => {
    const save = createMutation({ handler: async (id: number) => id });
    const scope = fork();
    createWatch({ scope, unit: save.start, fn: () => save.cancel() });
    const settled = collect(scope, save.settled);
    await allSettled(save.start, { scope, params: 1 });
    expect(settled).toEqual([{ runId: 1, params: 1, status: 'aborted', reason: 'cancelled' }]);
  });

  it('includes cache hits and refetch but excludes prefetch', async () => {
    const handler = vi.fn(async () => 10);
    const q = createQuery<void, number>({ handler, cache: { staleAfter: Infinity } });
    const scope = fork();
    const started = collect(scope, q.started);
    const settled = collect(scope, q.settled);
    await allSettled(q.prefetch, { scope });
    await allSettled(q.start, { scope });
    await allSettled(q.refetch, { scope });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(started).toEqual([
      { runId: 1, params: undefined },
      { runId: 2, params: undefined },
    ]);
    expect(settled).toEqual(started.map((run) => ({ ...run, status: 'done', result: 10 })));
  });
});
