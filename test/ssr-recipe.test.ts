// @vitest-environment happy-dom
import { allSettled, fork } from 'effector';
import { afterEach, expect, it, vi } from 'vitest';
import { $queryCache, $queryServer } from '../src';
import { bootstrapOnClient, renderOnServer, todosQuery } from '../examples/ssr';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it('isolates two SSR requests and their client caches even for the same key', async () => {
  const listA = [{ id: 1, title: 'first session' }];
  const listB = [{ id: 1, title: 'second session' }];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(listA))
    .mockResolvedValueOnce(Response.json(listB));
  vi.stubGlobal('fetch', fetch);
  const responses = await Promise.all([renderOnServer(7), renderOnServer(7)]);
  const [a, b] = await Promise.all(
    responses.map((payload) => bootstrapOnClient(JSON.parse(JSON.stringify(payload)))),
  );
  expect(a.scope.getState(todosQuery.$data)).toEqual(listA);
  expect(b.scope.getState(todosQuery.$data)).toEqual(listB);
  expect(a.scope.getState($queryServer)).toBe(false);
  expect(a.scope.getState($queryCache)).not.toBe(b.scope.getState($queryCache));
  for (const { scope } of [a, b]) await allSettled(todosQuery.start, { scope, params: 7 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(a.scope.getState(todosQuery.$data)).toEqual(listA);
  expect(b.scope.getState(todosQuery.$data)).toEqual(listB);
  expect(localStorage.length).toBe(0);
});

it('preserves the original expiry when hydrating the adapter', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1000);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([{ id: 1, title: 'fresh' }]));
  vi.stubGlobal('fetch', fetch);
  const snapshot = await renderOnServer(5);
  vi.setSystemTime(60_000);
  const { scope } = await bootstrapOnClient(JSON.parse(JSON.stringify(snapshot)));
  await allSettled(todosQuery.start, { scope, params: 5 });
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.setSystemTime(62_000);
  await allSettled(todosQuery.start, { scope, params: 5 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(scope.getState(todosQuery.$data)).toEqual([{ id: 1, title: 'fresh' }]);
});

it('can override the public effect in a test fork without a network request', async () => {
  const todos = [{ id: 1, title: 'Review' }];
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const scope = fork({ handlers: [[todosQuery.effect, () => todos]] });
  await allSettled(todosQuery.start, { scope, params: 7 });
  expect(scope.getState(todosQuery.$data)).toEqual(todos);
  expect(fetch).not.toHaveBeenCalled();
});
