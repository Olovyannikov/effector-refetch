import { allSettled, createEvent, createStore, fork, sample } from 'effector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuery } from '../src';

describe('polling clocks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([2_147_483_648, 30 * 86_400_000, Infinity])(
    'does not turn a %s ms interval into a rapid poll',
    async (refetchInterval) => {
      const handler = vi.fn(() => 42);
      const query = createQuery({ handler, refetchInterval });
      const scope = fork();
      await allSettled(query.start, { scope, params: undefined });
      await vi.advanceTimersByTimeAsync(5);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('accepts the largest signed 32-bit delay', async () => {
    const handler = vi.fn((id: number) => id);
    const query = createQuery({ handler, refetchInterval: 2_147_483_647 });
    const scope = fork();
    await allSettled(query.start, { scope, params: 7 });
    await vi.advanceTimersByTimeAsync(2_147_483_646);
    expect(handler).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(handler.mock.calls.map(([id]) => id)).toEqual([7, 7]);
    await allSettled(query.reset, { scope });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears only the affected timer and resumes with the latest manual params', async () => {
    const setIntervalMs = createEvent<number>();
    const ms = createStore(100).on(setIntervalMs, (_, value) => value);
    const handler = vi.fn((id: number) => id);
    const query = createQuery({ handler, refetchInterval: ms });
    const scope = fork();
    const other = fork();
    await allSettled(query.start, { scope, params: 1 });
    await allSettled(query.start, { scope: other, params: 2 });
    for (const params of [30 * 86_400_000, Infinity, NaN, -1, 0]) {
      await allSettled(setIntervalMs, { scope, params });
      expect(vi.getTimerCount()).toBe(1);
    }
    await allSettled(setIntervalMs, { scope, params: Infinity });
    await allSettled(query.start, { scope, params: 3 });
    await vi.advanceTimersByTimeAsync(100);
    expect(handler.mock.calls.map(([id]) => id)).toEqual([1, 2, 3, 2]);
    await allSettled(setIntervalMs, { scope, params: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(handler.mock.calls.map(([id]) => id)).toEqual([1, 2, 3, 2, 3]);
    await allSettled(query.cancel, { scope });
    await allSettled(query.reset, { scope: other });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves unbound actions at the root after polling different keys in two forks', async () => {
    const update = createEvent();
    const count = createStore(0).on(update, (n) => n + 1);
    const interval = createStore(50);
    const handler = vi.fn(async (id: number) => id);
    const query = createQuery({ handler, refetchInterval: interval });
    const a = fork();
    const b = fork({ values: [[interval, 100]] });
    await allSettled(query.start, { scope: a, params: 1 });
    await allSettled(query.start, { scope: b, params: 2 });
    await vi.advanceTimersByTimeAsync(50);
    update();
    await allSettled(query.cancel, { scope: a });
    await vi.advanceTimersByTimeAsync(50);
    update();
    await allSettled(query.cancel, { scope: b });
    expect(handler.mock.calls).toEqual([[1], [2], [1], [2]]);
    expect([a.getState(count), b.getState(count), count.getState()]).toEqual([0, 0, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('updates the interval from the response without leaving a second timer', async () => {
    const ms = createStore(100);
    const handler = vi.fn(() => 200);
    const query = createQuery({ handler, refetchInterval: ms });
    ms.on(query.finished.done, (_, { result }) => result);
    const scope = fork();
    await allSettled(query.start, { scope, params: undefined });
    expect(vi.getTimerCount()).toBe(1);
    await allSettled(query.cancel, { scope });
    await vi.advanceTimersByTimeAsync(500);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('enables a query and changes the interval in one event', async () => {
    const event = createEvent<boolean>();
    const enabled = createStore(true).on(event, (_, value) => value);
    const ms = createStore(100).on(event, (_, value) => (value ? 200 : 0));
    const handler = vi.fn(() => 42);
    const query = createQuery({ handler, enabled, refetchInterval: ms });
    const scope = fork();
    await allSettled(query.start, { scope, params: undefined });
    await allSettled(event, { scope, params: false });
    expect(vi.getTimerCount()).toBe(0);
    await allSettled(event, { scope, params: true });
    expect(vi.getTimerCount()).toBe(1);
    await allSettled(query.reset, { scope });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels polling when the response requests it', async () => {
    const handler = vi.fn(() => 42);
    const query = createQuery({ handler, refetchInterval: 100 });
    sample({ clock: query.finished.done, target: query.cancel });
    const scope = fork();
    await allSettled(query.start, { scope, params: undefined });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
