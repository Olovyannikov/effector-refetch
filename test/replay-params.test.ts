import { allSettled, createEvent, fork, scopeBind, serialize } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQuery, invalidate, keepFresh } from '../src';

describe('replaying nullable query params', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls the same cache key for null and void in separate forks', async () => {
    vi.useFakeTimers();
    const handler = vi.fn((id: number | null | undefined) => String(id));
    const query = createQuery({ handler, cache: true, refetchInterval: 100 });
    const scope = fork();
    const other = fork();
    await allSettled(query.start, { scope, params: null });
    await allSettled(query.start, { scope: other, params: undefined });
    await vi.advanceTimersByTimeAsync(100);
    expect(handler.mock.calls.map(([id]) => id)).toEqual([null, undefined, null, undefined]);
    expect(scope.getState(query.$data)).toBe('null');
    expect(other.getState(query.$data)).toBe('undefined');
    const read = scopeBind(query.cache.read, { scope });
    expect((await read(null))?.value).toBe('null');
    expect(await read(undefined)).toBeNull();
    await allSettled(query.reset, { scope });
    await allSettled(query.reset, { scope: other });
  });

  it('uses the last accepted input for invalidation and drops it on reset', async () => {
    const changed = createEvent();
    const handler = vi.fn((id: number | null | undefined) => String(id));
    const query = createQuery({ handler });
    invalidate({ on: changed, refetch: query });
    const scope = fork();
    await allSettled(query.start, { scope, params: null });
    await allSettled(changed, { scope });
    await allSettled(query.reset, { scope });
    await allSettled(changed, { scope });
    await allSettled(query.start, { scope, params: undefined });
    await allSettled(changed, { scope });
    expect(handler.mock.calls.map(([id]) => id)).toEqual([null, null, undefined, undefined]);
  });

  it('keeps the void fallback for older and paramsSerialize ignore snapshots', async () => {
    const ping = createEvent();
    const handler = vi.fn((id: number | null | undefined) => String(id));
    const query = createQuery({ name: 'hidden-null', handler, paramsSerialize: 'ignore' });
    keepFresh(query, { triggers: [ping] });
    const scope = fork();
    await allSettled(query.start, { scope, params: null });
    const values = JSON.parse(JSON.stringify(serialize(scope)));
    expect(Object.keys(values).some((key) => /params/i.test(key))).toBe(false);
    await allSettled(ping, { scope });
    await allSettled(ping, { scope: fork({ values }) });
    const legacy = createQuery({ name: 'legacy', handler });
    keepFresh(legacy, { triggers: [ping] });
    await allSettled(ping, {
      scope: fork({ values: { 'er/legacy/$status': 'done', 'er/legacy/$params': null } }),
    });
    expect(handler.mock.calls.map(([id]) => id)).toEqual([null, null, undefined, undefined]);
  });

  it('switches between null and void even when public $params stays null', async () => {
    const ping = createEvent();
    const handler = vi.fn((id: number | null | undefined) => String(id));
    const query = createQuery({ handler });
    keepFresh(query, { triggers: [ping] });
    const scope = fork();
    for (const params of [null, undefined, null]) {
      await allSettled(query.start, { scope, params });
      expect(scope.getState(query.$params)).toBeNull();
      await allSettled(ping, { scope });
    }
    expect(handler.mock.calls.map(([id]) => id)).toEqual([null, null, undefined, undefined, null, null]);
  });

  it.each([false, true])(
    'replays the correct success and failure after hydration (null failure = %s)',
    async (failNull) => {
      const handler = vi.fn((id: number | null | undefined) => {
        if ((id === null) === failNull) throw new Error('failed');
        return String(id);
      });
      const query = createQuery({ name: 'nullable-' + failNull, handler, cache: { serialize: true } });
      const ping = createEvent();
      const current = createEvent();
      keepFresh(query, { triggers: [ping] });
      invalidate({ on: current, refetch: query, keys: 'current' });
      const scope = fork();
      const success = failNull ? undefined : null;
      const failure = failNull ? null : undefined;
      await allSettled(query.start, { scope, params: success });
      await allSettled(query.start, { scope, params: failure });
      const values = JSON.parse(JSON.stringify(serialize(scope)));
      for (const target of [scope, fork({ values })]) {
        await allSettled(ping, { scope: target });
        await allSettled(current, { scope: target });
      }
      expect(handler.mock.calls.map(([id]) => id)).toEqual([
        success,
        failure,
        failure,
        success,
        failure,
        success,
      ]);
    },
  );
});
