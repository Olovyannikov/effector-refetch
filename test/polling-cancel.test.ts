import { allSettled, createEvent, createStore, fork, scopeBind, serialize } from 'effector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { $queryServer, createQuery, keepFresh } from '../src';
import { deferredEffect } from './support/harness';

describe('polling cancellation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops even when cancel itself changes the interval', async () => {
    const handler = vi.fn((id: number) => id);
    const interval = createStore(100);
    const query = createQuery({ handler, refetchInterval: interval });
    interval.on(query.cancel, () => 40);
    const scope = fork();
    await allSettled(query.start, { scope, params: 3 });
    await allSettled(query.cancel, { scope });
    await vi.advanceTimersByTimeAsync(100);
    expect(handler.mock.calls).toEqual([[3]]);
    expect(vi.getTimerCount()).toBe(0);
    expect(scope.getState(query.$state)).toMatchObject({ status: 'done', data: 3, params: 3 });
    await allSettled(query.refresh, { scope, params: 4 });
    await vi.advanceTimersByTimeAsync(40);
    expect(handler.mock.calls).toEqual([[3], [4], [4]]);
    await allSettled(query.reset, { scope });
  });

  it('stays stopped across settings changes until the next accepted start in that fork', async () => {
    const enabled = createStore(true);
    const interval = createStore(100);
    const handler = vi.fn((id: number) => id);
    const query = createQuery({ handler, enabled, refetchInterval: interval });
    const scope = fork();
    const other = fork();
    await allSettled(query.start, { scope, params: 1 });
    await allSettled(query.start, { scope: other, params: 2 });
    await allSettled(query.cancel, { scope });
    await allSettled(interval, { scope, params: 50 });
    expect(vi.getTimerCount()).toBe(1);
    await allSettled(enabled, { scope, params: false });
    await allSettled(query.start, { scope, params: 3 });
    await allSettled(enabled, { scope, params: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(handler.mock.calls).toEqual([[1], [2], [2]]);
    await allSettled(query.start, { scope, params: 4 });
    await vi.advanceTimersByTimeAsync(50);
    expect(handler.mock.calls).toEqual([[1], [2], [2], [4], [4]]);
    await allSettled(query.reset, { scope });
    await allSettled(query.reset, { scope: other });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not rearm on a late response from a cancelled refresh', async () => {
    const calls = deferredEffect<number, number>();
    const interval = createStore(100);
    const query = createQuery({ effect: calls.fx, refetchInterval: interval });
    const scope = fork();
    scopeBind(query.start, { scope })(1);
    await vi.advanceTimersByTimeAsync(0);
    calls.resolve(0, 1);
    await allSettled(scope);
    scopeBind(query.refresh, { scope })(2);
    await vi.advanceTimersByTimeAsync(0);
    scopeBind(query.cancel, { scope })();
    const change = allSettled(interval, { scope, params: 50 });
    calls.resolve(1, 2);
    await change;
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.started).toEqual([1, 2]);
    expect(scope.getState(query.$data)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps cancellation local while a separate trigger can start polling again', async () => {
    const ping = createEvent();
    const interval = createStore(100);
    const handler = vi.fn((id: number) => id);
    const query = createQuery({ name: 'cancel-poll', handler, refetchInterval: interval });
    keepFresh(query, { triggers: [ping] });
    const scope = fork();
    await allSettled(query.start, { scope, params: 7 });
    await allSettled(query.cancel, { scope });
    await allSettled($queryServer, { scope, params: true });
    await allSettled($queryServer, { scope, params: false });
    expect(vi.getTimerCount()).toBe(0);
    const client = fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
    await allSettled(interval, { scope: client, params: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(handler.mock.calls).toEqual([[7], [7]]);
    await allSettled(query.reset, { scope: client });
    await allSettled(ping, { scope });
    await vi.advanceTimersByTimeAsync(100);
    expect(handler.mock.calls).toEqual([[7], [7], [7], [7]]);
    await allSettled(query.reset, { scope });
  });

  it('cancels a failed query even when re-enabled on the same clock', async () => {
    const enabled = createStore(true);
    const handler = vi.fn(() => {
      throw new Error('offline');
    });
    const query = createQuery({ handler, enabled, refetchInterval: 100 });
    enabled.on(query.cancel, () => true);
    const scope = fork();
    await allSettled(query.start, { scope, params: undefined });
    await allSettled(enabled, { scope, params: false });
    await allSettled(query.cancel, { scope });
    await vi.advanceTimersByTimeAsync(100);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$status)).toBe('fail');
    expect(vi.getTimerCount()).toBe(0);
  });
});
