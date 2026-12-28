import { allSettled, fork, scopeBind, serialize } from 'effector';
import { afterEach, expect, it, vi } from 'vitest';
import { getProductsQuery, likeProductMutation, setApiKey, setAuthToken } from '../examples/shared-factory';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps headers, cached reads and mutation invalidation in the originating fork', async () => {
  const calls: { method?: string; path: string; key: string | null; auth: string | null }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const auth = headers.get('authorization');
    const key = headers.get('x-api-key');
    calls.push({ method: init.method, path: new URL(url).pathname, key, auth });
    return Response.json(auth ? { id: 1 } : [{ id: 1 }]);
  });
  const a = fork();
  const b = fork();
  scopeBind(setApiKey, { scope: a })('key-a');
  scopeBind(setAuthToken, { scope: a })('token-a');
  scopeBind(setApiKey, { scope: b })('key-b');
  scopeBind(setAuthToken, { scope: b })('token-b');
  const read = (scope: typeof a) =>
    allSettled(getProductsQuery.start, { scope, params: { search: 'phone' } });
  await Promise.all([read(a), read(b)]);
  await allSettled(likeProductMutation.mutate, { scope: a, params: 1 });
  await read(b);
  const list = (key: string) => ({ method: 'GET', path: '/api/products', key, auth: null });
  expect(calls).toEqual([
    list('key-a'),
    list('key-b'),
    { method: 'PUT', path: '/api/products/1/likes', key: null, auth: 'Bearer token-a' },
    list('key-a'),
  ]);
  for (const scope of [a, b]) {
    expect(JSON.stringify(serialize(scope))).not.toMatch(/key-[ab]|token-[ab]/);
  }
  await allSettled(setApiKey, { scope: a, params: 'replacement' });
  await Promise.all([read(a), read(b)]);
  expect(calls.slice(4)).toEqual([list('replacement')]);
});

it('sends one HTTP request when query retries are disabled', async () => {
  const fetch = vi.fn(async () => Response.json({}, { status: 503 }));
  vi.stubGlobal('fetch', fetch);
  const scope = fork();
  await allSettled(getProductsQuery.start, { scope, params: {} });
  expect(scope.getState(getProductsQuery.$error)?.status).toBe(503);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('passes the query cancellation signal to ofetch', async () => {
  const fetch = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const scope = fork();
  const pending = allSettled(getProductsQuery.start, { scope, params: {} });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  await allSettled(getProductsQuery.cancel, { scope });
  await pending;
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(scope.getState(getProductsQuery.$data)).toBeNull();
});
