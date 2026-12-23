import { allSettled, createEffect, createEvent, fork } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import {
  applyBarrier,
  cache,
  createBarrier,
  createJsonMutation,
  createJsonQuery,
  createMutation,
  createQuery,
  fallback,
  retry,
} from '../src';

describe('private engine configuration', () => {
  it('does not expose configuration setters on operations or their compatibility aliases', () => {
    const handler = (id: number) => id;
    const request = { url: '/items' };
    for (const op of [
      createQuery({ handler }),
      createMutation({ handler }),
      createJsonQuery<number, number>({ request }),
      createJsonMutation<number, number>({ request }),
    ]) {
      for (const key of [
        'setStrategy',
        'setLaneKey',
        'setRetry',
        'setCache',
        'setValidate',
        'setTimeout',
        'setDebounce',
        'setFallback',
        'setBarrier',
      ]) {
        expect(op).not.toHaveProperty(key);
        expect(op.__).not.toHaveProperty(key);
      }
    }
  });

  it('isolates policies for queries and mutations sharing an effect', async () => {
    const handler = vi.fn((id: number): number => {
      throw new Error(String(id));
    });
    const effect = createEffect(handler);
    const first = createQuery({ effect, fallback: -1 });
    const second = createQuery({ effect });
    const mutation = createMutation({ effect });
    expect(fallback(second, ({ params }) => -params)).toBe(second);
    expect(retry(mutation, 1)).toBe(mutation);
    const scope = fork();
    await allSettled(first.start, { scope, params: 1 });
    await allSettled(second.start, { scope, params: 2 });
    await allSettled(mutation.start, { scope, params: 3 });
    expect(handler.mock.calls).toEqual([[1], [2], [3], [3]]);
    expect(scope.getState(first.$data)).toBe(-1);
    expect(scope.getState(second.$data)).toBe(-2);
    expect(scope.getState(mutation.$status)).toBe('fail');
  });

  it('detaches an inline mutation barrier', async () => {
    const barrier = createBarrier({ active: true });
    const save = createMutation({ handler: (id: number) => id, barrier });
    expect(applyBarrier(save, null)).toBe(save);
    const scope = fork();
    await allSettled(save.start, { scope, params: 1 });
    expect(scope.getState(save.$data)).toBe(1);
  });

  it('keeps purge events connected to the configured cache', async () => {
    const purge = createEvent();
    const handler = vi.fn((id: number) => id);
    const read = createQuery({ handler });
    expect(cache(read, { purge })).toBe(read);
    const scope = fork();
    await allSettled(read.start, { scope, params: 1 });
    await allSettled(read.start, { scope, params: 1 });
    expect(handler).toHaveBeenCalledTimes(1);
    await allSettled(purge, { scope });
    await allSettled(read.start, { scope, params: 1 });
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
