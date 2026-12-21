import { describe, it, expect, vi } from 'vitest';
import { allSettled, createEffect, createWatch, fork } from 'effector';
import { $queryCache, createContract, createQuery, dehydrate, hydrate, inMemoryCache } from '../src';

describe('cache validation', () => {
  it.each(['reject', 'throw'])('discards an invalid prefetch when checks %s', async (mode) => {
    let calls = 0;
    const query = createQuery({
      effect: createEffect((id: number) => (++calls === 1 ? -1 : id)),
      cache: true,
      validate: ({ result, params }) => {
        if (result !== params && mode === 'throw') throw new Error('invalid');
        return result === params;
      },
    });
    const scope = fork();
    const failed = vi.fn();
    createWatch({ unit: query.finished.fail, scope, fn: failed });
    await allSettled(query.prefetch, { scope, params: 7 });
    expect(scope.getState(query.$data)).toBeNull();
    expect(scope.getState(query.$status)).toBe('initial');
    expect(scope.getState(query.$error)).toBeNull();
    expect(failed).not.toHaveBeenCalled();

    await allSettled(query.start, { scope, params: 7 });
    expect(scope.getState(query.$data)).toBe(7);
    expect(calls).toBe(2);
  });

  it('checks a successful prefetch once before serving it from the private cache', async () => {
    const isData = vi.fn((raw: unknown) => typeof raw === 'number');
    const query = createQuery({
      effect: createEffect((): number => 42),
      cache: true,
      contract: createContract<number>({ isData }),
    });
    const scope = fork();
    await allSettled(query.prefetch, { scope });
    expect(isData).toHaveBeenCalledTimes(1);
    await allSettled(query.start, { scope });
    expect(scope.getState(query.$data)).toBe(42);
    expect(isData).toHaveBeenCalledTimes(1);
  });

  it.each(['start', 'prefetch'] as const)(
    'treats a restored invalid entry as a miss on %s',
    async (action) => {
      const cache = inMemoryCache();
      const server = inMemoryCache();
      const query = createQuery({
        name: 'todos',
        effect: createEffect((id: number) => id),
        cache: true,
        contract: createContract<number>({ isData: (raw) => typeof raw === 'number' }),
      });
      await allSettled(query.prefetch, { scope: fork({ values: [[$queryCache, server]] }), params: 7 });
      const [entry] = dehydrate(server);
      hydrate(cache, [{ ...entry, value: 'bad' }]);
      const scope = fork({ values: [[$queryCache, cache]] });
      await allSettled(query[action], { scope, params: 7 });
      expect(dehydrate(cache)).toEqual([expect.objectContaining({ key: entry.key, value: 7 })]);
      expect(scope.getState(query.$data)).toBe(action === 'start' ? 7 : null);
    },
  );

  it('never displays an invalid stale value from a supplied adapter during revalidation', async () => {
    const adapter = inMemoryCache();
    const query = createQuery({
      effect: createEffect((id: number) => id),
      cache: { adapter, swr: true, staleAfter: 0 },
      validate: ({ result, params }) => result === params,
    });
    const scope = fork();
    await allSettled(query.prefetch, { scope, params: 7 });
    const [entry] = dehydrate(adapter);
    adapter.set(entry.key, -1, 0);
    const seen: Array<number | null> = [];
    createWatch({ unit: query.$data.updates, scope, fn: (value) => seen.push(value) });
    await allSettled(query.start, { scope, params: 7 });
    expect(seen).toEqual([7]);
  });
});
