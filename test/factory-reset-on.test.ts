import { allSettled, createEffect, createEvent, createStore, createWatch, fork, scopeBind } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createBarrier, createQueryFactory } from '../src';

describe('factory resetOn', () => {
  it('discards the event payload and resets all reads once in the calling fork', async () => {
    const switched = createEvent<{ user: number }>();
    const session = createQueryFactory({ resetOn: switched, cache: true });
    const outside = createQueryFactory();
    const handler = vi.fn((id: number) => id);
    const profile = session.createQuery({ handler, initialData: 0 });
    const orders = session.createJsonQuery<number, number[]>({ request: { url: '/orders' } });
    const save = session.createMutation({ handler });
    const publicData = outside.createQuery({ handler });
    const scope = fork();
    const other = fork();
    const reset = vi.fn();
    createWatch({ unit: session.reset, scope, fn: reset });
    for (const current of [scope, other]) {
      await allSettled(profile.start, { scope: current, params: 1 });
      await scopeBind(orders.cache.write, { scope: current })({ params: 1, value: [10] });
    }
    await allSettled(save.mutate, { scope, params: 2 });
    await allSettled(publicData.start, { scope, params: 3 });

    await allSettled(switched, { scope, params: { user: 2 } });
    expect(reset.mock.calls).toEqual([[undefined]]);
    expect(scope.getState(profile.$data)).toBe(0);
    expect(await scopeBind(profile.cache.read, { scope })(1)).toBeNull();
    expect(await scopeBind(orders.cache.read, { scope })(1)).toBeNull();
    expect(scope.getState(save.$data)).toBe(2);
    expect(scope.getState(publicData.$data)).toBe(3);
    expect(other.getState(profile.$data)).toBe(1);
    expect(await scopeBind(orders.cache.read, { scope: other })(1)).toMatchObject({ value: [10] });
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it('uses store changes and events, ignores duplicate clocks and keeps manual reset available', async () => {
    const logout = createEvent();
    const switchTeam = createEvent<string>();
    const $team = createStore('A')
      .on(switchTeam, (_, team) => team)
      .reset(logout);
    const session = createQueryFactory({ resetOn: [logout, $team, logout] as const });
    const q = session.createQuery({ handler: (id: number) => id });
    const scope = fork({ values: [[$team, 'B']] });
    const reset = vi.fn();
    createWatch({ unit: session.reset, scope, fn: reset });
    await allSettled(q.start, { scope, params: 1 });
    await allSettled(switchTeam, { scope, params: 'B' });
    expect(scope.getState(q.$data)).toBe(1);
    await allSettled(switchTeam, { scope, params: 'C' });
    expect(scope.getState(q.$data)).toBeNull();
    await allSettled(q.start, { scope, params: 2 });
    await allSettled(logout, { scope });
    expect(scope.getState(q.$data)).toBeNull();
    await allSettled(session.reset, { scope });
    expect(reset.mock.calls).toEqual([[undefined], [undefined], [undefined]]);
  });

  it('distinguishes effect invocation from successful completion', async () => {
    const switchFx = createEffect((ok: boolean) => {
      if (!ok) throw new Error('denied');
      return 2;
    });
    const invoked = createQueryFactory({ resetOn: switchFx });
    const succeeded = createQueryFactory({ resetOn: switchFx.done });
    const scope = fork();
    const first = vi.fn();
    const second = vi.fn();
    createWatch({ unit: invoked.reset, scope, fn: first });
    createWatch({ unit: succeeded.reset, scope, fn: second });
    await allSettled(switchFx, { scope, params: false });
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    await allSettled(switchFx, { scope, params: true });
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledOnce();
  });

  it('discards a waiting read before the next login', async () => {
    const logout = createEvent();
    const barrier = createBarrier({ active: true });
    const session = createQueryFactory({ resetOn: logout, barrier });
    const handler = vi.fn((id: number) => id);
    const q = session.createQuery({ handler });
    const scope = fork();
    const pending = allSettled(q.startAsync, { scope, params: 1 });
    scopeBind(logout, { scope })();
    await allSettled(barrier.unlock, { scope });
    expect(await pending).toMatchObject({ status: 'fail', value: { reason: 'cancelled' } });
    expect(handler).not.toHaveBeenCalled();
    await allSettled(q.start, { scope, params: 2 });
    expect(scope.getState(q.$data)).toBe(2);
  });

  it('accepts an empty list without disabling manual reset', async () => {
    const session = createQueryFactory({ resetOn: [] });
    const q = session.createQuery({ handler: (id: number) => id });
    const scope = fork();
    await allSettled(q.start, { scope, params: 1 });
    expect(scope.getState(q.$data)).toBe(1);
    await allSettled(session.reset, { scope });
    expect(scope.getState(q.$data)).toBeNull();
  });
});
