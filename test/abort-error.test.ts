import { allSettled, createEffect, createStore, createWatch, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import {
  AbortError,
  type AbortReason,
  createBarrier,
  createMutation,
  createQuery,
  isAbortError,
  isTimeoutError,
  RequestError,
} from '../src';
import { abortableDeferred, deferredEffect } from './support/harness';

function expectDiscard(error: unknown, reason: AbortReason) {
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    name: 'AbortError',
    reason,
    message: `startAsync: run discarded (${reason})`,
  });
  expect(error).toBeInstanceOf(AbortError);
  expect(isAbortError(error)).toBe(true);
  expect(isTimeoutError(error)).toBe(false);
}

describe('typed async discards', () => {
  it.each(['cancel', 'reset'] as const)(
    'rejects every queued mutation on %s while the barrier stays locked',
    async (action) => {
      const barrier = createBarrier({ active: true });
      const handler = vi.fn((id: number) => id);
      const op = createMutation({ handler, barrier, concurrency: 'QUEUE' });
      const scope = fork();
      const failures: unknown[] = [];
      const settled = vi.fn();
      const fail = vi.fn();
      createWatch({ unit: op.mutateAsync.failData, scope, fn: (error) => failures.push(error) });
      createWatch({ unit: op.settled, scope, fn: settled });
      createWatch({ unit: op.finished.fail, scope, fn: fail });
      const mutate = scopeBind(op.mutateAsync, { scope });
      const pending = Promise.all([mutate(1).catch((e) => e), mutate(2).catch((e) => e)]);
      await allSettled(op[action], { scope });
      const errors = await pending;
      expect(failures).toHaveLength(2);
      for (const error of errors) {
        expectDiscard(error, 'cancelled');
        expect(failures).toContain(error);
      }
      expect(scope.getState(barrier.$locked)).toBe(true);
      expect(scope.getState(op.$error)).toBeNull();
      expect(scope.getState(op.$inFlight)).toBe(0);
      await allSettled(barrier.unlock, { scope });
      expect(handler).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
      expect(settled.mock.calls.map(([event]) => event)).toEqual([
        { runId: 1, params: 1, status: 'aborted', reason: 'cancelled' },
        { runId: 2, params: 2, status: 'aborted', reason: 'cancelled' },
      ]);
    },
  );

  it('rejects all joined callers without cancelling the same key in a different fork', async () => {
    const barrier = createBarrier({ active: true });
    const q = createQuery({ handler: (id: number) => id, cache: { dedupe: true }, barrier });
    const a = fork();
    const b = fork();
    const start = scopeBind(q.startAsync, { scope: a });
    const joined = Promise.all([start(4).catch((e) => e), start(4).catch((e) => e)]);
    const other = scopeBind(q.startAsync, { scope: b })(4);
    await allSettled(q.cancel, { scope: a });
    for (const error of await joined) expectDiscard(error, 'cancelled');
    expect(b.getState(q.$pending)).toBe(true);
    await allSettled(barrier.unlock, { scope: b });
    expect(await other).toBe(4);
  });

  it('supersedes a plain effect immediately and ignores its late failure', async () => {
    const d = deferredEffect<number, string>();
    const q = createQuery({ effect: d.fx });
    const scope = fork();
    const start = scopeBind(q.startAsync, { scope });
    const settled = vi.fn();
    createWatch({ unit: q.settled, scope, fn: settled });
    const first = start(1).catch((e) => e);
    const second = start(2);
    expectDiscard(await first, 'superseded');
    d.resolve(1, 'winner');
    expect(await second).toBe('winner');
    d.reject(0);
    await allSettled(scope);
    expect(settled).toHaveBeenCalledTimes(2);
    expect(scope.getState(q.$error)).toBeNull();
    expect(scope.getState(q.$data)).toBe('winner');
  });

  it('rejects a busy TAKE_FIRST call without disturbing the owner', async () => {
    const d = deferredEffect<number, string>();
    const q = createQuery({ effect: d.fx, concurrency: 'TAKE_FIRST' });
    const scope = fork();
    const start = scopeBind(q.startAsync, { scope });
    const aborted = vi.fn();
    createWatch({ unit: q.aborted, scope, fn: aborted });
    const first = start(1);
    expectDiscard(await start(2).catch((e) => e), 'take-first-busy');
    expect(aborted).toHaveBeenCalledWith({ params: 2, reason: 'take-first-busy' });
    expect(scope.getState(q.$inFlight)).toBe(1);
    d.resolve(0, 'first');
    expect(await first).toBe('first');
  });

  it('reports disabled as a skip and exposes its reason to the caller', async () => {
    const q = createQuery({ handler: () => 42, enabled: createStore(false) });
    const scope = fork();
    const settled = vi.fn();
    createWatch({ unit: q.settled, scope, fn: settled });
    const outcome = await allSettled(q.startAsync, { scope, params: undefined });
    expect(outcome.status).toBe('fail');
    expectDiscard(outcome.value, 'disabled');
    expect(settled).toHaveBeenCalledWith({
      runId: 1,
      params: undefined,
      status: 'skipped',
      reason: 'disabled',
    });
    expect(scope.getState(q.$status)).toBe('initial');
  });

  it('cancels the retry timer and rejects only once', async () => {
    vi.useFakeTimers();
    try {
      const handler = vi.fn(() => {
        throw Error('retry');
      });
      const q = createQuery({ effect: createEffect(handler), retry: { times: 2, delay: 1000 } });
      const scope = fork();
      const settled = vi.fn();
      createWatch({ unit: q.settled, scope, fn: settled });
      const result = scopeBind(q.startAsync, { scope })().catch((e) => e);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      await allSettled(q.cancel, { scope });
      expectDiscard(await result, 'cancelled');
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(2000);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps transport aborts and timeouts separate from discarded calls', async () => {
    const d = abortableDeferred<number, string>();
    const q = createQuery({ effect: d.fx, timeout: 10 });
    const outcome = await allSettled(q.startAsync, { scope: fork(), params: 1 });
    expect(isTimeoutError(outcome.value)).toBe(true);
    expect(isAbortError(outcome.value)).toBe(false);
    expect(d.signals[0].reason).toMatchObject({ name: 'AbortError', message: 'timeout' });
    expect(isAbortError(d.signals[0].reason)).toBe(false);
  });

  it('preserves ordinary errors, including errors whose name or message resembles an abort', async () => {
    const original = Object.assign(new Error('startAsync: run discarded (cancelled)'), {
      name: 'AbortError',
    });
    const q = createQuery({
      handler: () => {
        throw original;
      },
    });
    await expect(q.startAsync(undefined)).rejects.toBe(original);
    for (const value of [
      original,
      null,
      'cancelled',
      { reason: 'disabled' },
      new RequestError('cancelled'),
    ]) {
      expect(isAbortError(value)).toBe(false);
    }
  });
});
