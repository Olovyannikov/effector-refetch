import { allSettled, createEffect, createWatch, fork, serialize } from 'effector';
import { describe, it, expect, vi } from 'vitest';
import {
  createBarrier,
  createMutation,
  createQuery,
  inMemoryCache,
  isMappingError,
  MappingError,
} from '../src';

describe('mapping errors', () => {
  it.each(['mapParams', 'mapData'] as const)(
    'reports %s once and restores only the public fields',
    async (stage) => {
      const cause = Object.assign(new Error('broken'), { token: 'private' });
      const handler = vi.fn((id: number) => id);
      const q = createQuery({
        name: 'mapping',
        effect: createEffect(handler),
        mapParams: (key: string) => {
          if (stage === 'mapParams') throw cause;
          return +key;
        },
        mapData: ({ result }) => {
          if (stage === 'mapData') throw cause;
          return result;
        },
        retry: 2,
        fallback: 42,
      });
      const scope = fork();
      const seen: unknown[] = [];
      createWatch({ unit: q.finished.fail, scope, fn: ({ error }) => seen.push(error) });
      const outcome = await allSettled(q.startAsync, { scope, params: '7' });
      expect(outcome).toMatchObject({
        status: 'fail',
        value: { name: 'MappingError', stage, message: 'broken' },
      });
      expect(handler).toHaveBeenCalledTimes(stage === 'mapParams' ? 0 : 1);
      expect(isMappingError(outcome.value)).toBe(true);
      expect(outcome.value).toBeInstanceOf(MappingError);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(outcome.value);
      expect((seen[0] as MappingError).cause).toBe(cause);
      expect(Object.keys(seen[0] as MappingError)).not.toContain('cause');
      expect(scope.getState(q.$error)).toBe(outcome.value);
      const wire = JSON.stringify(serialize(scope));
      expect(wire).not.toContain('private');
      const restored = fork({ values: JSON.parse(wire) }).getState(q.$error);
      expect(isMappingError(restored)).toBe(true);
      expect(restored).toMatchObject({ stage, message: 'broken' });
      expect((restored as MappingError).cause).toBeUndefined();
    },
  );

  it('keeps an unreadable cause local and avoids retrying mapping failures propagated by an effect', async () => {
    const cause = Object.defineProperty(new Error(), 'message', {
      get() {
        throw Error('private');
      },
    });
    const error = new MappingError('mapData', cause);
    const handler = vi.fn((): number => {
      throw error;
    });
    const q = createQuery({ effect: createEffect(handler), retry: 2 });
    const scope = fork();
    await allSettled(q.start, { scope });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(scope.getState(q.$error)).toBe(error);
    expect(error.message).toBe('mapData failed');
    expect(error.cause).toBe(cause);
    expect(isMappingError(new Error('mapData failed'))).toBe(false);
  });

  it('passes deferred mapping errors to mapError before the effect runs', async () => {
    const barrier = createBarrier({ active: true });
    const effect = createEffect((id: number) => id);
    const q = createQuery({
      effect,
      barrier,
      mapParams: (_key: string): number => {
        throw null;
      },
      mapError: ({ error }) => (isMappingError(error) ? { stage: error.stage, value: error.cause } : null),
    });
    const scope = fork();
    const run = allSettled(q.startAsync, { scope, params: 'a' });
    await allSettled(barrier.unlock, { scope });
    expect(await run).toEqual({ status: 'fail', value: { stage: 'mapParams', value: null } });
  });

  it('never retries a completed write even if mapping throws undefined', async () => {
    const write = vi.fn((id: number) => id);
    const m = createMutation({
      effect: createEffect(write),
      retry: 2,
      mapData: (): number => {
        throw undefined;
      },
      mapError: () => {
        throw new Error('mapper failed');
      },
    });
    const scope = fork();
    const result = await allSettled(m.mutateAsync, { scope, params: 1 });
    expect(result).toMatchObject({ status: 'fail', value: { stage: 'mapData', message: 'mapData failed' } });
    expect(scope.getState(m.$error)).toBe(result.value);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('classifies explicit cache access and quietly drops an unmappable prefetch', async () => {
    const handler = vi.fn((n: number) => n);
    const q = createQuery({
      effect: createEffect(handler),
      cache: true,
      mapParams: (_: string): number => {
        throw 'bad input';
      },
    });
    const scope = fork();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await allSettled(q.prefetch, { scope, params: 'x' });
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
    const results = [
      await allSettled(q.cache.read, { scope, params: 'x' }),
      await allSettled(q.cache.write, { scope, params: { params: 'x', value: 1 } }),
      await allSettled(q.cache.remove, { scope, params: 'x' }),
    ];
    for (const result of results)
      expect(result).toMatchObject({ status: 'fail', value: { stage: 'mapParams', cause: 'bad input' } });
    expect(handler).not.toHaveBeenCalled();
    expect(scope.getState(q.$status)).toBe('initial');
  });

  it.each(['cache', 'fallback'])('classifies a failed %s transformation', async (source) => {
    const cause = { reason: 'wrong shape' };
    const handler = vi.fn(async (): Promise<number> => {
      throw Error('offline');
    });
    const q = createQuery({
      effect: createEffect(handler),
      cache: true,
      fallback: 1,
      mapData: (): string => {
        throw cause;
      },
    });
    const scope = fork();
    if (source === 'cache')
      await allSettled(q.cache.write, { scope, params: { params: undefined, value: 1 } });
    const run = await allSettled(q.startAsync, { scope });
    expect(run).toMatchObject({ status: 'fail', value: { stage: 'mapData', cause } });
    expect(handler).toHaveBeenCalledTimes(source === 'cache' ? 0 : 1);
    expect(scope.getState(q.$recovered)).toBe(false);
  });

  it.each([true, false])(
    'treats a failed stale transformation as a miss, refresh success = %s',
    async (success) => {
      const offline = new Error('offline');
      const query = createQuery({
        effect: createEffect((): number => {
          if (!success) throw offline;
          return 2;
        }),
        cache: {
          adapter: { ...inMemoryCache(), get: () => ({ value: 1, storedAt: 1 }) },
          staleAfter: 1,
          swr: { silent: true },
        },
        mapData: ({ result }) => {
          if (result === 1) throw Error('stale');
          return result;
        },
      });
      const scope = fork();
      const finished = vi.fn();
      createWatch({ unit: query.finished.finally, scope, fn: finished });
      await allSettled(query.start, { scope });
      expect(finished).toHaveBeenCalledTimes(1);
      expect(scope.getState(query.$error)).toBe(success ? null : offline);
      expect(scope.getState(query.$status)).toBe(success ? 'done' : 'fail');
    },
  );
});
