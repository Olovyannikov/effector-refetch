import { allSettled, createStore, fork, scopeBind } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBarrier, createContract, createQueryFactory } from '../src';

const request = { url: '/items' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('factory JSON operations', () => {
  it('shares the read registry, predicate invalidation and scoped cache reset with ordinary queries', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(++calls)),
    );
    const factory = createQueryFactory({ cache: true });
    const plain = factory.createQuery({ handler: (_: void) => 'local' });
    const read = factory.createJsonQuery<void, number>({ request, initialData: 0 });
    const write = factory.createJsonMutation<void, number>({ request });
    expect(factory.queries).toEqual([plain, read]);

    const scope = fork();
    const other = fork();
    await allSettled(plain.start, { scope });
    await allSettled(read.start, { scope });
    await allSettled(read.start, { scope });
    expect(calls).toBe(1);
    await allSettled(read.start, { scope: other });
    await allSettled(write.mutate, { scope });
    await allSettled(factory.invalidate, { scope, params: { predicate: (q) => q === read } });
    expect(scope.getState(read.$data)).toBe(4);
    expect(await scopeBind(plain.cache.read, { scope })()).toMatchObject({ value: 'local' });

    await allSettled(factory.reset, { scope });
    expect(scope.getState(read.$data)).toBe(0);
    expect(await scopeBind(read.cache.read, { scope })()).toBeNull();
    expect(other.getState(read.$data)).toBe(2);
    expect(await scopeBind(read.cache.read, { scope: other })()).toMatchObject({ value: 2 });
    expect(scope.getState(write.$data)).toBe(3);
  });

  it('retries reads by default and writes only when explicitly configured', async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const { createJsonQuery, createJsonMutation } = createQueryFactory({ retry: 2 });
    const read = createJsonQuery({ request });
    const once = createJsonQuery({ request, retry: 0 });
    const write = createJsonMutation({ request });
    const repeat = createJsonMutation({ request, retry: 1 });
    const scope = fork();
    for (const [op, attempts] of [
      [read, 3],
      [once, 1],
      [write, 1],
      [repeat, 2],
    ] as const) {
      fetch.mockClear();
      await allSettled(op.start, { scope });
      expect(fetch).toHaveBeenCalledTimes(attempts);
    }
  });

  it('gates both methods, cancels only the waiting read and resolves scoped headers on release', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json('ok'));
    vi.stubGlobal('fetch', fetch);
    const barrier = createBarrier({ active: true });
    const headers = createStore({ 'x-user': 'root' });
    const factory = createQueryFactory({ barrier });
    const read = factory.createJsonQuery({ request });
    const write = factory.createJsonMutation<string, string>({
      request: { ...request, headers, body: (title) => ({ title }) },
    });
    const scope = fork({ values: [[headers, { 'x-user': 'Ada' }]] });
    const other = fork();
    const waiting = allSettled(read.start, { scope });
    const independent = allSettled(read.start, { scope: other });
    const saving = allSettled(write.mutate, { scope, params: 'test' });
    expect(fetch).not.toHaveBeenCalled();
    scopeBind(factory.cancel, { scope })();
    await allSettled(barrier.unlock, { scope });
    await Promise.all([waiting, saving]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: { 'x-user': 'Ada' },
      body: '{"title":"test"}',
    });
    expect(scope.getState(write.$data)).toBe('ok');
    await allSettled(barrier.unlock, { scope: other });
    await independent;
    expect(fetch.mock.calls[1][1].method).toBe('GET');
    expect(other.getState(read.$data)).toBe('ok');
  });

  it('aborts an active JSON transport through group cancellation', async () => {
    const fetch = vi.fn(
      (_url: string, { signal }: RequestInit) =>
        new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const factory = createQueryFactory();
    const read = factory.createJsonQuery({ request: { url: createStore('/items') } });
    const scope = fork();
    const done = allSettled(read.startAsync, { scope });
    const signal = fetch.mock.calls[0][1].signal;
    expect(signal?.aborted).toBe(false);
    await allSettled(factory.cancel, { scope });
    expect(signal?.aborted).toBe(true);
    expect(await done).toMatchObject({ status: 'fail', value: { reason: 'cancelled' } });
  });

  it('polls reads with structural sharing until group reset and never polls writes', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ id: 1 }));
    vi.stubGlobal('fetch', fetch);
    const factory = createQueryFactory({ refetchInterval: 100, structuralSharing: true });
    const read = factory.createJsonQuery({ request });
    const write = factory.createJsonMutation({ request });
    const scope = fork();
    await allSettled(read.start, { scope });
    await allSettled(write.mutate, { scope });
    const first = scope.getState(read.$data);
    expect(first).toEqual({ id: 1 });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(scope.getState(read.$data)).toBe(first);
    await allSettled(factory.reset, { scope });
    await vi.advanceTimersByTimeAsync(200);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('overrides read defaults and preserves text parsing, mapping and raw cache entries', async () => {
    const fetch = vi.fn(async () => new Response('42'));
    vi.stubGlobal('fetch', fetch);
    const factory = createQueryFactory({ enabled: createStore(false), cache: false });
    const disabled = factory.createJsonQuery({ request });
    const write = factory.createJsonMutation({ request });
    const read = factory.createJsonQuery({
      request,
      enabled: createStore(true),
      cache: true,
      response: { format: 'text', contract: createContract({ parse: async (raw) => Number(raw) }) },
      mapData: ({ result }) => result + 1,
    });
    const scope = fork();
    await allSettled(disabled.start, { scope });
    expect(fetch).not.toHaveBeenCalled();
    await allSettled(write.mutate, { scope });
    expect(scope.getState(write.$data)).toBe(42);
    expect(await scopeBind(read.startAsync, { scope })()).toBe(43);
    expect(await scopeBind(read.cache.read, { scope })()).toMatchObject({ value: '42' });
  });
});
