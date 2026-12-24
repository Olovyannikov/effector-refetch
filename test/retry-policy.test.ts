import { allSettled, createEffect, fork } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  $queryDefaults,
  createInfiniteQuery,
  createJsonMutation,
  createJsonQuery,
  createMutation,
  createQuery,
  normalizeRequestError,
  RequestError,
  retry,
} from '../src';

const request = { url: '/items' };

function respondOnce(status: number, header: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const fetch = vi.fn(async (_url: string) => new Response('42'));
  fetch.mockResolvedValueOnce(new Response('busy', { status, headers: { 'Retry-After': header } }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('retry policy', () => {
  it.each([
    [429, '2', 10, 2000],
    [503, 'Thu, 01 Jan 2026 00:00:03 GMT', 10, 3000],
    [429, '1', 1500, 1500],
    [408, '0', 10, 10],
    [500, '1', 10, 1000],
    [502, 'Thursday, 01-Jan-26 00:00:02 GMT', 10, 2000],
    [504, 'Thu Jan  1 00:00:02 2026', 10, 2000],
    [503, 'Wed, 31 Dec 2025 23:59:59 GMT', 10, 10],
    [429, '-2', 10, 10],
    [429, '1.5', 10, 10],
    [503, 'invalid', 10, 10],
  ] as const)('waits for HTTP %i with Retry-After %s and delay %i', async (status, header, delay, wait) => {
    const fetch = respondOnce(status, header);
    const query = createJsonQuery<void, number>({ request, retry: { times: 1, delay: () => delay } });
    const scope = fork();
    const pending = allSettled(query.start, { scope });
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$fetching)).toBe(false);
    expect(scope.getState(query.$pending)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await pending;
    expect(scope.getState(query.$data)).toBe(42);
  });

  it('keeps the first caller in its queue slot during Retry-After', async () => {
    const fetch = respondOnce(503, '2');
    const query = createJsonQuery<number, number>({
      request: { url: (id) => '/items/' + id },
      concurrency: 'QUEUE',
      retry: 1,
    });
    const scope = fork();
    const first = allSettled(query.start, { scope, params: 1 });
    const second = allSettled(query.start, { scope, params: 2 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([first, second]);
    expect(fetch.mock.calls.map((args) => args[0])).toEqual(['/items/1', '/items/1', '/items/2']);
  });

  it.each(['filter', 'delay'] as const)('settles the original failure if %s throws', async (callback) => {
    const error = new Error('original');
    const query = createQuery<void, void>({
      handler: async (): Promise<void> => {
        throw error;
      },
      retry: {
        times: 1,
        [callback]: () => {
          throw new Error('policy');
        },
      },
    });
    const scope = fork();
    await allSettled(query.start, { scope });
    expect(scope.getState(query.$error)).toBe(error);
    expect(scope.getState(query.$pending)).toBe(false);
  });

  it('cancels a scoped retry during the server wait', async () => {
    const fetch = respondOnce(429, '10');
    const query = createJsonQuery({ request });
    const scope = fork({ values: [[$queryDefaults, { retry: 1 }]] });
    const pending = allSettled(query.start, { scope });
    await vi.advanceTimersByTimeAsync(500);
    const cancelled = allSettled(query.cancel, { scope });
    await vi.advanceTimersByTimeAsync(10000);
    await Promise.all([pending, cancelled]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$inFlight)).toBe(0);
  });

  it.each([
    [429, '1', 0],
    [404, '1', 1],
    [503, '2147484', 1],
  ] as const)('stops on HTTP %i with Retry-After %s and retry budget %i', async (status, header, times) => {
    const fetch = respondOnce(status, header);
    const query = createJsonQuery({ request, retry: times });
    const scope = fork();
    const pending = allSettled(query.start, { scope });
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$error)).toMatchObject({ status, retryAfterMs: Number(header) * 1000 });
    await pending;
  });

  it('allows an explicit filter to override the HTTP status policy', async () => {
    const fetch = respondOnce(401, '1');
    const query = createJsonQuery({ request });
    retry(query, { times: 1, filter: ({ error }) => error.status === 401 });
    const pending = allSettled(query.start, { scope: fork() });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await pending;
  });

  it('does not apply query defaults to JSON mutations', async () => {
    const fetch = respondOnce(500, '1');
    const mutation = createJsonMutation({ request });
    const scope = fork({ values: [[$queryDefaults, { retry: 1 }]] });
    const pending = allSettled(mutation.start, { scope });
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('honors the retry operator on a mutation', async () => {
    const effect = createEffect(async (): Promise<void> => {
      throw new RequestError('busy', { status: 503 });
    });
    const mutation = createMutation({ effect });
    retry(mutation, 1);
    const calls = vi.fn();
    effect.watch(calls);
    await allSettled(mutation.start, { scope: fork() });
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('stops a paginated read on a permanent HTTP error', async () => {
    const handler = vi.fn(async (_: { params: void; pageParam: number }): Promise<number> => {
      throw new RequestError('forbidden', { status: 403 });
    });
    const query = createInfiniteQuery({
      effect: createEffect(handler),
      initialPageParam: 0,
      getNextPageParam: () => null,
      retry: 2,
    });
    await allSettled(query.start, { scope: fork() });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 404, 409, 422, 501, 505])(
    'does not retry HTTP %i with a scoped retry count',
    async (status) => {
      const handler = vi.fn(async () => {
        throw new RequestError('failed', { status });
      });
      const query = createQuery({ effect: createEffect(handler) });
      await allSettled(query.start, { scope: fork({ values: [[$queryDefaults, { retry: 1 }]] }) });
      expect(handler).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the original error when the header getter throws', () => {
    const cause = {
      response: {
        status: 503,
        get headers(): never {
          throw new Error('inaccessible');
        },
      },
    };
    const error = normalizeRequestError(cause);
    expect(error.status).toBe(503);
    expect(error.cause).toBe(cause);
    expect(error.retryAfterMs).toBeUndefined();
  });

  it.each([new Headers({ 'Retry-After': '4' }), { 'retry-after': '4' }])(
    'reads client response headers',
    (headers) => {
      expect(normalizeRequestError({ response: { status: 503, headers } })).toMatchObject({
        retryAfterMs: 4000,
      });
    },
  );
});
