import { allSettled, createWatch, fork, serialize } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJsonMutation,
  createJsonQuery,
  createJsonRequestFx,
  createMutation,
  createRequestFx,
  createQuery,
  isAbortError,
  isHttpError,
  isRequestError,
  isTimeoutError,
  normalizeRequestError,
  RequestError,
} from '../src';

const url = 'https://api.test/profile';

describe('request error kinds', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the original rejection through the effect and query when normalization is disabled', async () => {
    const raw = { code: 'offline' };
    const loadFx = createRequestFx<void, number>(
      async () => {
        throw raw;
      },
      { normalizeErrors: false },
    );
    const read = createQuery({ effect: loadFx });
    const mapError = vi.fn(({ error }: { error: unknown }) =>
      isRequestError(error) ? error.kind : 'offline',
    );
    const write = createMutation({ effect: loadFx, mapError });
    const scope = fork();

    expect((await allSettled(loadFx, { scope })).value).toBe(raw);
    expect((await allSettled(read.startAsync, { scope })).value).toBe(raw);
    expect(scope.getState(read.$error)).toBe(raw);
    expect(isRequestError(scope.getState(read.$error))).toBe(false);
    expect(await allSettled(write.mutateAsync, { scope })).toEqual({ status: 'fail', value: 'offline' });
    expect(mapError.mock.calls[0][0].error).toBe(raw);
    expect(scope.getState(write.$error)).toBe('offline');
  });

  it.each([true, false])(
    'handles thrown primitives with normalizeErrors set to %s',
    async (normalizeErrors) => {
      const request = createRequestFx<void, number>(
        () => {
          throw 'offline';
        },
        { normalizeErrors },
      );
      const outcome = await allSettled(request, { scope: fork() });
      expect(outcome.status).toBe('fail');
      if (normalizeErrors) {
        expect(outcome.value).toBeInstanceOf(RequestError);
        expect(outcome.value).toMatchObject({ kind: 'request', cause: 'offline' });
      } else {
        expect(outcome.value).toBe('offline');
      }
    },
  );

  it('still aborts the request and discards the rejection when normalization is disabled', async () => {
    const aborted = vi.fn();
    const effect = createRequestFx<void, number>(
      (_, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            aborted();
            reject('stopped');
          });
        }),
      { normalizeErrors: false },
    );
    const query = createQuery({ effect });
    const scope = fork();
    const pending = allSettled(query.startAsync, { scope });
    await allSettled(query.cancel, { scope });
    expect(aborted).toHaveBeenCalledOnce();
    expect(isAbortError((await pending).value)).toBe(true);
    expect(scope.getState(query.$error)).toBeNull();
  });

  it('preserves the original HTTP client exception and normalized status and data', async () => {
    const cause = { message: 'not found', response: { status: 404, data: { id: 123 } } };
    const request = createRequestFx<void, number>(() => {
      throw cause;
    });
    const result = await allSettled(request, { scope: fork() });
    if (result.status !== 'fail') throw Error('expected request failure');
    const error = result.value;
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ kind: 'http', status: 404, data: { id: 123 } });
    expect(error.cause).toBe(cause);
    expect(error.reason).toBe(cause);
    expect(isHttpError(error, 404)).toBe(true);
    expect(normalizeRequestError(error)).toBe(error);
  });

  it('distinguishes a rejected fetch from request setup, even for the same exception', async () => {
    const cause = new TypeError('offline');
    const fetch = vi.fn().mockRejectedValue(cause);
    vi.stubGlobal('fetch', fetch);
    const badHeaders = createJsonRequestFx({
      url,
      headers: () => {
        throw cause;
      },
    });
    await expect(badHeaders()).rejects.toMatchObject({ kind: 'request', cause });
    expect(fetch).not.toHaveBeenCalled();
    const q = createJsonQuery({ request: { url } });
    const scope = fork();
    const failed = vi.fn();
    createWatch({ unit: q.finished.fail, scope, fn: failed });
    const result = await allSettled(q.startAsync, { scope });
    const error = scope.getState(q.$error);
    expect(error).toMatchObject({ kind: 'network' });
    expect(error?.cause).toBe(cause);
    expect(error?.reason).toBe(cause);
    expect(failed.mock.calls[0][0].error).toBe(error);
    expect(result).toEqual({ status: 'fail', value: error });
    expect(normalizeRequestError(cause).kind).toBe('request');
  });

  it('classifies body serialization as request setup before invoking fetch', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const save = createJsonRequestFx({ url, method: 'POST', body: () => ({ id: 1n }) });
    await expect(save()).rejects.toMatchObject({ kind: 'request', cause: expect.any(TypeError) });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not trust an untyped status or confuse HTTP errors with timeouts', () => {
    const error = normalizeRequestError({ status: 'unknown' });
    expect(error.kind).toBe('request');
    expect(isHttpError(error)).toBe(false);
    const timeoutResponse = new RequestError('gateway timeout', { status: 504, reason: 'timeout' });
    expect(timeoutResponse.kind).toBe('http');
    expect(isHttpError(timeoutResponse, 504)).toBe(true);
    expect(isTimeoutError(timeoutResponse)).toBe(false);
  });

  it('keeps malformed HTTP error bodies under the HTTP status', async () => {
    vi.stubGlobal('fetch', async () => new Response('gateway failure', { status: 502 }));
    const save = createJsonMutation({ request: { url } });
    const scope = fork();
    const result = await allSettled(save.mutateAsync, { scope });
    expect(result).toMatchObject({
      status: 'fail',
      value: { kind: 'http', status: 502, data: null, cause: expect.any(SyntaxError) },
    });
    expect(isHttpError(scope.getState(save.$error), 502)).toBe(true);
  });

  it.each(['http', 'network', 'timeout', 'parse', 'body', 'request'] as const)(
    'restores %s after SSR without transferring exception internals',
    async (kind) => {
      const secret = {
        token: 'secret',
        toJSON() {
          throw Error('do not serialize the exception');
        },
      };
      const cause = Object.assign(new TypeError('failed'), secret);
      const error =
        kind === 'network'
          ? cause
          : new RequestError('failed', {
              status: kind === 'http' ? 404 : undefined,
              reason: kind === 'request' ? cause : kind,
              cause,
              data: secret,
            });
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
      const q = createJsonQuery({ name: 'failure-' + kind, request: { url } });
      const scope = fork();
      await allSettled(q.start, { scope });
      expect(scope.getState(q.$error)?.kind).toBe(kind);
      expect(scope.getState(q.$error)?.cause).toBe(cause);
      const json = JSON.stringify(serialize(scope));
      expect(json).not.toContain('secret');
      const client = fork({ values: JSON.parse(json) });
      const restored = client.getState(q.$error);
      expect(restored).toBeInstanceOf(RequestError);
      expect(restored?.kind).toBe(kind);
      expect(restored?.cause).toBeUndefined();
      expect(restored?.data).toBeUndefined();
      expect(isHttpError(restored, 404)).toBe(kind === 'http');
      expect(isTimeoutError(restored)).toBe(kind === 'timeout');
    },
  );

  it('distinguishes thrown marker strings from timeout and decoding failures across SSR', async () => {
    const q = createQuery({
      name: 'client',
      effect: createRequestFx<void, number>(() => {
        throw 'timeout';
      }),
    });
    const scope = fork();
    await allSettled(q.start, { scope });
    const client = fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
    for (const current of [scope, client]) {
      const error = current.getState(q.$error);
      expect(isTimeoutError(error)).toBe(false);
      expect(error?.kind).toBe('request');
    }
  });

  it('classifies a per-attempt timeout and preserves its reason', async () => {
    vi.useFakeTimers();
    try {
      const q = createQuery({
        timeout: 10,
        effect: createRequestFx<void, number>(
          (_, { signal }) =>
            new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason));
            }),
        ),
      });
      const scope = fork();
      const request = allSettled(q.startAsync, { scope });
      await vi.advanceTimersByTimeAsync(10);
      await request;
      const error = scope.getState(q.$error);
      expect(isTimeoutError(error)).toBe(true);
      expect(error).toMatchObject({ kind: 'timeout', reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});
