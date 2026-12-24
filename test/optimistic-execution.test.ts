import { createEffect, fork, scopeBind, serialize } from 'effector';
import { describe, expect, it, vi } from 'vitest';
import { createBarrier, createMutation, createQuery, optimisticUpdate } from '../src';
import { deferredEffect } from './support/harness';

function setup(rollbackOnFailure = true) {
  const barrier = createBarrier({ active: true });
  const calls = deferredEffect<string, string>();
  const mutation = createMutation({ effect: calls.fx, barrier });
  const query = createQuery({ name: 'items', effect: createEffect((key: string) => [key]), cache: true });
  const update = vi.fn(({ data, params }: { data: string[] | null; params: string }) => [
    ...(data ?? []),
    params,
  ]);
  optimisticUpdate({
    query,
    on: mutation,
    applyOn: 'execute',
    rollbackOnFailure,
    update,
    commit: ({ data, result }) => [...data!.slice(0, -1), result],
  });
  const scope = fork();
  return {
    calls,
    mutation,
    query,
    update,
    scope,
    unlock: scopeBind(barrier.unlock, { scope }),
    read: scopeBind(query.startAsync, { scope }),
    write: scopeBind(mutation.mutateAsync, { scope }),
    view: () => scope.getState(query.$data),
  };
}

describe('optimisticUpdate execution timing', () => {
  it('reserves the original key behind a barrier and evicts it on off-screen success', async () => {
    const { calls, query, scope, unlock, read, write, view, update } = setup();
    await read('A');
    const pending = write('draft');
    expect(view()).toEqual(['A']);
    expect(update).not.toHaveBeenCalled();
    await read('B');
    unlock();
    await vi.waitFor(() => expect(calls.started).toEqual(['draft']));
    expect(view()).toEqual(['B']);
    expect(update).not.toHaveBeenCalled();
    await read('A');
    expect(view()).toEqual(['A', 'draft']);
    expect(fork({ values: serialize(scope) }).getState(query.$data)).toEqual(['A']);
    await read('B');
    calls.resolve(0, 'saved');
    await pending;
    expect(view()).toEqual(['B']);
    const cache = scopeBind(query.cache.read, { scope });
    expect(await cache('A')).toBeNull();
    expect((await cache('B'))?.value).toEqual(['B']);
  });

  it('preserves acceptance order when a later edit executes and commits first', async () => {
    const { calls, query, scope, unlock, read, write, view } = setup();
    const other = createMutation({ effect: createEffect((value: string) => value) });
    optimisticUpdate({
      query,
      on: other,
      applyOn: 'accept',
      update: ({ data, params }) => [...(data ?? []), params],
    });
    await read('list');
    const first = write('first');
    await scopeBind(other.startAsync, { scope })('second');
    expect(view()).toEqual(['list', 'second']);
    unlock();
    await vi.waitFor(() => expect(calls.started).toHaveLength(1));
    expect(view()).toEqual(['list', 'first', 'second']);
    calls.resolve(0, 'saved');
    await first;
    expect(view()).toEqual(['list', 'saved', 'second']);
  });

  it('drops cancelled reservations even if rollback is disabled', async () => {
    const { calls, mutation, scope, read, write, view, update, unlock } = setup(false);
    await read('list');
    const first = write('never').catch((error) => error);
    scopeBind(mutation.cancel, { scope })();
    expect(await first).toMatchObject({ name: 'AbortError' });
    unlock();
    expect(update).not.toHaveBeenCalled();
    expect(calls.started).toEqual([]);
    expect(view()).toEqual(['list']);
    const second = write('keep').catch((error) => error);
    calls.reject(0);
    await second;
    expect(view()).toEqual(['list', 'keep']);
  });

  it('does not reattach after resetting and reloading the same key before dispatch', async () => {
    const { calls, query, scope, unlock, read, write, view, update } = setup();
    await read('A');
    const pending = write('detached');
    scopeBind(query.reset, { scope })();
    await read('A');
    unlock();
    await vi.waitFor(() => expect(calls.started).toHaveLength(1));
    calls.resolve(0, 'saved');
    await pending;
    expect(update).not.toHaveBeenCalled();
    expect(view()).toEqual(['A']);
  });

  it('isolates a shared barrier and multiple operators in separate forks', async () => {
    const barrier = createBarrier({ active: true });
    const calls = deferredEffect<string, string>();
    const mutation = createMutation({ effect: calls.fx, barrier });
    const query = createQuery({ effect: createEffect(() => ['base']), initialData: ['base'] });
    for (const prefix of ['a', 'b'])
      optimisticUpdate({
        query,
        on: mutation,
        applyOn: 'execute',
        update: ({ data, params }) => [...data, prefix + params],
      });
    const first = fork();
    const second = fork();
    const a = scopeBind(mutation.mutateAsync, { scope: first })('1');
    const b = scopeBind(mutation.mutateAsync, { scope: second })('2').catch((error) => error);
    scopeBind(barrier.unlock, { scope: first })();
    await vi.waitFor(() => expect(calls.started).toEqual(['1']));
    expect(first.getState(query.$data)).toEqual(['base', 'a1', 'b1']);
    expect(second.getState(query.$data)).toEqual(['base']);
    scopeBind(mutation.cancel, { scope: second })();
    await b;
    calls.resolve(0, 'result');
    await a;
    expect(first.getState(query.$data)).toEqual(['base', 'a1', 'b1']);
    expect(second.getState(query.$data)).toEqual(['base']);
  });

  it('activates only the executing queued run, even with identical params and retries', async () => {
    const calls = deferredEffect<string, string>();
    const mutation = createMutation({
      effect: calls.fx,
      concurrency: 'QUEUE',
      retry: { times: 1, delay: 0 },
    });
    const query = createQuery({ effect: createEffect(() => ['base']), initialData: ['base'] });
    const update = vi.fn(({ data, params }: { data: string[]; params: string }) => [...data, params]);
    optimisticUpdate({
      query,
      on: mutation,
      applyOn: 'execute',
      update,
      commit: ({ data, result }) => [...data.slice(0, -1), result],
    });
    const scope = fork();
    const write = scopeBind(mutation.startAsync, { scope });
    const first = write('draft');
    expect(scope.getState(query.$data)).toEqual(['base', 'draft']);
    const beforeQueue = scope.getState(query.$data);
    const second = write('draft').catch((error) => error);
    expect(scope.getState(query.$data)).toBe(beforeQueue);
    expect(calls.started).toEqual(['draft']);
    expect(scope.getState(query.$data)).toEqual(['base', 'draft']);
    const renders = update.mock.calls.length;
    calls.reject(0);
    await vi.waitFor(() => expect(calls.started).toHaveLength(2));
    expect(update).toHaveBeenCalledTimes(renders);
    calls.resolve(1, 'saved');
    await first;
    expect(calls.started).toHaveLength(3);
    expect(scope.getState(query.$data)).toEqual(['base', 'saved', 'draft']);
    scopeBind(mutation.cancel, { scope })();
    expect(await second).toMatchObject({ name: 'AbortError' });
    calls.resolve(2, 'late');
    expect(scope.getState(query.$data)).toEqual(['base', 'saved']);
  });
});
