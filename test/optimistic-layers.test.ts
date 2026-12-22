import {
  allSettled,
  createEffect,
  createEvent,
  createWatch,
  createStore,
  fork,
  scopeBind,
  serialize,
} from 'effector';
import { describe, expect, it } from 'vitest';
import { createInfiniteQuery, createMutation, createQuery, optimisticUpdate, type Patchable } from '../src';
import { deferredEffect } from './support/harness';

function writer() {
  const calls = deferredEffect<string, string>();
  return { ...calls, mutation: createMutation({ effect: calls.fx }) };
}

describe('optimistic layers', () => {
  it('shares one ordered view across operators without feeding their own writes back', async () => {
    const query = createQuery({ effect: createEffect(() => ['base']) });
    const first = writer();
    const second = writer();
    // Bound a feedback loop in the old implementation so a regression fails fast.
    let renders = 0;
    for (const { mutation } of [first, second]) {
      optimisticUpdate({
        query,
        on: mutation,
        update: ({ data, params }) => (++renders > 12 ? data! : [...(data ?? []), params]),
      });
    }
    const scope = fork();
    await allSettled(query.start, { scope });
    const a = scopeBind(first.mutation.mutateAsync, { scope })('A').catch(() => null);
    const b = scopeBind(second.mutation.mutateAsync, { scope })('B');
    expect(scope.getState(query.$data)).toEqual(['base', 'A', 'B']);
    expect(renders).toBeLessThan(12);
    second.resolve(0, 'ok');
    await b;
    first.reject(0);
    await a;
    expect(scope.getState(query.$data)).toEqual(['base', 'B']);
  });

  it('identifies equal params by run and preserves edit order across reverse commits', async () => {
    const query = createQuery({ effect: createEffect(() => ['base']) });
    const write = writer();
    optimisticUpdate({
      query,
      on: write.mutation,
      update: ({ data, params }) => [...(data ?? []), params],
      commit: ({ data, result }) => [...data!.slice(0, -1), result],
    });
    const scope = fork();
    await allSettled(query.start, { scope });
    const start = scopeBind(write.mutation.mutateAsync, { scope });
    const a = start('same');
    const b = start('same');
    write.resolve(1, 'second');
    await b;
    expect(scope.getState(query.$data)).toEqual(['base', 'same', 'second']);
    write.resolve(0, 'first');
    await a;
    expect(scope.getState(query.$data)).toEqual(['base', 'first', 'second']);
  });

  it('binds a pending edit to its filter and invalidates cached data on success while away', async () => {
    const rows = { A: 'before', B: 'other' };
    const query = createQuery({
      effect: createEffect((filter: keyof typeof rows) => [rows[filter]]),
      cache: true,
    });
    const write = writer();
    optimisticUpdate({
      query,
      on: write.mutation,
      update: ({ data, params }) => [...(data ?? []), params],
    });
    const scope = fork();
    const read = scopeBind(query.startAsync, { scope });
    await read('A');
    const pending = scopeBind(write.mutation.mutateAsync, { scope })('temp');
    await read('B');
    expect(scope.getState(query.$data)).toEqual(['other']);
    await read('A');
    expect(scope.getState(query.$data)).toEqual(['before', 'temp']);
    await read('B');
    rows.A = 'saved';
    write.resolve(0, 'ok');
    await pending;
    expect(scope.getState(query.$data)).toEqual(['other']);
    await read('A');
    expect(scope.getState(query.$data)).toEqual(['saved']);
  });

  it('detaches pending layers on target reset, even after reloading the same key', async () => {
    const query = createQuery({ effect: createEffect((key: string) => [key]) });
    const write = writer();
    optimisticUpdate({ query, on: write.mutation, update: ({ data, params }) => [...(data ?? []), params] });
    const scope = fork();
    const read = scopeBind(query.startAsync, { scope });
    await read('A');
    const pending = scopeBind(write.mutation.mutateAsync, { scope })('temp');
    scopeBind(query.reset, { scope })();
    expect(scope.getState(query.$data)).toBeNull();
    await read('A');
    write.resolve(0, 'ok');
    await pending;
    expect(scope.getState(query.$data)).toEqual(['A']);
  });

  it('reconciles an insert already present in a fresh server snapshot by client id', async () => {
    type Item = { clientId: string; label: string };
    let snapshot: Item[] = [];
    const query = createQuery({ effect: createEffect(() => snapshot) });
    const write = writer();
    optimisticUpdate({
      query,
      on: write.mutation,
      update: ({ data, params }) => [...(data ?? []), { clientId: params, label: 'temp' }],
      isApplied: ({ data, params }) => !!data?.some((item) => item.clientId === params),
    });
    const scope = fork();
    const read = scopeBind(query.startAsync, { scope });
    await read();
    const pending = scopeBind(write.mutation.mutateAsync, { scope })('client-7');
    snapshot = [{ clientId: 'client-7', label: 'saved' }];
    await read();
    expect(scope.getState(query.$data)).toEqual(snapshot);
    write.resolve(0, 'ok');
    await pending;
    expect(scope.getState(query.$data)).toEqual(snapshot);
  });

  it('keeps a pending layer out of other forks and serialized server data', async () => {
    const query = createQuery({ name: 'records', effect: createEffect(() => ['base']) });
    const write = writer();
    optimisticUpdate({ query, on: write.mutation, update: ({ data, params }) => [...(data ?? []), params] });
    const scope = fork();
    await allSettled(query.start, { scope });
    const pending = scopeBind(write.mutation.mutateAsync, { scope })('temp');
    expect(scope.getState(query.$data)).toEqual(['base', 'temp']);
    expect(fork({ values: serialize(scope) }).getState(query.$data)).toEqual(['base']);
    write.resolve(0, 'ok');
    await pending;
  });
});

