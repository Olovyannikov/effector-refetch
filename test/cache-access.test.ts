import { describe, it, expect } from 'vitest';
import {
  allSettled,
  createEffect,
  createEvent,
  createWatch,
  fork,
  sample,
  scopeBind,
  serialize,
} from 'effector';
import {
  createMutation,
  createQuery,
  createQueryFactory,
  getQueryData,
  optimisticUpdate,
  setQueryData,
} from '../src';
import { deferredEffect } from './support/harness';

describe('getQueryData / setQueryData', () => {
  it('reads and writes $data imperatively (no-scope)', async () => {
    const query = createQuery({ effect: createEffect(async (): Promise<number[]> => [1, 2]) });
    expect(getQueryData(query)).toBeNull();

    query.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(getQueryData(query)).toEqual([1, 2]);

    setQueryData(query, (prev) => [...(prev ?? []), 3]);
    expect(getQueryData(query)).toEqual([1, 2, 3]);

    setQueryData(query, [9]);
    expect(getQueryData(query)).toEqual([9]);
  });

  it('targets the original events and exposes both through useUnit', () => {
    const query = createQuery({ handler: async () => 1 });
    expect(query.setData).toBe(query.__.setData);
    expect(query.updateData).toBe(query.__.updateData);
    const shape = query['@@unitShape']();
    expect(shape.setData).toBe(query.setData);
    expect(shape.updateData).toBe(query.updateData);
  });

  it('replaces data via sample and applies each updater to the current value in its fork', async () => {
    const query = createQuery({ handler: async () => [1], initialData: [0] });
    const replace = createEvent<number[]>();
    sample({ clock: replace, target: query.setData });
    const a = fork();
    const b = fork();
    await allSettled(replace, { scope: a, params: [1] });
    await allSettled(query.setData, { scope: b, params: [9] });
    const edit = scopeBind(query.updateData, { scope: a });
    edit((prev) => [...prev, 2]);
    edit((prev) => [...prev, 3]);
    await allSettled(query.updateData, { scope: b, params: (prev) => [...prev, 10] });
    expect(a.getState(query.$data)).toEqual([1, 2, 3]);
    expect(b.getState(query.$data)).toEqual([9, 10]);
    expect(query.$data.getState()).toEqual([0]);
    await allSettled(query.reset, { scope: a });
    expect(a.getState(query.$data)).toEqual([0]);
    expect(b.getState(query.$data)).toEqual([9, 10]);
  });

  it('persists a mapped edit with the same owner without starting or settling a run', async () => {
    const loadFx = createEffect(async (id: number) => ({ id, name: 'Ada' }));
    const query = createQuery({
      name: 'write-profile',
      effect: loadFx,
      mapParams: (key: string) => Number(key),
      mapData: ({ result }) => result.name,
    });
    const scope = fork();
    await allSettled(query.start, { scope, params: '007' });
    const lifecycle: unknown[] = [];
    createWatch({ unit: query.started, scope, fn: (run) => lifecycle.push(run) });
    createWatch({ unit: query.settled, scope, fn: (run) => lifecycle.push(run) });
    await allSettled(query.updateData, { scope, params: (name) => name?.toUpperCase() ?? null });
    expect(lifecycle).toEqual([]);
    const client = fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
    for (const current of [scope, client]) {
      expect(current.getState(query.$state)).toMatchObject({
        data: 'ADA',
        dataParams: '007',
        status: 'done',
        pending: false,
      });
    }
  });

  it('stores a function value without treating it as an updater', async () => {
    const query = createQuery({ handler: async () => (n: number) => n });
    const scope = fork();
    const double = (n: number) => n * 2;
    await allSettled(query.setData, { scope, params: double });
    expect(scope.getState(query.$data)).toBe(double);
    await allSettled(query.updateData, { scope, params: (prev) => (n) => prev!(n) + 1 });
    expect(scope.getState(query.$data)?.(2)).toBe(5);
  });

  it('applies local edits in the current scope without replacing cached transport data', async () => {
    const query = createQuery<void, string>({ handler: async () => 'server', cache: true });
    const editFx = createEffect(() => setQueryData(query, (prev) => prev + ' + local'));
    const scope = fork();
    await allSettled(query.start, { scope });
    await allSettled(editFx, { scope });
    expect(scope.getState(query.$data)).toBe('server + local');
    expect(getQueryData(query)).toBeNull();
    await allSettled(query.start, { scope });
    expect(scope.getState(query.$data)).toBe('server');
  });

  it('updates confirmed data under an optimistic layer and keeps the edit on rollback', async () => {
    const query = createQuery({ handler: async () => ['base'], initialData: ['base'] });
    const calls = deferredEffect<string, string>();
    const save = createMutation({ effect: calls.fx });
    optimisticUpdate({ query, on: save, update: ({ data, params }) => [...data, params] });
    const scope = fork();
    const pending = scopeBind(save.mutateAsync, { scope })('pending');
    expect(scope.getState(query.$data)).toEqual(['base', 'pending']);
    scopeBind(query.updateData, { scope })((prev) => [...prev, 'edit']);
    expect(scope.getState(query.$data)).toEqual(['base', 'edit', 'pending']);
    calls.reject(0);
    await expect(pending).rejects.toThrow();
    expect(scope.getState(query.$data)).toEqual(['base', 'edit']);
  });
});

describe('factory group invalidation', () => {
  it('refetches all ran queries; predicate narrows; scope-correct', async () => {
    let a = 0;
    let b = 0;
    const { createQuery: cq, invalidate, queries } = createQueryFactory();
    const qa = cq({
      effect: createEffect(async () => {
        a++;
        return a;
      }),
    });
    const qb = cq({
      effect: createEffect(async () => {
        b++;
        return b;
      }),
    });

    expect(queries.length).toBe(2);

    const scope = fork();
    await allSettled(qa.start, { scope });
    await allSettled(qb.start, { scope });
    expect([a, b]).toEqual([1, 1]);

    // invalidate all that have run
    await allSettled(invalidate, { scope, params: {} });
    expect([a, b]).toEqual([2, 2]);

    // predicate: only qa
    await allSettled(invalidate, { scope, params: { predicate: (q) => q === qa } });
    expect([a, b]).toEqual([3, 2]);
  });

  it('skips queries that never ran', async () => {
    let calls = 0;
    const { createQuery: cq, invalidate } = createQueryFactory();
    const q = cq({
      effect: createEffect(async () => {
        calls++;
        return 1;
      }),
    });
    const scope = fork();
    await allSettled(invalidate, { scope, params: {} }); // q never started
    expect(calls).toBe(0);
    expect(scope.getState(q.$status)).toBe('initial');
  });
});
