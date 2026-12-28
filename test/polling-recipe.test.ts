import { allSettled, createWatch, fork } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStatsQuery } from '../examples/stats-query';
import { $queryServer, createNetworkBarrier } from '../src';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('polling and error handling recipes', () => {
  it('settles once on the server even when a navigator shim reports offline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { onLine: false });
    const fetch = vi.fn(async () => Response.json({ visitors: 8 }));
    vi.stubGlobal('fetch', fetch);
    const scope = fork({ values: [[$queryServer, true]] });
    const network = createNetworkBarrier({ scope });
    const stats = createStatsQuery(network, 'https://example.test/api/stats');
    expect(scope.getState(network.$online)).toBe(true);
    await allSettled(stats.start, { scope });
    expect(scope.getState(stats.$data)).toEqual({ visitors: 8 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    network.stop();
  });

  it('honors Retry-After, recovers once, then polls from recovery and stops on cancel', async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('busy', { status: 429, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ visitors: 42 }));
    vi.stubGlobal('fetch', fetch);
    const scope = fork();
    const network = createNetworkBarrier({ scope });
    const stats = createStatsQuery(network);
    const outcomes: string[] = [];
    createWatch({ scope, unit: stats.settled, fn: ({ status }) => outcomes.push(status) });
    const start = allSettled(stats.startAsync, { scope });
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(stats.$pending)).toBe(true);
    expect(outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await start).toEqual({ status: 'done', value: { visitors: null } });
    expect(outcomes).toEqual(['recovered']);
    expect(scope.getState(stats.$recovered)).toBe(true);
    expect(scope.getState(stats.$error)).toBeNull();
    expect(await allSettled(stats.cache.read, { scope })).toEqual({ status: 'done', value: null });
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcomes).toEqual(['recovered', 'done']);
    expect(scope.getState(stats.$data)).toEqual({ visitors: 42 });
    expect(scope.getState(stats.$recovered)).toBe(false);
    await allSettled(stats.cancel, { scope });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    network.stop();
  });
});
