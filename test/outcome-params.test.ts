import { allSettled, createEffect, fork, scopeBind, serialize, type Scope } from 'effector';
import { describe, it, expect, vi } from 'vitest';
import { connectQuery, createMutation, createQuery } from '../src';
import { deferredEffect } from './support/harness';

const wire = (scope: Scope) => JSON.parse(JSON.stringify(serialize(scope)));

describe('public params for visible outcomes', () => {
  it('connects each result to its own public input even after a later start or cancel', async () => {
    const calls = deferredEffect<number, string>();
    const users = createQuery({
      effect: calls.fx,
      mapParams: (key: string) => Number(key),
      concurrency: 'TAKE_EVERY',
    });
    const ready = createQuery({ effect: createEffect(() => true) });
    const received = vi.fn((pair: { result: string; params: string | null }) => pair);
    const target = createQuery({ handler: received });
    const filtered: Array<string | null> = [];
    connectQuery({
      source: { users, ready },
      filter: ({ users }) => {
        filtered.push(users.params);
        return true;
      },
      fn: ({ users }) => ({ params: users }),
      target,
    });
    const scope = fork();
    await allSettled(ready.start, { scope });
    const start = scopeBind(users.startAsync, { scope });
    const first = start('01');
    const second = start('02');
    calls.resolve(1, 'Bob');
    await second;
    calls.resolve(0, 'Ada');
    await first;
    expect(scope.getState(users.$params)).toBe('02');
    expect(filtered).toEqual(['02', '01']);
    expect(received.mock.calls.map(([pair]) => pair)).toEqual([
      { result: 'Bob', params: '02' },
      { result: 'Ada', params: '01' },
    ]);
    const third = start('03').catch(() => undefined);
    scopeBind(users.cancel, { scope })();
    await third;
    calls.resolve(2, 'discarded');
    await allSettled(ready.start, { scope });
    expect(received).toHaveBeenCalledTimes(3);
    expect(received).toHaveBeenLastCalledWith({ result: 'Ada', params: '01' });
    expect(scope.getState(users.$state)).toMatchObject({ params: '03', dataParams: '01', errorParams: null });
  });

  it('retains the data input across failures, hides the error while pending and restores it on cancel', async () => {
    const calls = deferredEffect<number, string>();
    const save = createMutation({ effect: calls.fx });
    const scope = fork();
    const start = scopeBind(save.mutateAsync, { scope });
    const a = start(1).catch(() => undefined);
    const b = start(2);
    calls.resolve(1, 'saved B');
    await b;
    calls.reject(0, new Error('A failed'));
    await a;
    const shape = save['@@unitShape']();
    expect(scope.getState(save.$params)).toBe(2);
    expect(scope.getState(shape.dataParams)).toBe(2);
    expect(scope.getState(shape.errorParams)).toBe(1);
    expect(scope.getState(save.$error)).toEqual(new Error('A failed'));
    const c = start(3).catch(() => undefined);
    expect(scope.getState(save.$errorParams)).toBeNull();
    scopeBind(save.cancel, { scope })();
    await c;
    expect(scope.getState(save.$errorParams)).toBe(1);
    calls.resolve(2, 'late');
    await allSettled(scope);
    expect(scope.getState(save.$dataParams)).toBe(2);
    expect(scope.getState(save.$data)).toBe('saved B');
    expect(fork().getState(save.$dataParams)).toBeNull();
    await allSettled(save.reset, { scope });
    expect(scope.getState(save.$dataParams)).toBeNull();
    expect(scope.getState(save.$errorParams)).toBeNull();
  });

  it('keeps public inputs when mapping fails before dispatch and resets both owners', async () => {
    const q = createQuery({
      effect: createEffect((n: number) => n * 2),
      mapParams: (key: string) => {
        if (key === 'bad') throw new Error('invalid key');
        return Number(key);
      },
    });
    const scope = fork();
    await allSettled(q.start, { scope, params: '02' });
    await allSettled(q.start, { scope, params: 'bad' });
    expect(scope.getState(q.$state)).toMatchObject({
      data: 4,
      dataParams: '02',
      errorParams: 'bad',
      status: 'fail',
    });
    await allSettled(q.reset, { scope });
    expect(scope.getState(q.$state)).toMatchObject({
      params: null,
      dataParams: null,
      errorParams: null,
      status: 'initial',
    });
  });

  it('round-trips both inputs with the params codec without exposing a pending attempt', async () => {
    const calls = deferredEffect<Date, string>();
    const q = createQuery({
      name: 'by-date',
      effect: calls.fx,
      paramsSerialize: { write: (date: Date) => date.getTime(), read: (value: number) => new Date(value) },
    });
    const scope = fork();
    const start = scopeBind(q.start, { scope });
    start(new Date(10));
    calls.resolve(0, 'first');
    await allSettled(scope);
    start(new Date(20));
    calls.reject(1, new Error('second'));
    await allSettled(scope);
    start(new Date(30));
    const client = fork({ values: wire(scope) });
    expect(client.getState(q.$state)).toMatchObject({
      params: new Date(20),
      data: 'first',
      dataParams: new Date(10),
      errorParams: new Date(20),
      status: 'fail',
    });
    calls.resolve(2, 'third');
    await allSettled(scope);
    expect(scope.getState(q.$state)).toMatchObject({ dataParams: new Date(30), errorParams: null });
  });

  it('keeps ignored params out of both data and failure snapshots', async () => {
    const q = createQuery({
      name: 'hidden',
      paramsSerialize: 'ignore',
      handler: (key: string) => {
        if (key === 'private B') throw new Error('failed');
        return 'public';
      },
    });
    const scope = fork();
    await allSettled(q.start, { scope, params: 'private A' });
    await allSettled(q.start, { scope, params: 'private B' });
    expect(scope.getState(q.$state)).toMatchObject({ dataParams: 'private A', errorParams: 'private B' });
    const values = wire(scope);
    expect(JSON.stringify(values)).not.toContain('private');
    expect(fork({ values }).getState(q.$state)).toMatchObject({
      dataParams: null,
      errorParams: null,
      params: null,
    });
  });

  it('tracks a surfaced retry error separately from a later request and clears it on recovery', async () => {
    vi.useFakeTimers();
    try {
      const calls = deferredEffect<number, string>();
      const q = createQuery({
        effect: calls.fx,
        concurrency: 'TAKE_EVERY',
        retry: { times: 1, delay: 100, suppressIntermediateErrors: false },
      });
      const scope = fork();
      const start = scopeBind(q.start, { scope });
      start(1);
      start(2);
      calls.reject(0, new Error('retry'));
      await vi.advanceTimersByTimeAsync(0);
      expect(scope.getState(q.$state)).toMatchObject({
        status: 'pending',
        params: 2,
        errorParams: 1,
        dataParams: null,
      });
      expect(fork({ values: wire(scope) }).getState(q.$errorParams)).toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      calls.resolve(2, 'retried');
      await vi.advanceTimersByTimeAsync(0);
      expect(scope.getState(q.$state)).toMatchObject({ dataParams: 1, errorParams: null });
      calls.resolve(1, 'second');
      await allSettled(scope);
      expect(scope.getState(q.$dataParams)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('assigns params on cache hits and fallback, never on a prefetch or initial seed', async () => {
    const fx = createEffect((id: number) => {
      if (id === 3) throw new Error('offline');
      return id;
    });
    const query = createQuery({ effect: fx, initialData: 0, cache: { staleAfter: 60000 }, fallback: -1 });
    const scope = fork();
    await allSettled(query.prefetch, { scope, params: 1 });
    expect(scope.getState(query.$dataParams)).toBeNull();
    await allSettled(query.start, { scope, params: 2 });
    await allSettled(query.start, { scope, params: 1 });
    expect(scope.getState(query.$state)).toMatchObject({ data: 1, dataParams: 1, errorParams: null });
    await allSettled(query.start, { scope, params: 3 });
    expect(scope.getState(query.$state)).toMatchObject({ data: -1, dataParams: 3, errorParams: null });
  });
});
