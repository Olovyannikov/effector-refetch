import { allSettled, attach, createStore, createWatch, fork } from 'effector';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  createContract,
  createInfiniteQuery,
  createJsonMutation,
  createJsonQuery,
  createJsonRequestFx,
  createMutation,
  createQueryFactory,
  isMappingError,
  isValidationError,
  isHttpError,
  RequestError,
  ValidationError,
  retry,
} from '../src';

const url = 'https://api.test/save';

function stub(respond: () => Response) {
  const fetch = vi.fn(respond);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('JSON response handling', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports a failed validation after the request effect resolves', async () => {
    const query = createJsonQuery<void, number>({
      request: { url },
      validate: ({ result }) => result >= 0 || ['Invalid count'],
    });
    const scope = fork({ handlers: [[query.effect, () => -1]] });
    const transport = vi.fn();
    const failure = vi.fn();
    createWatch({ unit: query.effect.doneData, scope, fn: transport });
    createWatch({ unit: query.finished.fail, scope, fn: failure });

    const outcome = await allSettled(query.startAsync, { scope });
    const error = scope.getState(query.$error);
    expect(transport).toHaveBeenCalledWith(-1);
    expect(error).toBeInstanceOf(ValidationError);
    expect(failure).toHaveBeenCalledWith({ params: undefined, error });
    expect(outcome).toEqual({ status: 'fail', value: error });
  });

  it('maps terminal write failures without retrying a successful transport', async () => {
    const fetch = stub(() => new Response('3'));
    const save = createQueryFactory().createJsonMutation({
      request: { url },
      response: { contract: createContract({ parse: (raw) => Number(raw) }) },
      mapData: () => {
        throw new Error('Cannot display count');
      },
      mapError: ({ error }) => {
        if (isMappingError(error)) return error.stage;
        if (isValidationError(error)) return 'invalid';
        return error.kind;
      },
      retry: { times: 1, filter: () => true },
    });
    const scope = fork();
    expect(await allSettled(save.mutateAsync, { scope })).toEqual({ status: 'fail', value: 'mapData' });
    expect(scope.getState(save.$error)).toBe('mapData');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([204, 205])('POST %i settles once with null and never reads the body', async (status) => {
    const response = new Response(null, { status });
    const json = vi.spyOn(response, 'json');
    const fetch = stub(() => response);
    const save = createJsonMutation<void, null>({ request: { url }, retry: 2 });
    expectTypeOf(save.mutateAsync).returns.resolves.toEqualTypeOf<null>();
    const scope = fork();
    const done = vi.fn();
    const fail = vi.fn();
    createWatch({ unit: save.finished.done, scope, fn: done });
    createWatch({ unit: save.finished.fail, scope, fn: fail });
    const result = await allSettled(save.mutateAsync, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(json).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'done', value: null });
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith({ params: undefined, result: null });
    expect(fail).not.toHaveBeenCalled();
    expect(scope.getState(save.$status)).toBe('done');
    expect(scope.getState(save.$pending)).toBe(false);
  });

  it('returns typed null from a sourced effect and clears previous query data', async () => {
    stub(() => new Response(null, { status: 205 }));
    const effect = createJsonRequestFx<void, null>({ url: createStore(url), method: 'DELETE' });
    expectTypeOf(effect).returns.resolves.toEqualTypeOf<null>();
    const scope = fork();
    expect(await allSettled(effect, { scope })).toEqual({ status: 'done', value: null });
    const query = createJsonQuery<void, string | null>({ request: { url }, initialData: 'old' });
    expectTypeOf(query.startAsync).returns.resolves.toEqualTypeOf<string | null>();
    expect(await allSettled(query.startAsync, { scope })).toEqual({ status: 'done', value: null });
    expect(scope.getState(query.$data)).toBeNull();
  });

  it('passes an empty success through validation and mapping', async () => {
    const fetch = stub(() => new Response(null, { status: 204 }));
    const save = createJsonMutation<void, null, string>({
      request: { url },
      validate: ({ result }) => result === null,
      mapData: ({ result }) => (result === null ? 'saved' : 'unexpected'),
      retry: 2,
    });
    expect(await allSettled(save.mutateAsync, { scope: fork() })).toEqual({ status: 'done', value: 'saved' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['{bad', ''])('reports invalid 200 JSON %j without retrying the write', async (body) => {
    const fetch = stub(() => new Response(body));
    const query = createJsonQuery({ request: { url, method: 'POST' } });
    retry(query, { times: 2, filter: () => true });
    const scope = fork();
    const outcome = await allSettled(query.startAsync, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    const error = scope.getState(query.$error);
    expect(outcome).toEqual({ status: 'fail', value: error });
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ kind: 'parse', reason: 'parse', cause: expect.any(SyntaxError) });
    expect(isHttpError(error)).toBe(false);
  });

  it('does not repeat a JSON write when reading the successful body fails', async () => {
    const cause = new TypeError('stream closed');
    const fetch = stub(() => {
      const response = new Response('ok');
      vi.spyOn(response, 'json').mockRejectedValue(cause);
      return response;
    });
    const save = createJsonMutation({ request: { url }, retry: 2 });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(save.$error)).toMatchObject({ kind: 'body', reason: 'body', cause });
  });

  it('also stops on malformed JSON in the separate infinite refetch loop', async () => {
    let body = '[]';
    const fetch = stub(() => new Response(body));
    const query = createInfiniteQuery({
      effect: createJsonRequestFx<{ params: void; pageParam: number }, number[]>({ url, method: 'POST' }),
      initialPageParam: 0,
      getNextPageParam: () => undefined,
      retry: 2,
    });
    const scope = fork();
    await allSettled(query.start, { scope });
    body = 'malformed';
    await allSettled(query.refetchAll, { scope });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(scope.getState(query.$error)).toMatchObject({ reason: 'parse' });
  });

  it('does not replay a successful POST on a rejected contract', async () => {
    const fetch = stub(() => new Response('{"ok":false}'));
    const save = createJsonMutation({
      request: { url },
      response: { contract: createContract({ isData: () => false }) },
      retry: 2,
    });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(save.$error)).toBeInstanceOf(ValidationError);
  });

  it('blocks validation retries for a reusable JSON write effect even with an explicit filter', async () => {
    const fetch = stub(() => new Response(null, { status: 204 }));
    const effect = createJsonRequestFx<void, null>({ url: createStore(url), method: 'PUT' });
    const save = createMutation({ effect, validate: () => false, retry: { times: 2, filter: () => true } });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(save.$error)).toBeInstanceOf(ValidationError);
  });

  it('preserves the write guard through attach and a throwing validator', async () => {
    const fetch = stub(() => new Response('{"ok":true}'));
    const effect = createJsonRequestFx<number>({ url, method: 'PATCH' });
    const wrapped = attach({ effect, mapParams: (id: string) => Number(id) });
    const save = createMutation({
      effect: wrapped,
      validate: () => {
        throw new Error('schema mismatch');
      },
      retry: { times: 2, filter: () => true },
    });
    const scope = fork();
    await allSettled(save.mutate, { scope, params: '7' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(save.$error)).toBeInstanceOf(ValidationError);
  });

  it('stops on GET validation errors by default', async () => {
    const fetch = stub(() => new Response('false'));
    const query = createJsonQuery<void, boolean>({
      request: { url },
      validate: ({ result }) => result,
      retry: 1,
    });
    const scope = fork();
    await allSettled(query.start, { scope });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scope.getState(query.$error)).toBeInstanceOf(ValidationError);
  });

  it('keeps transport failures retryable and preserves the network error', async () => {
    const cause = new TypeError('offline');
    const fetch = stub(() => {
      throw cause;
    });
    const save = createJsonMutation({ request: { url }, retry: 1 });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(scope.getState(save.$error)?.reason).toBe(cause);
  });

  it('keeps the HTTP status when the server sends a non-JSON error body', async () => {
    stub(() => new Response('Bad Gateway', { status: 502 }));
    const effect = createJsonRequestFx({ url });
    const result = await allSettled(effect, { scope: fork() });
    expect(result.status).toBe('fail');
    expect(isHttpError(result.value, 502)).toBe(true);
  });
});
