import { allSettled, createEvent, fork, sample, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { $queryCache, createBarrier, createQueryFactory, inMemoryCache, type CacheAdapter } from '../src';
import { abortableDeferred, deferredEffect } from './support/harness';

describe('factory.reset', () => {
  it('restores initial query state on logout without refetching or resetting mutations', async () => {
    const session = createQueryFactory();
    const logout = createEvent();
    const handler = vi.fn((id: number) => {
      if (id === 2) throw new Error('missing');
      return 'user-' + id;
    });
    const profile = session.createQuery({ handler, initialData: 'guest' });
    const preferences = session.createQuery({ handler });
    const save = session.createMutation({ handler });
    const scope = fork();
    const initial = scope.getState(profile.$state);
    await allSettled(profile.start, { scope, params: 1 });
    await allSettled(profile.start, { scope, params: 2 });
    await allSettled(preferences.start, { scope, params: 3 });
    await allSettled(save.start, { scope, params: 4 });
    expect(scope.getState(profile.$state)).toMatchObject({ status: 'fail', data: 'user-1', errorParams: 2 });
    sample({ clock: logout, target: session.reset });
    await allSettled(logout, { scope });
    expect(scope.getState(profile.$state)).toEqual(initial);
    expect(scope.getState(preferences.$state)).toMatchObject({ status: 'initial', data: null, params: null });
    expect(scope.getState(save.$data)).toBe('user-4');
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it('purges visible, prefetched and seeded entries only for the selected factory and fork', async () => {
    const session = createQueryFactory({ cache: true });
    const other = createQueryFactory({ cache: true });
    const profile = session.createQuery({ handler: (id: number) => id });
    const idle = session.createQuery({ handler: (id: number) => id });
    const publicQuery = other.createQuery({ handler: (id: number) => id });
    const alice = fork();
    const bob = fork();
    for (const scope of [alice, bob]) {
      await allSettled(profile.start, { scope, params: 1 });
      await allSettled(idle.prefetch, { scope, params: 2 });
      await scopeBind(idle.cache.write, { scope })({ params: 3, value: 30 });
      await allSettled(publicQuery.start, { scope, params: 4 });
    }
    await allSettled(session.reset, { scope: alice });
    expect(await scopeBind(profile.cache.read, { scope: alice })(1)).toBeNull();
    expect(await scopeBind(idle.cache.read, { scope: alice })(2)).toBeNull();
    expect(await scopeBind(idle.cache.read, { scope: alice })(3)).toBeNull();
    expect(alice.getState(publicQuery.$data)).toBe(4);
    expect((await scopeBind(publicQuery.cache.read, { scope: alice })(4))?.value).toBe(4);
    expect(bob.getState(profile.$data)).toBe(1);
    expect((await scopeBind(profile.cache.read, { scope: bob })(1))?.value).toBe(1);
    expect((await scopeBind(idle.cache.read, { scope: bob })(2))?.value).toBe(2);
    expect((await scopeBind(idle.cache.read, { scope: bob })(3))?.value).toBe(30);
  });

  it('cancels active, queued and barrier-blocked calls without touching another fork', async () => {
    const factory = createQueryFactory();
    const requests = abortableDeferred<number, string>();
    const q = factory.createQuery({ effect: requests.fx, concurrency: 'QUEUE' });
    const barrier = createBarrier({ active: true });
    const handler = vi.fn((id: number) => id);
    const waiting = factory.createQuery({ handler, barrier });
    const scope = fork();
    const other = fork();
    const active = allSettled(q.startAsync, { scope, params: 1 });
    const queued = allSettled(q.startAsync, { scope, params: 2 });
    const blocked = allSettled(waiting.startAsync, { scope, params: 3 });
    const independent = allSettled(q.startAsync, { scope: other, params: 4 });
    expect(requests.started).toEqual([1, 4]);
    await allSettled(factory.reset, { scope });
    for (const result of await Promise.all([active, queued, blocked])) {
      expect(result).toMatchObject({ status: 'fail', value: { reason: 'cancelled' } });
    }
    expect(requests.signals.map((s) => s.aborted)).toEqual([true, false]);
    await allSettled(barrier.unlock, { scope });
    expect(handler).not.toHaveBeenCalled();
    expect(requests.started).toEqual([1, 4]);
    expect(scope.getState(q.$state)).toMatchObject({ inFlight: 0, status: 'initial', params: null });
    requests.resolve(1, 'Bob');
    expect(await independent).toEqual({ status: 'done', value: 'Bob' });
  });

  it('finishes reset while a prefetch is waiting for login, leaving the barrier locked', async () => {
    const barrier = createBarrier({ active: true });
    const session = createQueryFactory({ cache: true, barrier });
    const handler = vi.fn((id: number) => id);
    const profile = session.createQuery({ handler });
    const scope = fork();
    const other = fork();
    const waiting = [1, 2].map((params) => allSettled(profile.prefetch, { scope, params }));
    const independent = allSettled(profile.prefetch, { scope: other, params: 3 });

    // The entire scope must settle before login, even with multiple waiters.
    await allSettled(session.reset, { scope });
    await Promise.all(waiting);
    expect(scope.getState(barrier.$locked)).toBe(true);
    expect(handler).not.toHaveBeenCalled();

    scopeBind(profile.prefetch, { scope })(4);
    await allSettled(barrier.unlock, { scope });
    expect(handler.mock.calls).toEqual([[4]]);
    await allSettled(barrier.unlock, { scope: other });
    await independent;
    expect(handler.mock.calls).toEqual([[4], [3]]);
  });

  it.each(['store', 'adapter'])(
    'ignores late responses and prefetches after a session change with %s storage',
    async (kind) => {
      const factory = createQueryFactory({
        cache: kind === 'store' ? true : { adapter: inMemoryCache(), fillOnAbort: true },
      });
      const old = deferredEffect<number, string>();
      const profile = factory.createQuery({ effect: old.fx });
      const scope = fork();
      scopeBind(profile.start, { scope })(1);
      scopeBind(profile.prefetch, { scope })(2);
      await vi.waitFor(() => expect(old.started).toHaveLength(2));
      scopeBind(factory.reset, { scope })();
      await scopeBind(profile.cache.write, { scope })({ params: 1, value: 'Bob' });
      old.resolveAll('Alice');
      await allSettled(scope);
      const read = scopeBind(profile.cache.read, { scope });
      expect((await read(1))?.value).toBe('Bob');
      expect(await read(2)).toBeNull();
      expect(scope.getState(profile.$state)).toMatchObject({ status: 'initial', data: null, params: null });
    },
  );

  it('awaits scoped adapter cleanup, respecting shared and unrelated namespaces', async () => {
    const storage = inMemoryCache();
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const remove = vi.fn(async (key: string) => {
      await wait;
      await storage.remove(key);
    });
    const adapter: CacheAdapter = { get: storage.get, set: storage.set, remove, purge: storage.purge };
    const scope = fork({ values: [[$queryCache, adapter]] });
    const session = createQueryFactory();
    const other = createQueryFactory();
    const config = { handler: (id: number) => id, cache: { adapter: inMemoryCache(), namespace: 'account' } };
    const profile = session.createQuery(config);
    const mirror = other.createQuery(config);
    const publicQuery = other.createQuery({ handler: (id: number) => id, cache: true });
    const otherScope = fork();
    await allSettled(profile.start, { scope: otherScope, params: 1 });
    await allSettled(profile.start, { scope, params: 1 });
    await allSettled(publicQuery.start, { scope, params: 1 });
    expect((await scopeBind(mirror.cache.read, { scope })(1))?.value).toBe(1);
    const done = vi.fn();
    const resetting = allSettled(session.reset, { scope }).then(done);
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
    expect(scope.getState(profile.$data)).toBeNull();
    expect(done).not.toHaveBeenCalled();
    expect((await scopeBind(publicQuery.cache.read, { scope })(1))?.value).toBe(1);
    finish();
    await resetting;
    expect(await scopeBind(mirror.cache.read, { scope })(1)).toBeNull();
    expect((await scopeBind(profile.cache.read, { scope: otherScope })(1))?.value).toBe(1);
  });

  it('keeps individual reset and factory cancellation independent of cache purges', async () => {
    const session = createQueryFactory({ cache: true });
    const handler = vi.fn((id: number) => id);
    const q = session.createQuery({ handler });
    const scope = fork();
    const load = scopeBind(q.startAsync, { scope });
    await load(1);
    await allSettled(session.cancel, { scope });
    expect(scope.getState(q.$data)).toBe(1);
    await allSettled(q.reset, { scope });
    await load(1);
    expect(handler).toHaveBeenCalledOnce();
    await allSettled(session.reset, { scope });
    await allSettled(session.invalidate, { scope, params: undefined });
    expect(handler).toHaveBeenCalledOnce();
    await load(1);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
