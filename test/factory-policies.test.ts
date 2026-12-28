import { allSettled, createEvent, createStore, fork, scopeBind } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBarrier, createQueryFactory, type QueryFactoryDefaults } from '../src';
import { abortableDeferred } from './support/harness';

afterEach(() => vi.unstubAllGlobals());

describe('factory read and write policies', () => {
  it('supersedes searches and queues writes in one factory, with a scoped strategy override', async () => {
    const $strategy = createStore<'TAKE_FIRST' | 'QUEUE'>('TAKE_FIRST');
    const factory = createQueryFactory({
      concurrency: 'TAKE_EVERY',
      read: { concurrency: 'TAKE_LATEST' },
      write: { concurrency: $strategy },
    });
    const searches = abortableDeferred<number, string>();
    const writes = abortableDeferred<number, string>();
    const search = factory.createQuery({ effect: searches.fx });
    const save = factory.createMutation({ effect: writes.fx });
    const scope = fork({ values: [[$strategy, 'QUEUE']] });
    const other = fork();
    const run = scopeBind(search.start, { scope });
    const enqueue = scopeBind(save.mutateAsync, { scope });
    const firstOnly = scopeBind(save.mutate, { scope: other });
    run(1);
    run(2);
    const first = enqueue(1);
    const second = enqueue(2);
    firstOnly(3);
    firstOnly(4);
    expect(searches.signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(writes.started).toEqual([1, 3]);
    searches.resolveAll('result');
    writes.resolve(0, 'first');
    expect(await first).toBe('first');
    expect(writes.started).toEqual([1, 3, 2]);
    writes.resolve(1, 'other');
    writes.resolve(2, 'second');
    expect(await second).toBe('second');
    await Promise.all([allSettled(scope), allSettled(other)]);
    expect(scope.getState(save.$data)).toBe('second');
    expect(other.getState(save.$data)).toBe('other');
  });

  it('uses the matching barriers for JSON reads and writes and honors operation overrides', async () => {
    const fetch = vi.fn(async (_url: string) => Response.json(1));
    vi.stubGlobal('fetch', fetch);
    const read = createBarrier({ active: true });
    const write = createBarrier({ active: true });
    const factory = createQueryFactory({
      barrier: createBarrier({ active: true }),
      read: { barrier: read },
      write: { barrier: write },
    });
    const items = factory.createJsonQuery({ request: { url: '/items' } });
    const save = factory.createJsonMutation({ request: { url: '/save' } });
    const open = createBarrier();
    const status = factory.createJsonQuery({ request: { url: '/status' }, barrier: open });
    const log = factory.createJsonMutation({ request: { url: '/log' }, barrier: open });
    const scope = fork();
    for (const op of [items, save, status, log]) scopeBind(op.start, { scope })();
    const urls = () => fetch.mock.calls.map(([url]) => url);
    expect(urls()).toEqual(['/status', '/log']);
    scopeBind(read.unlock, { scope })();
    await vi.waitFor(() => expect(urls()).toEqual(['/status', '/log', '/items']));
    await allSettled(write.unlock, { scope });
    expect(urls()).toEqual(['/status', '/log', '/items', '/save']);
  });

  it('keeps the shared barrier when optional policy fields are undefined', async () => {
    const barrier = createBarrier({ active: true });
    const factory = createQueryFactory({
      barrier,
      read: { barrier: undefined, cache: false },
      write: { barrier: undefined, concurrency: 'QUEUE' },
    });
    const handler = vi.fn((id: number) => id);
    const read = factory.createQuery({ handler });
    const save = factory.createMutation({ handler });
    const scope = fork();
    scopeBind(read.start, { scope })(1);
    scopeBind(save.mutate, { scope })(2);
    expect(handler).not.toHaveBeenCalled();
    await allSettled(barrier.unlock, { scope });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('keeps all four operations behind their inherited barrier when a wrapper passes undefined', async () => {
    const barrier = createBarrier({ active: true });
    const factory = createQueryFactory({ read: { barrier }, write: { barrier } });
    const handler = vi.fn(() => 1);
    const fetch = vi.fn(async () => Response.json(1));
    vi.stubGlobal('fetch', fetch);
    const operations = [
      factory.createQuery({ handler, barrier: undefined }),
      factory.createMutation({ handler, barrier: undefined }),
      factory.createJsonQuery({ request: { url: '/read' }, barrier: undefined }),
      factory.createJsonMutation({ request: { url: '/write' }, barrier: undefined }),
    ];
    const a = fork();
    const b = fork();
    for (const scope of [a, b]) {
      for (const operation of operations) scopeBind(operation.start, { scope })();
    }
    expect(handler).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await allSettled(barrier.unlock, { scope: a });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const operation of operations) expect(b.getState(operation.$pending)).toBe(true);
    await allSettled(barrier.unlock, { scope: b });
    expect(handler).toHaveBeenCalledTimes(4);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('inherits optional retry and cache fields but respects explicit zero and false', async () => {
    const factory = createQueryFactory({ retry: 2, read: { retry: 1, cache: true } });
    const handler = vi.fn((id: number) => {
      if (!id) throw new Error('offline');
      return id;
    });
    const inherited = factory.createQuery({ handler, retry: undefined, cache: undefined });
    const disabled = factory.createQuery({ handler, retry: 0, cache: false });
    const scope = fork();
    for (const query of [inherited, disabled]) {
      handler.mockClear();
      for (const params of [0, 1, 1]) await allSettled(query.start, { scope, params });
      expect(handler.mock.calls.flat()).toEqual(query === inherited ? [0, 0, 1] : [0, 1, 1]);
    }
  });

  it('replaces flat read settings and accepts false and zero at either level', async () => {
    const logout = createEvent();
    const options = {
      cache: true,
      retry: 2,
      resetOn: logout,
      read: { cache: false, retry: 0 },
    };
    const factory = createQueryFactory(options);
    expect(factory.defaults).toBe(options);
    const handler = vi.fn((id: number) => {
      if (!id) throw new Error('offline');
      return id;
    });
    const read = factory.createQuery({ handler });
    const override = factory.createQuery({ handler, cache: true, retry: 1 });
    const scope = fork();
    for (const q of [read, override]) {
      handler.mockClear();
      await allSettled(q.start, { scope, params: 0 });
      expect(handler).toHaveBeenCalledTimes(q === read ? 1 : 2);
      handler.mockClear();
      await allSettled(q.start, { scope, params: 1 });
      await allSettled(q.start, { scope, params: 1 });
      expect(handler).toHaveBeenCalledTimes(q === read ? 2 : 1);
    }
    await allSettled(logout, { scope });
    expect(scope.getState(read.$data)).toBeNull();
    expect(await scopeBind(override.cache.read, { scope })(1)).toBeNull();
  });

  it('keeps read options out of both mutation constructors even for loose JavaScript input', async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const loose = { retry: 3, enabled: createStore(false), cache: true };
    const factory = createQueryFactory({
      read: { retry: 1 },
      write: loose,
    } as unknown as QueryFactoryDefaults);
    const fail = vi.fn((_: void): number => {
      throw new Error('offline');
    });
    const request = { url: '/items' };
    const read = factory.createJsonQuery({ request });
    const once = factory.createJsonQuery({ request, retry: 0 });
    const save = factory.createMutation({ handler: fail });
    const post = factory.createJsonMutation({ request });
    const optedIn = factory.createJsonMutation({ request, retry: 1 });
    const scope = fork();
    await allSettled(save.mutate, { scope });
    expect(fail).toHaveBeenCalledOnce();
    for (const [op, times] of [
      [read, 2],
      [once, 1],
      [post, 1],
      [optedIn, 2],
    ] as const) {
      fetch.mockClear();
      await allSettled(op.start, { scope });
      expect(fetch).toHaveBeenCalledTimes(times);
    }
  });
});