it('accepts a structural patch target without query internals', async () => {
  const setData = createEvent<string[] | null>();
  let writes = 0;
  // Custom stores may copy each array. Bound writes so a feedback regression fails fast.
  const $data = createStore<string[] | null>(['base']).on(setData, (_, data) =>
    data && ++writes < 20 ? [...data] : data,
  );
  let renders = 0;
  const target: Patchable<string[]> = { $data, __: { setData } };
  const write = writer();
  optimisticUpdate({
    query: target,
    on: write.mutation,
    update: ({ data, params }) => (++renders > 16 ? data! : [...(data ?? []), params]),
  });
  const scope = fork({ values: [[$data, ['scoped']]] });
  const pending = scopeBind(write.mutation.mutateAsync, { scope })('insert').catch(() => null);
  expect(scope.getState($data)).toEqual(['scoped', 'insert']);
  const another = scopeBind(write.mutation.mutateAsync, { scope })('extra').catch(() => null);
  expect(scope.getState($data)).toEqual(['scoped', 'insert', 'extra']);
  write.reject(1);
  await another;
  expect(scope.getState($data)).toEqual(['scoped', 'insert']);
  scopeBind(setData, { scope })(['fresh']);
  expect(scope.getState($data)).toEqual(['fresh', 'insert']);
  write.reject(0);
  await pending;
  expect(writes).toBeLessThan(20);
  expect(scope.getState($data)).toEqual(['fresh']);
});

it('keeps new infinite pages when an optimistic append fails', async () => {
  const query = createInfiniteQuery<void, number, string[], Error>({
    effect: createEffect(({ pageParam }: { params: void; pageParam: number }) => [String(pageParam)]),
    initialPageParam: 0,
    getNextPageParam: ({ lastPageParam }) => lastPageParam + 1,
  });
  const write = writer();
  optimisticUpdate({
    query,
    on: write.mutation,
    update: ({ data, params }) => (data ?? []).map((page, i) => (i ? page : [...page, params])),
  });
  const scope = fork();
  await allSettled(query.start, { scope });
  const pending = scopeBind(write.mutation.mutateAsync, { scope })('temp').catch(() => null);
  const added = new Promise<void>((resolve) => {
    const stop = createWatch({
      unit: query.finished.done,
      scope,
      fn: () => {
        stop();
        resolve();
      },
    });
  });
  scopeBind(query.fetchNext, { scope })();
  await added;
  expect(scope.getState(query.$pages)).toEqual([['0', 'temp'], ['1']]);
  write.reject(0);
  await pending;
  expect(scope.getState(query.$pages)).toEqual([['0'], ['1']]);
});

