import { allSettled, createEffect, createEvent, createWatch, fork, scopeBind } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createContract,
  createQuery,
  createMutation,
  createJsonMutation,
  createJsonQuery,
  inMemoryCache,
  dehydrate,
  standardSchemaContract,
  zodContract,
  runtypesContract,
  superstructContract,
  ioTsContract,
  typedContract,
  ValidationError,
} from '../src';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('contract parsing', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the transformed value and evaluates a Zod schema once per candidate', async () => {
    const safeParse = vi.fn((raw: unknown) =>
      raw === 'bad'
        ? { success: false as const, error: { issues: [{ path: ['count'], message: 'invalid' }] } }
        : { success: true as const, data: Number(raw) },
    );
    const query = createQuery({
      effect: createEffect((value: string) => value),
      contract: zodContract({ safeParse }),
      validate: ({ result }) => typeof result === 'number',
      mapData: ({ result }) => result + 1,
    });
    const scope = fork();
    expect(await allSettled(query.startAsync, { scope, params: '41' })).toEqual({
      status: 'done',
      value: 42,
    });
    await allSettled(query.start, { scope, params: 'bad' });
    expect(scope.getState(query.$error)).toMatchObject({
      validationErrors: ['count: invalid'],
      value: 'bad',
    });
    expect(safeParse).toHaveBeenCalledTimes(2);
  });

  it('supports asynchronous Standard Schema success and issues', async () => {
    const validate = vi.fn(async (value: unknown) =>
      value === 'bad' ? { issues: [{ message: 'no' }] } : { value: Number(value) },
    );
    const query = createQuery({
      handler: (s: string) => s,
      contract: standardSchemaContract({ '~standard': { validate } }),
    });
    const scope = fork();
    await allSettled(query.start, { scope, params: '7' });
    expect(scope.getState(query.$data)).toBe(7);
    await allSettled(query.start, { scope, params: 'bad' });
    expect(scope.getState(query.$error)).toMatchObject({ validationErrors: ['no'] });
    expect(validate).toHaveBeenCalledTimes(2);
  });

  it('preserves every structural adapter output', async () => {
    for (const contract of [
      runtypesContract({ validate: () => ({ success: true as const, value: 5 }) }),
      superstructContract<number>({ validate: () => [undefined, 5] }),
      ioTsContract({ decode: () => ({ _tag: 'Right' as const, right: 5 }) }),
      typedContract(() => 5),
    ]) {
      const op = createMutation({ handler: (_p: void) => '5', contract });
      expect(await allSettled(op.mutateAsync, { scope: fork() })).toEqual({ status: 'done', value: 5 });
    }
  });

  it('passes parsed text to validate then mapData on a JSON query', async () => {
    vi.stubGlobal('fetch', async () => new Response('41'));
    const query = createJsonQuery({
      request: { url: '/count' },
      response: { format: 'text', contract: createContract({ parse: async (raw) => Number(raw) }) },
      validate: ({ result }) => result === 41,
      mapData: ({ result }) => result + 1,
    });
    expect(await allSettled(query.startAsync, { scope: fork() })).toEqual({ status: 'done', value: 42 });
  });

  it('rejects a confirmed write once and keeps the parser cause and input', async () => {
    const cause = new Error('bad response');
    const fetch = vi.fn(async () => new Response('{"ok":false}'));
    vi.stubGlobal('fetch', fetch);
    const validate = vi.fn();
    const save = createJsonMutation({
      request: { url: '/save' },
      response: {
        contract: createContract({
          parse: async (): Promise<number> => {
            throw cause;
          },
        }),
      },
      validate,
      retry: { times: 2, filter: () => true },
    });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(validate).not.toHaveBeenCalled();
    expect(scope.getState(save.$error)).toMatchObject({
      name: 'ValidationError',
      cause,
      value: { ok: false },
      validationErrors: ['bad response'],
    });
  });

  it.each(['cancel', 'reset', 'supersede'] as const)('discards late parses on %s', async (action) => {
    const pending = deferred<number>();
    const started = deferred<AbortSignal>();
    const map = vi.fn(({ result }: { result: number }) => result);
    const query = createQuery({
      effect: createEffect((s: string) => s),
      contract: createContract({
        parse: (raw, { signal }) => {
          if (raw === 'old') {
            started.resolve(signal);
            return pending.promise;
          }
          return 2;
        },
      }),
      mapData: map,
      cache: true,
    });
    const scope = fork();
    const first = allSettled(query.startAsync, { scope, params: 'old' });
    const signal = await started.promise;
    expect(scope.getState(query.$pending)).toBe(true);
    expect(scope.getState(query.$fetching)).toBe(false);
    if (action === 'supersede') await allSettled(query.start, { scope, params: 'new' });
    else await allSettled(query[action], { scope });
    expect(signal.aborted).toBe(true);
    expect(await first).toMatchObject({ status: 'fail', value: { name: 'AbortError' } });
    pending.resolve(99);
    await allSettled(scope);
    expect(scope.getState(query.$data)).toBe(action === 'supersede' ? 2 : null);
    expect(map).toHaveBeenCalledTimes(action === 'supersede' ? 1 : 0);
    expect(await scopeBind(query.cache.read, { scope })('old')).toBeNull();
  });

  it('stores raw values and never feeds a transformation its own output', async () => {
    const handler = vi.fn((id: number) => String(id));
    const query = createQuery({
      handler,
      cache: true,
      contract: createContract({
        parse: async (raw) => {
          if (typeof raw !== 'string') throw new Error('need text');
          return Number(raw) + 1;
        },
      }),
      validate: ({ result }) => result > 0,
    });
    const scope = fork();
    await allSettled(query.prefetch, { scope, params: 3 });
    const read = scopeBind(query.cache.read, { scope });
    expect(await read(3)).toMatchObject({ value: '3' });
    await allSettled(query.start, { scope, params: 3 });
    expect(scope.getState(query.$data)).toBe(4);
    await scopeBind(query.cache.write, { scope })({ params: 3, value: '8' });
    await allSettled(query.start, { scope, params: 3 });
    expect(scope.getState(query.$data)).toBe(9);
    await expect(scopeBind(query.cache.write, { scope })({ params: 3, value: '-2' })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('treats a failed external cache parse as a miss', async () => {
    const adapter = inMemoryCache();
    const query = createQuery({
      handler: (_p: void) => '2',
      cache: { adapter },
      contract: createContract({
        parse: (raw) => {
          if (raw === 'broken') throw new Error('bad cache');
          return Number(raw);
        },
      }),
    });
    const scope = fork();
    await allSettled(query.prefetch, { scope });
    await adapter.set(dehydrate(adapter)[0]!.key, 'broken', Date.now());
    expect(await scopeBind(query.cache.read, { scope })()).toBeNull();
    expect(await allSettled(query.startAsync, { scope })).toEqual({ status: 'done', value: 2 });
  });

  it('discards an explicit write when its cache was purged during parsing', async () => {
    const purge = createEvent();
    const gate = deferred<number>();
    const query = createQuery({
      handler: (_p: void) => '2',
      cache: { purge },
      contract: createContract({ parse: () => gate.promise }),
    });
    const scope = fork();
    const write = scopeBind(query.cache.write, { scope })({ params: undefined, value: '2' });
    scopeBind(purge, { scope })();
    gate.resolve(2);
    await expect(write).rejects.toThrow();
    expect(await scopeBind(query.cache.read, { scope })()).toBeNull();
  });

  it('parses a fallback before mapping and preserves the original error for an invalid fallback', async () => {
    const error = new Error('unavailable');
    const q = createQuery({
      handler: async (_: string): Promise<string> => {
        throw error;
      },
      contract: createContract({
        parse: (raw) => {
          if (raw === 'bad') throw new Error('bad fallback');
          return Number(raw);
        },
      }),
      fallback: ({ params }) => params,
      mapData: ({ result }) => result + 1,
    });
    const scope = fork();
    expect(await allSettled(q.startAsync, { scope, params: '4' })).toEqual({ status: 'done', value: 5 });
    expect(await allSettled(q.startAsync, { scope, params: 'bad' })).toEqual({
      status: 'fail',
      value: error,
    });
  });

  it('cancels a pending fallback parse without emitting recovery', async () => {
    const started = deferred<void>();
    const pending = deferred<number>();
    const query = createQuery({
      effect: createEffect(async (): Promise<string> => {
        throw new Error('offline');
      }),
      fallback: '42',
      contract: createContract({
        parse: () => {
          started.resolve();
          return pending.promise;
        },
      }),
    });
    const scope = fork();
    const recovered = vi.fn();
    createWatch({ unit: query.finished.recovered, scope, fn: recovered });
    const call = allSettled(query.startAsync, { scope });
    await started.promise;
    await allSettled(query.cancel, { scope });
    expect(await call).toMatchObject({ status: 'fail', value: { name: 'AbortError' } });
    pending.resolve(42);
    await allSettled(scope);
    expect(recovered).not.toHaveBeenCalled();
    expect(scope.getState(query.$recovered)).toBe(false);
    expect(scope.getState(query.$data)).toBeNull();
  });

  it('uses the asynchronous Zod reader once when available', async () => {
    const safeParse = vi.fn(() => ({ success: true as const, data: 0 }));
    const safeParseAsync = vi.fn(async () => ({ success: true as const, data: 7 }));
    const q = createQuery({
      handler: (_p: void) => '7',
      contract: zodContract({ safeParse, safeParseAsync }),
    });
    expect(await allSettled(q.startAsync, { scope: fork() })).toEqual({ status: 'done', value: 7 });
    expect(safeParse).not.toHaveBeenCalled();
    expect(safeParseAsync).toHaveBeenCalledTimes(1);
  });

  it('shares one pending parser across callers of the same cache key', async () => {
    const started = deferred<void>();
    const gate = deferred<number>();
    const parse = vi.fn(() => {
      started.resolve();
      return gate.promise;
    });
    const query = createQuery({
      handler: (id: number) => String(id),
      cache: true,
      contract: createContract({ parse }),
    });
    const scope = fork();
    const run = scopeBind(query.startAsync, { scope });
    const first = run(4);
    await started.promise;
    const second = run(4);
    gate.resolve(4);
    expect(await Promise.all([first, second])).toEqual([4, 4]);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending cache read without starting a transport', async () => {
    const entered = deferred<void>();
    const gate = deferred<number>();
    let reading = false;
    const handler = vi.fn((id: number) => String(id));
    const query = createQuery({
      handler,
      cache: true,
      contract: createContract({
        parse: (raw) => {
          if (!reading) return Number(raw);
          entered.resolve();
          return gate.promise;
        },
      }),
    });
    const scope = fork();
    await allSettled(query.prefetch, { scope, params: 3 });
    reading = true;
    const run = allSettled(query.startAsync, { scope, params: 3 });
    await entered.promise;
    await allSettled(query.cancel, { scope });
    expect(await run).toMatchObject({ status: 'fail', value: { name: 'AbortError' } });
    gate.reject(new Error('late'));
    await allSettled(scope);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$data)).toBeNull();
    expect(scope.getState(query.$error)).toBeNull();
  });
});
