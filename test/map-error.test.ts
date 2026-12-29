import { allSettled, createEffect, createWatch, fork, serialize } from 'effector';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  createQuery,
  createJsonMutation,
  createJsonQuery,
  createInfiniteQuery,
  createBarrier,
  createContract,
  createMutation,
  createQueryFactory,
  isTimeoutError,
  isMappingError,
  ValidationError,
} from '../src';

afterEach(() => vi.unstubAllGlobals());

describe('mapError', () => {
  it('shares one public error across state, events and all joined async callers', async () => {
    const raw = new Error('offline');
    const effect = createEffect<number, string, Error>(async () => {
      throw raw;
    });
    const mapError = vi.fn(({ error, params }: { error: Error; params: number }) => ({
      id: params,
      reason: error.message,
    }));
    const query = createQuery({ effect, cache: true, mapError });
    const scope = fork();
    const seen: unknown[] = [];
    for (const unit of [query.finished.fail, query.inspect.fail]) {
      createWatch({ unit, scope, fn: ({ error }) => seen.push(error) });
    }
    createWatch({
      unit: query.settled,
      scope,
      fn: (o) => {
        if (o.status === 'fail') seen.push(o.error);
      },
    });
    const run = () => allSettled(query.startAsync, { scope, params: 7 });
    const [a, b] = await Promise.all([run(), run()]);
    const mapped = scope.getState(query.$error);
    expect(mapped).toEqual({ id: 7, reason: 'offline' });
    expect(seen).toHaveLength(4);
    for (const error of [...seen, a.value, b.value, scope.getState(query.$state).error])
      expect(error).toBe(mapped);
    expect(mapError).toHaveBeenCalledTimes(1);
    expect((await allSettled(query.effect, { scope, params: 7 })).value).toBe(raw);
    expect(mapError).toHaveBeenCalledTimes(1);
  });

  it.each(['mapParams', 'mapData', 'validate'] as const)('maps a failure from %s', async (phase) => {
    const cause = new Error('broken');
    const mapError = vi.fn(({ error, params }: { error: Error; params: number }) => ({
      id: params,
      message: error.message,
    }));
    const q = createQuery({
      effect: createEffect((id: number) => id),
      mapParams: (id: number) => {
        if (phase === 'mapParams') throw cause;
        return id;
      },
      validate: () => {
        if (phase === 'validate') throw cause;
      },
      mapData: ({ result }) => {
        if (phase === 'mapData') throw cause;
        return result;
      },
      mapError,
    });
    const scope = fork();
    const outcome = await allSettled(q.startAsync, { scope, params: 2 });
    expect(outcome).toEqual({ status: 'fail', value: { id: 2, message: 'broken' } });
    expect(scope.getState(q.$error)).toBe(outcome.value);
    expect(mapError).toHaveBeenCalledTimes(1);
    if (phase === 'validate') expect(mapError.mock.calls[0]![0].error).toBeInstanceOf(ValidationError);
  });

  it('maps parameter failures after admission through a locked barrier', async () => {
    const barrier = createBarrier({ active: true });
    const q = createQuery({
      effect: createEffect((n: number) => n),
      barrier,
      mapParams: (_: number): number => {
        throw new Error('params');
      },
      mapError: ({ params }) => 'failed ' + params,
    });
    const scope = fork();
    const run = allSettled(q.startAsync, { scope, params: 3 });
    await allSettled(barrier.unlock, { scope });
    expect(await run).toEqual({ status: 'fail', value: 'failed 3' });
  });

  it('uses the raw error in retries and fallback, and shares the public retry error with the overlay', async () => {
    const raw = new Error('again');
    const filter = vi.fn(() => true);
    const fallback = vi.fn(() => 42);
    const mapError = vi.fn(() => ({ reason: 'transient' }));
    const q = createQuery({
      effect: createEffect(async (): Promise<number> => {
        throw raw;
      }),
      retry: { times: 1, filter, suppressIntermediateErrors: false },
      fallback,
      mapError,
    });
    const scope = fork();
    const seen = vi.fn();
    createWatch({ unit: q.inspect.retry, scope, fn: ({ error }) => seen(error, scope.getState(q.$error)) });
    await allSettled(q.start, { scope });
    expect(filter).toHaveBeenCalledWith({ error: raw, attempt: 1 });
    expect(fallback).toHaveBeenCalledWith({ params: undefined, error: raw });
    expect(mapError).toHaveBeenCalledTimes(1);
    const mapped = mapError.mock.results[0]!.value;
    expect(seen.mock.calls[0]![0]).toBe(mapped);
    expect(seen.mock.calls[0]![1]).toBe(mapped);
    expect(scope.getState(q.$data)).toBe(42);
  });

  it('passes validation failures from a typed effect to retry, fallback and recovery', async () => {
    const effect = createEffect<void, number, { code: string }>(async () => -1);
    const filter = vi.fn(() => false);
    const fallback = vi.fn(() => 0);
    const query = createQuery({
      effect,
      validate: ({ result }) => result >= 0,
      retry: { times: 1, filter },
      fallback,
    });
    const scope = fork();
    const recovered = vi.fn();
    const failed = vi.fn();
    createWatch({ unit: query.finished.recovered, scope, fn: recovered });
    createWatch({ unit: effect.fail, scope, fn: failed });
    expect(await allSettled(query.startAsync, { scope })).toEqual({ status: 'done', value: 0 });
    expect(failed).not.toHaveBeenCalled();
    const original = recovered.mock.calls[0]![0].originalError;
    expect(original).toBeInstanceOf(ValidationError);
    expect(filter).toHaveBeenCalledWith(expect.objectContaining({ error: original }));
    expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ error: original }));
    expect(scope.getState(query.$error)).toBeNull();
  });

  it('maps factory input and output failures without retrying the typed effect', async () => {
    const api = createQueryFactory();
    const run = vi.fn(async () => -1);
    const effect = createEffect<void, number, { code: string }>(run);
    const filter = vi.fn(() => true);
    const retry = { times: 1, filter };
    const read = api.createQuery({
      effect,
      retry,
      mapParams: (_key: string) => {
        throw new Error('invalid key');
      },
    });
    const write = api.createMutation({
      effect,
      retry,
      mapData: () => {
        throw new Error('invalid result');
      },
      mapError: ({ error }) =>
        isMappingError(error) ? error.stage : isTimeoutError(error) ? 'timeout' : error.code,
    });
    const scope = fork();
    const outcome = await allSettled(read.startAsync, { scope, params: 'key' });
    expect(outcome).toMatchObject({ status: 'fail', value: { name: 'MappingError', stage: 'mapParams' } });
    expect(scope.getState(read.$error)).toBe(outcome.value);
    expect(run).not.toHaveBeenCalled();
    expect(await allSettled(write.mutateAsync, { scope })).toEqual({ status: 'fail', value: 'mapData' });
    expect(scope.getState(write.$error)).toBe('mapData');
    expect(run).toHaveBeenCalledTimes(1);
    expect(filter).not.toHaveBeenCalled();
  });

  it('maps HTTP failures and parser failures on reads and writes', async () => {
    vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }));
    const q = createJsonQuery({
      request: { url: '/test' },
      response: { format: 'text' },
      mapError: ({ error }) => error.status,
    });
    const scope = fork();
    expect(await allSettled(q.startAsync, { scope })).toEqual({ status: 'fail', value: 503 });
    vi.stubGlobal('fetch', async () => new Response('false'));
    const m = createJsonMutation({
      request: { url: '/test' },
      response: {
        contract: createContract({
          parse: (): boolean => {
            throw new Error('bad');
          },
        }),
      },
      mapError: ({ error }) => error.message,
    });
    expect(await allSettled(m.mutateAsync, { scope })).toEqual({ status: 'fail', value: 'bad' });
    expect(scope.getState(m.$error)).toBe('bad');
  });

  it('maps page and reload errors with public params', async () => {
    const effect = createEffect(
      async ({ pageParam }: { params: string; pageParam: number }): Promise<number> => {
        if (pageParam === 1) throw new Error('next');
        return pageParam;
      },
    );
    const q = createInfiniteQuery({
      effect,
      initialPageParam: 0,
      getNextPageParam: () => 1,
      mapError: ({ params, error }) => params + ':' + error.message,
    });
    const scope = fork();
    await allSettled(q.start, { scope, params: 'x' });
    await allSettled(q.fetchNext, { scope });
    expect(scope.getState(q.$error)).toBe('x:next');
    expect(scope.getState(q.$nextPageError)).toBe('x:next');
    effect.use(async () => {
      throw new Error('again');
    });
    await allSettled(q.refetchAll, { scope });
    expect(scope.getState(q.$error)).toBe('x:again');
  });

  it('keeps discarded mutations outside error mapping', async () => {
    const mapError = vi.fn(() => false);
    const mutation = createMutation({
      handler: (_: void) => 1,
      barrier: createBarrier({ active: true }),
      mapError,
    });
    const scope = fork();
    const waiting = allSettled(mutation.mutateAsync, { scope });
    await allSettled(mutation.cancel, { scope });
    expect(await waiting).toMatchObject({ status: 'fail', value: { name: 'AbortError' } });
    expect(mapError).not.toHaveBeenCalled();
  });

  it('maps silent SWR failures without replacing the visible state', async () => {
    let calls = 0;
    const mapError = vi.fn(() => ({ reason: 'offline' }));
    const q = createQuery({
      handler: (_: void) => {
        if (++calls > 1) throw new Error('failed');
        return 'old';
      },
      cache: { staleAfter: 0, swr: { silent: true } },
      mapError,
    });
    const scope = fork();
    const seen = vi.fn();
    createWatch({ unit: q.finished.failure, scope, fn: seen });
    await allSettled(q.start, { scope });
    const result = await allSettled(q.startAsync, { scope });
    expect(result).toEqual({ status: 'fail', value: { reason: 'offline' } });
    expect(seen.mock.calls[0]![0].error).toBe(result.value);
    expect(mapError).toHaveBeenCalledTimes(1);
    expect(scope.getState(q.$error)).toBeNull();
    expect(scope.getState(q.$data)).toBe('old');
  });

  it('uses the public error in the existing SSR allowlist', async () => {
    const q = createQuery({
      name: 'safe',
      handler: async (_: void): Promise<number> => {
        throw new Error('secret');
      },
      mapError: () => ({ message: 'offline', code: 'OFF', internal: 'private' }),
    });
    const scope = fork();
    await allSettled(q.start, { scope });
    const values = JSON.parse(JSON.stringify(serialize(scope)));
    expect(values['er/safe/$error']).toEqual({ name: 'Error', message: 'offline', code: 'OFF' });
    expect(JSON.stringify(values)).not.toMatch(/secret|private/);
  });

  it('does not drop a falsey mapped value, and preserves raw errors on undefined', async () => {
    const raw = new Error('bad');
    const q = createQuery({
      effect: createEffect(async (_: number): Promise<number> => {
        throw raw;
      }),
      mapError: ({ params }) => (params ? undefined : 0),
    });
    const scope = fork();
    expect(await allSettled(q.startAsync, { scope, params: 0 })).toEqual({ status: 'fail', value: 0 });
    expect(scope.getState(q.$error)).toBe(0);
    expect((await allSettled(q.startAsync, { scope, params: 1 })).value).toBe(raw);
    expect(scope.getState(q.$error)).toBe(raw);
  });
});