it('keeps mapped filters apart even if the public params are identical', async () => {
  const change = createEvent<string>();
  const $filter = createStore('A').on(change, (_, next) => next);
  const query = createQuery({
    source: $filter,
    effect: createEffect((filter: string) => [filter]),
    mapParams: (_params: void, filter) => filter,
    cache: true,
  });
  const write = writer();
  optimisticUpdate({ query, on: write.mutation, update: ({ data, params }) => [...(data ?? []), params] });
  const scope = fork();
  const read = scopeBind(query.startAsync, { scope });
  await read();
  const pending = scopeBind(write.mutation.mutateAsync, { scope })('temp').catch(() => null);
  scopeBind(change, { scope })('B');
  await read();
  expect(scope.getState(query.$data)).toEqual(['B']);
  write.reject(0);
  await pending;
  expect(scope.getState(query.$data)).toEqual(['B']);
});

it('settles both operators attached to the same mutation without losing a layer', async () => {
  const query = createQuery({ effect: createEffect(() => ['base']) });
  const write = writer();
  for (const prefix of ['a', 'b']) {
    optimisticUpdate({
      query,
      on: write.mutation,
      update: ({ data, params }) => [...(data ?? []), prefix + params],
      commit: ({ data, result }) => [...data!.slice(0, -1), prefix + result],
    });
  }
  const scope = fork();
  await allSettled(query.start, { scope });
  const pending = scopeBind(write.mutation.mutateAsync, { scope })('temp');
  expect(scope.getState(query.$data)).toEqual(['base', 'atemp', 'btemp']);
  write.resolve(0, 'saved');
  await pending;
  expect(scope.getState(query.$data)).toEqual(['base', 'asaved', 'bsaved']);
});

it('cancels only the matching run in the current fork and keeps the later commit', async () => {
  const query = createQuery({ effect: createEffect(() => ['base']) });
  const first = writer();
  const second = writer();
  for (const { mutation } of [first, second]) {
    optimisticUpdate({
      query,
      on: mutation,
      update: ({ data, params }) => [...(data ?? []), params],
      commit: ({ data, result }) => [...data!.slice(0, -1), result],
    });
  }
  const scope = fork();
  const other = fork();
  await allSettled(query.start, { scope });
  await allSettled(query.start, { scope: other });
  const a = scopeBind(first.mutation.mutateAsync, { scope })('a').catch(() => null);
  const b = scopeBind(second.mutation.mutateAsync, { scope })('b');
  const c = scopeBind(first.mutation.mutateAsync, { scope: other })('c');
  second.resolve(0, 'B');
  await b;
  scopeBind(first.mutation.cancel, { scope })();
  await a;
  expect(scope.getState(query.$data)).toEqual(['base', 'B']);
  expect(other.getState(query.$data)).toEqual(['base', 'c']);
  first.resolve(0, 'late');
  first.resolve(1, 'C');
  await c;
  expect(other.getState(query.$data)).toEqual(['base', 'C']);
  expect(scope.getState(query.$data)).toEqual(['base', 'B']);
});

it('keeps rollbackOnFailure false and passes the mapped success to commit', async () => {
  const query = createQuery({ effect: createEffect(() => ['base']) });
  const d = deferredEffect<string, number>();
  const mutation = createMutation({ effect: d.fx, mapData: ({ result }) => String(result) });
  optimisticUpdate({
    query,
    on: mutation,
    rollbackOnFailure: false,
    update: ({ data, params }) => [...(data ?? []), params],
    commit: ({ data, result }) => [...data!.slice(0, -1), result.toUpperCase()],
  });
  const scope = fork();
  await allSettled(query.start, { scope });
  const start = scopeBind(mutation.mutateAsync, { scope });
  const a = start('A').catch(() => null);
  const b = start('B');
  d.resolve(1, 2);
  await b;
  d.reject(0);
  await a;
  expect(scope.getState(query.$data)).toEqual(['base', 'A', '2']);
});
