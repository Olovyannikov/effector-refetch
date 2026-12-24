import { allSettled, createEvent, createStore, fork, scopeBind, serialize, type Scope } from 'effector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  $queryServer,
  $queryCache,
  createBarrier,
  createInfiniteQuery,
  createMutation,
  createQuery,
  dehydrate,
  hydrate,
  inMemoryCache,
  isHttpError,
  isTimeoutError,
  RequestError,
  ValidationError,
} from '../src';
import { deferredEffect } from './support/harness';

const wire = (scope: Scope) => JSON.parse(JSON.stringify(serialize(scope)));
const server = () => fork({ values: [[$queryServer, true]] });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('polling and server lifetime', () => {
  it('settles a server fork without suppressing polling in other forks or the hydrated client', async () => {
    const calls: string[] = [];
    const query = createQuery({
      name: 'poll',
      handler: (id: string) => {
        calls.push(id);
        return id;
      },
      refetchInterval: 100,
    });
    const a = server();
    const b = fork();
    const settled = vi.fn();
    void allSettled(query.start, { scope: a, params: 'server' }).then(settled);
    scopeBind(query.start, { scope: b })('browser');
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toHaveBeenCalledOnce();
    expect(calls).toEqual(['server', 'browser', 'browser']);
    const client = fork({ values: wire(a) });
    expect(client.getState($queryServer)).toBe(false);
    expect(client.getState(query.$data)).toBe('server');
    scopeBind(query.start, { scope: client })('hydrated');
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.filter((x) => x === 'hydrated')).toHaveLength(2);
    await allSettled(query.reset, { scope: b });
    await allSettled(query.reset, { scope: client });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replaces one scoped timer and releases it on disable, interval zero, cancel and reset', async () => {
    const enable = createEvent<boolean>();
    const interval = createEvent<number>();
    const query = createQuery({
      handler: () => 1,
      enabled: createStore(true).on(enable, (_, v) => v),
      refetchInterval: createStore(60_000).on(interval, (_, v) => v),
    });
    const scope = fork();
    const start = scopeBind(query.start, { scope });
    const toggle = scopeBind(enable, { scope });
    const change = scopeBind(interval, { scope });
    start(undefined);
    await vi.advanceTimersByTimeAsync(0);
    start(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    toggle(false);
    expect(vi.getTimerCount()).toBe(0);
    toggle(true);
    expect(vi.getTimerCount()).toBe(1);
    change(0);
    expect(vi.getTimerCount()).toBe(0);
    change(500);
    expect(vi.getTimerCount()).toBe(1);
    scopeBind(query.cancel, { scope })();
    expect(vi.getTimerCount()).toBe(0);
    start(undefined);
    await vi.advanceTimersByTimeAsync(0);
    scopeBind(query.reset, { scope })();
    expect(vi.getTimerCount()).toBe(0);
    await allSettled(scope);
  });

  it('releases the deadline on cancel and unlock without affecting another fork', async () => {
    const barrier = createBarrier({ active: true });
    const handler = vi.fn((id: number) => id);
    const q = createQuery({ handler, barrier, cache: true });
    const a = server();
    const b = server();
    const waiting = allSettled(q.start, { scope: a, params: 1 });
    const allowed = allSettled(q.start, { scope: b, params: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(2);
    await allSettled(q.cancel, { scope: a });
    expect(vi.getTimerCount()).toBe(1);
    await allSettled(barrier.unlock, { scope: b });
    await Promise.all([waiting, allowed]);
    expect(vi.getTimerCount()).toBe(0);
    expect(handler.mock.calls).toEqual([[2]]);
    expect(a.getState(q.$status)).toBe('initial');
  });

  it('also bounds a cache-only prefetch waiting on a server barrier', async () => {
    const handler = vi.fn(() => 42);
    const q = createQuery({ handler, barrier: createBarrier({ active: true }), cache: true });
    const scope = server();
    const warm = allSettled(q.prefetch, { scope, params: undefined });
    await vi.advanceTimersByTimeAsync(5000);
    await warm;
    expect(handler).not.toHaveBeenCalled();
    expect(scope.getState(q.$status)).toBe('initial');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds a blocked server mutation without releasing the barrier or dispatching a write', async () => {
    const barrier = createBarrier({ active: true });
    const handler = vi.fn(() => 1);
    const save = createMutation({ handler, barrier });
    const scope = fork({ values: [[$queryServer, { barrierTimeout: 30 }]] });
    const settled = vi.fn();
    void allSettled(save.mutateAsync, { scope, params: undefined }).then(settled);
    await vi.advanceTimersByTimeAsync(30);
    expect(settled).toHaveBeenCalledOnce();
    expect(scope.getState(save.$pending)).toBe(false);
    expect(isTimeoutError(scope.getState(save.$error))).toBe(true);
    expect(scope.getState(barrier.$locked)).toBe(true);
    await allSettled(barrier.unlock, { scope });
    expect(handler).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('stable JSON snapshots', () => {
  it('restores initial or settled state, never the active request or its params', async () => {
    const calls = deferredEffect<string, string>();
    const q = createQuery({ name: 'lookup', effect: calls.fx });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start('A');
    const first = fork({ values: wire(scope) });
    expect(first.getState(q.$state)).toMatchObject({ status: 'initial', pending: false, params: null });
    calls.resolve(0, 'result A');
    await allSettled(scope);
    start('private B');
    expect(scope.getState(q.$status)).toBe('pending');
    expect(scope.getState(q.$params)).toBe('private B');
    const values = wire(scope);
    expect(JSON.stringify(values)).not.toContain('private B');
    const client = fork({ values });
    expect(client.getState(q.$state)).toMatchObject({
      status: 'done',
      pending: false,
      data: 'result A',
      params: 'A',
      error: null,
    });
    calls.resolve(1, 'result B');
    await allSettled(scope);
  });

  it('restores a previous failure while retrying, excluding stack, body and arbitrary fields', async () => {
    const calls = deferredEffect<number, string>();
    const q = createQuery({ name: 'failed', effect: calls.fx });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start(1);
    const error = Object.assign(new Error('offline'), { data: 'secret', token: 'hidden' });
    calls.reject(0, error);
    await allSettled(scope);
    const failed = wire(scope);
    expect(failed['er/failed/$error']).toEqual({ name: 'Error', message: 'offline' });
    start(2);
    expect(scope.getState(q.$error)).toBeNull();
    const client = fork({ values: wire(scope) });
    expect(client.getState(q.$state)).toMatchObject({
      status: 'fail',
      params: 1,
      error: { message: 'offline' },
      pending: false,
    });
    expect(client.getState(q.$error)).toBeInstanceOf(Error);
    calls.resolve(1, 'ok');
    await allSettled(scope);
    expect(fork({ values: wire(scope) }).getState(q.$error)).toBeNull();
  });

  it('does not serialize a transient retry error', async () => {
    const q = createQuery({
      name: 'retry',
      handler: () => {
        throw new Error('in progress');
      },
      retry: { times: 1, delay: 100, suppressIntermediateErrors: false },
    });
    const scope = fork();
    const task = allSettled(q.start, { scope, params: undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(scope.getState(q.$error)).toBeInstanceOf(Error);
    expect(fork({ values: wire(scope) }).getState(q.$state)).toMatchObject({
      status: 'initial',
      error: null,
      pending: false,
    });
    scopeBind(q.reset, { scope })();
    await task;
  });

  it('keeps the settled page window while appending and discards it on a new selection', async () => {
    const calls = deferredEffect<{ params: string; pageParam: number }, string>();
    const feed = createInfiniteQuery({
      name: 'pages',
      effect: calls.fx,
      initialPageParam: 0,
      getNextPageParam: () => 1,
    });
    const scope = fork();
    const start = scopeBind(feed.start, { scope });
    start('A');
    calls.resolve(0, 'A0');
    await allSettled(scope);
    scopeBind(feed.fetchNext, { scope })();
    const client = fork({ values: wire(scope) });
    expect(client.getState(feed.$status)).toBe('done');
    expect(client.getState(feed.$pending)).toBe(false);
    expect(client.getState(feed.$pages)).toEqual(['A0']);
    start('B');
    const fresh = fork({ values: wire(scope) });
    expect(fresh.getState(feed.$pages)).toEqual([]);
    expect(fresh.getState(feed.$status)).toBe('initial');
    calls.resolveAll('ok');
    await allSettled(scope);
  });

  it('restores library error guards without shipping exception internals or invalid responses', async () => {
    const secret: { token: string; self?: unknown } = { token: 'secret' };
    secret.self = secret;
    const q = createQuery({
      name: 'http',
      handler: () => {
        throw new RequestError('missing', { status: 404, data: secret, reason: secret, retryAfterMs: 2000 });
      },
    });
    const m = createMutation({
      name: 'validate',
      handler: () => {
        throw new ValidationError(['invalid'], secret);
      },
    });
    const scope = fork();
    await allSettled(q.start, { scope, params: undefined });
    await allSettled(m.start, { scope, params: undefined });
    const values = wire(scope);
    expect(values['er/http/$error']).toEqual({ name: 'RequestError', message: 'missing', status: 404 });
    expect(JSON.stringify(values)).not.toContain('secret');
    const client = fork({ values });
    expect(isHttpError(client.getState(q.$error), 404)).toBe(true);
    expect(client.getState(m.$error)).toBeInstanceOf(ValidationError);
  });

  it('keeps silent SWR retries out of both the live status and the snapshot', async () => {
    let calls = 0;
    const q = createQuery({
      name: 'background',
      cache: { staleAfter: 0, swr: { silent: true } },
      retry: { times: 1, delay: 5, suppressIntermediateErrors: false },
      handler: (id: number) => {
        if (calls++) throw new Error('offline');
        return id;
      },
    });
    const scope = server();
    await allSettled(q.start, { scope, params: 1 });
    const task = allSettled(q.start, { scope, params: 1 });
    await vi.advanceTimersByTimeAsync(6);
    await task;
    expect(calls).toBe(3);
    const settled = { data: 1, status: 'done', error: null, pending: false, stale: true };
    expect(scope.getState(q.$state)).toMatchObject(settled);
    expect(fork({ values: wire(scope) }).getState(q.$state)).toMatchObject(settled);
  });

  it('ages a cache hit from its original timestamp and only fetches again once stale', async () => {
    const load = vi.fn((id: number) => id);
    const query = createQuery({ name: 'age', handler: load, cache: { staleAfter: 1000 } });
    const cache = inMemoryCache();
    const scope = fork({
      values: [
        [$queryServer, true],
        [$queryCache, cache],
      ],
    });
    await allSettled(query.start, { scope, params: 1 });
    await vi.advanceTimersByTimeAsync(800);
    await allSettled(query.start, { scope, params: 1 });
    const values = wire(scope);
    const adapter = inMemoryCache();
    hydrate(adapter, JSON.parse(JSON.stringify(dehydrate(cache))));
    const client = fork({ values });
    await allSettled($queryCache, { scope: client, params: adapter });
    expect(client.getState(query.$stale)).toBe(false);
    await allSettled(query.start, { scope: client, params: 1 });
    expect(load).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(201);
    const late = fork({ values });
    expect(late.getState(query.$stale)).toBe(true);
    await allSettled($queryCache, { scope: late, params: adapter });
    await allSettled(query.start, { scope: late, params: 1 });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
