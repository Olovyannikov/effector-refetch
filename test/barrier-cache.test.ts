import { allSettled, createEffect, createEvent, createStore, createWatch, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { applyBarrier, createBarrier, createQuery, inMemoryCache } from '../src';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const hit = (value: string) => ({ value, storedAt: Date.now() });

describe('barrier before cache and mapping', () => {
  it('holds a warm hit until login in the calling fork', async () => {
    const login = createEvent();
    const barrier = createBarrier({ active: createStore(true).on(login, () => false) });
    const get = vi.fn(() => hit('cached'));
    const handler = vi.fn((id: number) => String(id));
    const q = createQuery({ handler, cache: { adapter: { ...inMemoryCache(), get } } });
    applyBarrier(q, barrier);
    const guest = fork();
    const member = fork();
    const waiting = allSettled(q.startAsync, { scope: guest, params: 1 });
    await allSettled(login, { scope: member });
    await allSettled(q.start, { scope: member, params: 2 });
    expect(member.getState(q.$data)).toBe('cached');
    expect(get).toHaveBeenCalledTimes(1);
    expect(guest.getState(q.$data)).toBeNull();
    expect(guest.getState(q.$state)).toMatchObject({ status: 'pending', inFlight: 1, fetching: false });
    await allSettled(login, { scope: guest });
    expect(await waiting).toEqual({ status: 'done', value: 'cached' });
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['start', 'refresh', 'prefetch'] as const)(
    'maps %s with the post-login identity',
    async (action) => {
      const login = createEvent<string>();
      const $user = createStore('guest').on(login, (_, user) => user);
      const barrier = createBarrier({ active: $user.map((user) => user === 'guest') });
      const mapParams = vi.fn((id: number, user: string) => user + '/' + id);
      const get = vi.fn((_key: string) => null);
      const handler = vi.fn((key: string) => key);
      const q = createQuery({
        effect: createEffect(handler),
        barrier,
        source: $user,
        mapParams,
        cache: { adapter: { ...inMemoryCache(), get }, key: (key) => key },
      });
      const scope = fork();
      const pending = allSettled(q[action], { scope, params: 7 });
      await tick();
      expect(mapParams).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
      await allSettled(login, { scope, params: 'Ada' });
      await pending;
      expect(mapParams.mock.calls).toEqual([[7, 'Ada']]);
      expect(handler.mock.calls).toEqual([['Ada/7']]);
      expect(get.mock.calls.map(([key]) => key.endsWith('Ada/7'))).toEqual(
        action === 'refresh' ? [] : [true],
      );
      expect(scope.getState(q.$params)).toBe(action === 'prefetch' ? null : 7);
      expect(scope.getState(q.$status)).toBe(action === 'prefetch' ? 'initial' : 'done');
    },
  );

  it.each(['cancel', 'reset'] as const)('never reads or maps after %s while locked', async (action) => {
    const barrier = createBarrier({ active: true });
    const mapParams = vi.fn((id: number) => id);
    const get = vi.fn(() => null);
    const q = createQuery({
      effect: createEffect((id: number) => id),
      barrier,
      mapParams,
      cache: { adapter: { ...inMemoryCache(), get } },
    });
    const scope = fork();
    const pending = allSettled(q.startAsync, { scope, params: 7 });
    await allSettled(q[action], { scope });
    expect(await pending).toMatchObject({ status: 'fail' });
    await allSettled(barrier.unlock, { scope });
    expect(mapParams).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(scope.getState(q.$inFlight)).toBe(0);
  });

  it('restarts an interrupted cache read after logout without serving the old user', async () => {
    const change = createEvent<string>();
    const $user = createStore('A').on(change, (_, next) => next);
    const barrier = createBarrier({ active: $user.map((user) => !user) });
    let resolve!: (value: ReturnType<typeof hit>) => void;
    const get = vi.fn((key: string) =>
      key.endsWith('A')
        ? new Promise<ReturnType<typeof hit>>((r) => {
            resolve = r;
          })
        : hit('new'),
    );
    const q = createQuery({
      effect: createEffect((key: string) => key),
      source: $user,
      mapParams: (_: void, user) => user,
      barrier,
      cache: { swr: true, adapter: { ...inMemoryCache(), get }, key: (key) => key },
    });
    const scope = fork();
    const settled = vi.fn();
    createWatch({ unit: q.settled, scope, fn: settled });
    const pending = scopeBind(q.startAsync, { scope })();
    await tick();
    scopeBind(change, { scope })('');
    resolve(hit('old'));
    await tick();
    expect(scope.getState(q.$data)).toBeNull();
    expect(settled).not.toHaveBeenCalled();
    await allSettled(change, { scope, params: 'B' });
    expect(await pending).toBe('new');
    expect(settled).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('joins equivalent mapped keys once and freezes them through retry', async () => {
    const barrier = createBarrier({ active: true });
    const change = createEvent<string>();
    const $user = createStore('guest').on(change, (_, next) => next);
    const mapParams = vi.fn((id: string, user: string) => user + Number(id));
    const handler = vi
      .fn((key: string) => key)
      .mockImplementationOnce(() => {
        throw Error('retry');
      });
    const q = createQuery({
      effect: createEffect(handler),
      barrier,
      source: $user,
      mapParams,
      cache: { dedupe: true },
      retry: 1,
    });
    const scope = fork();
    const start = scopeBind(q.startAsync, { scope });
    const pending = Promise.all([start('01'), start('1')]);
    createWatch({ unit: q.inspect.retry, scope, fn: () => scopeBind(change, { scope })('later') });
    expect(scope.getState(q.$inFlight)).toBe(2);
    scopeBind(change, { scope })('member');
    await allSettled(barrier.unlock, { scope });
    expect(await pending).toEqual(['member1', 'member1']);
    expect(handler.mock.calls).toEqual([['member1'], ['member1']]);
    expect(mapParams.mock.calls).toEqual([
      ['01', 'member'],
      ['1', 'member'],
    ]);
    expect(scope.getState(q.$inFlight)).toBe(0);
  });
});

describe('resuming a reserved lane', () => {
  it.each(['TAKE_LATEST', 'TAKE_FIRST', 'QUEUE', 'TAKE_EVERY'] as const)(
    'respects %s for distinct delayed keys',
    async (concurrency) => {
      const barrier = createBarrier({ active: true });
      const handler = vi.fn((id: number) => id);
      const q = createQuery({
        effect: createEffect(handler),
        barrier,
        mapParams: (key: string) => Number(key),
        cache: { dedupe: true },
        concurrency,
      });
      const scope = fork();
      const start = scopeBind(q.startAsync, { scope });
      const settled = vi.fn();
      createWatch({ unit: q.settled, scope, fn: settled });
      const calls = Promise.allSettled([start('1'), start('2')]);
      await allSettled(barrier.unlock, { scope });
      const expected = concurrency === 'TAKE_FIRST' ? [1] : concurrency === 'TAKE_LATEST' ? [2] : [1, 2];
      expect(handler.mock.calls.flat()).toEqual(expected);
      expect((await calls).filter((call) => call.status === 'fulfilled').map((call) => call.value)).toEqual(
        expected,
      );
      expect(settled).toHaveBeenCalledTimes(2);
      expect(scope.getState(q.$inFlight)).toBe(0);
    },
  );

  it('settles mapping failures after unlock, then releases the next queued input', async () => {
    const barrier = createBarrier({ active: true });
    const q = createQuery({
      effect: createEffect((id: number) => id),
      barrier,
      concurrency: 'QUEUE',
      mapParams: (key: string) => {
        if (!key) throw Error('missing');
        return +key;
      },
    });
    const scope = fork();
    const start = scopeBind(q.startAsync, { scope });
    const first = start('').catch((e: Error) => e.message);
    const second = start('2');
    expect(scope.getState(q.$error)).toBeNull();
    await allSettled(barrier.unlock, { scope });
    expect(await first).toBe('missing');
    expect(await second).toBe(2);
    expect(scope.getState(q.$inFlight)).toBe(0);
  });

  it('ignores a cache hit that spans a complete lock cycle and preserves every joined outcome', async () => {
    const barrier = createBarrier();
    let resolve!: (value: ReturnType<typeof hit>) => void;
    const get = vi
      .fn((): Promise<ReturnType<typeof hit>> | ReturnType<typeof hit> => hit('new'))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const q = createQuery({
      handler: (id: number) => String(id),
      barrier,
      cache: { adapter: { ...inMemoryCache(), get }, dedupe: true },
    });
    const scope = fork();
    const start = scopeBind(q.startAsync, { scope });
    const settled = vi.fn();
    createWatch({ unit: q.settled, scope, fn: settled });
    const calls = Promise.all([start(1), start(1)]);
    scopeBind(barrier.lock, { scope })();
    scopeBind(barrier.unlock, { scope })();
    resolve(hit('old'));
    expect(await calls).toEqual(['new', 'new']);
    expect(settled).toHaveBeenCalledTimes(2);
    expect(scope.getState(q.$inFlight)).toBe(0);
  });
});

it('resolves deferred dedupe keys before dispatching a superseded refresh', async () => {
  const barrier = createBarrier({ active: true });
  const handler = vi.fn((id: number) => id);
  const q = createQuery({
    effect: createEffect(handler),
    barrier,
    mapParams: (key: string) => Number(key),
    cache: { dedupe: true },
  });
  const scope = fork();
  const refresh = scopeBind(q.refresh, { scope });
  refresh('1');
  refresh('2');
  await allSettled(barrier.unlock, { scope });
  expect(handler.mock.calls).toEqual([[2]]);
});
