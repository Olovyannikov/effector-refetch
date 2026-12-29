import { allSettled, fork } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJsonRequestFx,
  createQuery,
  createRequestFx,
  isHttpError,
  normalizeRequestError,
  RequestError,
} from '../src';

function unavailable(): never {
  throw new Error('unavailable');
}

describe('request exception metadata', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the response once and retains status, headers and fallback data independently', () => {
    const data = { source: 'client' };
    const readMethod = vi.fn(() => (name: string) => (name === 'Retry-After' ? '3' : undefined));
    const headers = {
      get get() {
        return readMethod();
      },
    };
    const response = vi.fn(() => ({
      status: 429,
      get data() {
        return unavailable();
      },
      headers,
    }));
    const raw = {
      get response() {
        return response();
      },
      data,
      message: 'slow down',
    };
    const error = normalizeRequestError(raw);
    expect(response).toHaveBeenCalledOnce();
    expect(readMethod).toHaveBeenCalledOnce();
    expect(error.kind).toBe('http');
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(3000);
    expect(error.message).toBe('slow down');
    expect(error.data).toBe(data);
    expect(error.cause).toBe(raw);
    expect(normalizeRequestError(error)).toBe(error);
  });

  it('handles exceptions whose prototype and properties are no longer accessible', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const error = normalizeRequestError(proxy);
    expect(error).toBeInstanceOf(RequestError);
    expect(error.kind).toBe('request');
    expect(error.message).toBe('Request failed');
    expect(Object.is(error.cause, proxy)).toBe(true);
  });

  it('uses the client status code when the response and status getters fail', () => {
    const raw = {
      get response() {
        return unavailable();
      },
      get status() {
        return unavailable();
      },
      statusCode: 404,
      get data() {
        return unavailable();
      },
      get message() {
        return unavailable();
      },
    };
    const error = normalizeRequestError(raw);
    expect(isHttpError(error, 404)).toBe(true);
    expect(error.message).toBe('Request failed');
    expect(error.data).toBeUndefined();
    expect(error.cause).toBe(raw);
  });

  it('keeps the original cause when message conversion would throw', async () => {
    const raw = { message: Symbol('offline') };
    const request = createRequestFx<void, number>(() => {
      throw raw;
    });
    const result = await allSettled(request, { scope: fork() });
    if (result.status !== 'fail') throw new Error('expected failure');
    expect(result.value).toBeInstanceOf(RequestError);
    expect(result.value.kind).toBe('request');
    expect(result.value.message).toBe('Request failed');
    expect(result.value.cause).toBe(raw);
  });

  it('keeps a failed fetch classified as a network error when metadata is inaccessible', async () => {
    const raw = {
      get response() {
        return unavailable();
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(raw));
    const request = createJsonRequestFx({ url: '/test' });
    const result = await allSettled(request, { scope: fork() });
    if (result.status !== 'fail') throw new Error('expected failure');
    expect(result.value.kind).toBe('network');
    expect(result.value.cause).toBe(raw);
  });

  it.each([404, 503])('retains the retry policy for HTTP %i with an unreadable body', async (status) => {
    const raw = {
      response: {
        status,
        get data() {
          return unavailable();
        },
      },
    };
    const handler = vi.fn((): number => {
      throw raw;
    });
    const query = createQuery({ effect: createRequestFx(handler), retry: 1 });
    const scope = fork();
    await allSettled(query.start, { scope });
    expect(handler).toHaveBeenCalledTimes(status === 404 ? 1 : 2);
    const error = scope.getState(query.$error);
    expect(isHttpError(error, status)).toBe(true);
    expect(error?.cause).toBe(raw);
  });

  it('skips metadata access when normalization is disabled', async () => {
    const read = vi.fn(unavailable);
    const raw = {
      get response() {
        return read();
      },
    };
    const request = createRequestFx<void, number>(
      () => {
        throw raw;
      },
      { normalizeErrors: false },
    );
    expect((await allSettled(request, { scope: fork() })).value).toBe(raw);
    expect(read).not.toHaveBeenCalled();
  });
});
