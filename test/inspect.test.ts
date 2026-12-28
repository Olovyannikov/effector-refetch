import { describe, it, expect } from 'vitest';
import { allSettled, createEffect, createWatch, fork, is, scopeBind } from 'effector';
import { abortableDeferred, deferredEffect } from './support/harness';
import {
  attachQueryLogger,
  createJsonQuery,
  createJsonMutation,
  createMutation,
  createQuery,
  inMemoryCache,
  type CacheAdapter,
  type QueryLogEntry,
} from '../src';

describe('public effect and inspection stream', () => {
  it('keeps effect and event identity for queries and mutations', () => {
    const fx = createEffect(async (id: number) => id);
    for (const op of [createQuery({ effect: fx }), createMutation({ effect: fx })]) {
      expect(op.effect).toBe(fx);
      expect(op.effect).toBe(op.__.effect);
      expect(op.inspect).toBe(op.__.inspect);
      expect(op.inspect.done).toBe(op.finished.done);
      expect(op.inspect.fail).toBe(op.finished.fail);
      expect(op.inspect.aborted).toBe(op.aborted);
    }
  });

  it('overrides the raw effect per fork while inspection observes public params and mapped data', async () => {
    const fx = createEffect(async (id: number) => ({ id, name: 'original' }));
    const q = createQuery({
      effect: fx,
      mapParams: (key: string) => Number(key),
      mapData: ({ result }) => result.name,
    });
    const scope = fork({ handlers: [[q.effect, (id: number) => ({ id, name: 'user-' + id })]] });
    const other = fork();
    const seen: unknown[] = [];
    createWatch({ unit: q.inspect.run, scope, fn: (event) => seen.push(event) });
    createWatch({ unit: q.inspect.done, scope, fn: (event) => seen.push(event) });
    await allSettled(q.start, { scope, params: '007' });
    await allSettled(q.start, { scope: other, params: '008' });
    expect(scope.getState(q.$data)).toBe('user-7');
    expect(other.getState(q.$data)).toBe('original');
    expect(seen).toEqual([
      { params: '007', attempt: 0 },
      { params: '007', result: 'user-7' },
    ]);
  });

  it('exposes generated effects for handler and JSON operations without starting the operation', async () => {
    const request = { url: '/users' };
    for (const op of [
      createQuery({ handler: async (id: number) => id }),
      createMutation({ handler: async (id: number) => id }),
      createJsonQuery<number, number>({ request }),
      createJsonMutation<number, number>({ request }),
    ]) {
      expect(is.effect(op.effect)).toBe(true);
      expect(op.effect).toBe(op.__.effect);
      expect(op.inspect).toBe(op.__.inspect);
      const scope = fork({ handlers: [[op.effect, () => 10]] });
      const entries: QueryLogEntry[] = [];
      const stop = attachQueryLogger(op, { scope, handler: (entry) => entries.push(entry) });
      expect(await allSettled(op.effect, { scope, params: 1 })).toEqual({ status: 'done', value: 10 });
      expect(scope.getState(op.$status)).toBe('initial');
      expect(entries).toEqual([]);
      await allSettled(op.start, { scope, params: 1 });
      expect(scope.getState(op.$data)).toBe(10);
      expect(entries.map((entry) => entry.type)).toEqual(['start', 'run', 'done']);
      stop();
    }
  });

  it('logs a mutation through only its public inspection stream and detaches cleanly', async () => {
    const save = createMutation({ handler: async (id: number) => id });
    const scope = fork();
    const entries: QueryLogEntry[] = [];
    const stop = attachQueryLogger(
      { inspect: save.inspect },
      { scope, handler: (entry) => entries.push(entry) },
    );
    await allSettled(save.mutate, { scope, params: 1 });
    await allSettled(save.mutate, { scope: fork(), params: 2 });
    stop();
    await allSettled(save.mutate, { scope, params: 3 });
    expect(entries.map(({ type, params }) => [type, params])).toEqual([
      ['start', 1],
      ['run', 1],
      ['done', 1],
    ]);
  });
});

describe('attachQueryLogger', () => {
  it('logs start -> run -> done with duration', async () => {
    const entries: QueryLogEntry[] = [];
    const fx = createEffect(async (n: number) => n * 2);
    const query = createQuery({ effect: fx });
    attachQueryLogger(query, { name: 'q', handler: (e) => entries.push(e), now: () => 1000 });

    const scope = fork();
    await allSettled(query.start, { scope, params: 5 });

    const types = entries.map((e) => e.type);
    expect(types).toEqual(['start', 'run', 'done']);
    expect(entries[1]).toMatchObject({ type: 'run', params: 5, attempt: 0 });
    expect(entries[2]).toMatchObject({ type: 'done', params: 5, durationMs: 0 });
  });

  it('logs retries and the final failure', async () => {
    const entries: QueryLogEntry[] = [];
    let calls = 0;
    const fx = createEffect(async (): Promise<number> => {
      calls++;
      throw new Error('boom');
    });
    const query = createQuery({ effect: fx, retry: { times: 2, delay: 0 } });
    attachQueryLogger(query, { name: 'q', handler: (e) => entries.push(e) });

    const scope = fork();
    await allSettled(query.start, { scope });

    const types = entries.map((e) => e.type);
    // start, run, retry, run, retry, run, fail
    expect(types.filter((t) => t === 'run').length).toBe(3);
    expect(types.filter((t) => t === 'retry').length).toBe(2);
    expect(types[types.length - 1]).toBe('fail');
    expect(entries[entries.length - 1]).toMatchObject({ type: 'fail' });
  });

  it('logs cache hit/miss', async () => {
    const entries: QueryLogEntry[] = [];
    const fx = createEffect(async (n: number) => n);
    const query = createQuery({ effect: fx, cache: true });
    attachQueryLogger(query, { handler: (e) => entries.push(e) });

    const scope = fork();
    await allSettled(query.start, { scope, params: 1 }); // miss -> run -> done
    await allSettled(query.start, { scope, params: 1 }); // hit

    expect(entries.some((e) => e.type === 'cache-miss')).toBe(true);
    expect(entries.some((e) => e.type === 'cache-hit')).toBe(true);
  });

  it('logs a failing cache read as cache-error, and the run still completes', async () => {
    const entries: QueryLogEntry[] = [];
    const fx = createEffect(async (n: number) => n);
    const adapter = {
      ...inMemoryCache(),
      get: async () => {
        throw new Error('IndexedDB unavailable');
      },
    } as CacheAdapter;
    const query = createQuery({ effect: fx, cache: { adapter, staleAfter: 60_000 } });
    attachQueryLogger(query, { handler: (e) => entries.push(e) });

    const scope = fork();
    await allSettled(query.start, { scope, params: 1 });

    const failed = entries.find((e) => e.type === 'cache-error');
    expect((failed?.error as Error | undefined)?.message).toBe('IndexedDB unavailable');
    expect(entries.some((e) => e.type === 'done')).toBe(true);
  });

  it('computes durations per run under concurrent (TAKE_EVERY) runs', async () => {
    const entries: QueryLogEntry[] = [];
    let t = 0;
    const resolvers = new Map<string, (v: string) => void>();
    const fx = createEffect((key: string) => new Promise<string>((res) => resolvers.set(key, res)));
    const query = createQuery({ effect: fx, concurrency: 'TAKE_EVERY' });
    attachQueryLogger(query, { name: 'q', handler: (e) => entries.push(e), now: () => t });

    const scope = fork();
    t = 100;
    const pa = allSettled(query.start, { scope, params: 'a' }); // run a @ 100
    t = 200;
    const pb = allSettled(query.start, { scope, params: 'b' }); // run b @ 200

    t = 300;
    resolvers.get('a')!('a'); // done a @ 300
    await new Promise((r) => setTimeout(r, 0)); // let done-a log (allSettled waits for the whole scope)
    t = 500;
    resolvers.get('b')!('b'); // done b @ 500
    await Promise.all([pa, pb]);

    const doneA = entries.find((e) => e.type === 'done' && e.params === 'a');
    const doneB = entries.find((e) => e.type === 'done' && e.params === 'b');
    expect(doneA?.durationMs).toBe(200); // from run a's own timestamp, not run b's
    expect(doneB?.durationMs).toBe(300);
  });

  it('measures identical params in overlapping forks with independent global and scoped clocks', async () => {
    const work = deferredEffect<number, string>();
    const query = createQuery({ effect: work.fx });
    const a = fork();
    const b = fork();
    let time = 0;
    const global: QueryLogEntry[] = [];
    const local: QueryLogEntry[] = [];
    const stop = attachQueryLogger(
      { inspect: query.inspect },
      {
        now: () => time,
        handler: (entry) => global.push(entry),
      },
    );
    const stopLocal = attachQueryLogger(query, {
      scope: a,
      now: () => 2 * time,
      handler: (entry) => local.push(entry),
    });
    const first = allSettled(query.start, { scope: a, params: 1 });
    time = 10;
    const second = allSettled(query.start, { scope: b, params: 1 });
    time = 25;
    work.resolve(0, 'a');
    await first;
    stopLocal();
    time = 40;
    work.resolve(1, 'b');
    await second;
    stop();
    expect(global.filter((e) => e.type === 'done').map((e) => e.durationMs)).toEqual([25, 30]);
    expect(local.map((e) => e.type)).toEqual(['start', 'run', 'done']);
    expect(local[2].durationMs).toBe(50);
  });

  it('times equal mutation params separately when the second write fails first', async () => {
    const work = deferredEffect<number, string>();
    const save = createMutation({ effect: work.fx });
    const scope = fork();
    let time = 100;
    const log: QueryLogEntry[] = [];
    const stop = attachQueryLogger(save, { scope, now: () => time, handler: (e) => log.push(e) });
    const write = scopeBind(save.mutateAsync, { scope });
    const first = write(1);
    time = 110;
    const second = write(1);
    time = 130;
    work.reject(1, new Error('conflict'));
    await expect(second).rejects.toThrow('conflict');
    time = 180;
    work.resolve(0, 'saved');
    await first;
    stop();
    expect(log.filter((e) => e.type === 'fail' || e.type === 'done').map((e) => e.durationMs)).toEqual([
      20, 80,
    ]);
  });

  it('does not attribute cancelled time to the next cache hit', async () => {
    const work = abortableDeferred<number, string>();
    const query = createQuery({ effect: work.fx, cache: true });
    const scope = fork();
    let time = 10;
    const log: QueryLogEntry[] = [];
    const stop = attachQueryLogger(query, { scope, now: () => time, handler: (e) => log.push(e) });
    const pending = allSettled(query.refresh, { scope, params: 1 });
    expect(work.started).toEqual([1]);
    await allSettled(query.cancel, { scope });
    await pending;
    await allSettled(query.cache.write, { scope, params: { params: 1, value: 'cached' } });
    time = 500;
    await allSettled(query.start, { scope, params: 1 });
    stop();
    expect(log.some((e) => e.type === 'cache-hit')).toBe(true);
    expect(log.find((e) => e.type === 'done')?.durationMs).toBeUndefined();
  });

  it('duration on retry is measured from the last run', async () => {
    const entries: QueryLogEntry[] = [];
    let t = 0;
    const now = () => (t += 100); // run1 -> 100, run2 -> 200, done -> 300
    let calls = 0;
    const fx = createEffect(async () => {
      calls++;
      if (calls === 1) throw new Error('flaky');
      return calls;
    });
    const query = createQuery({ effect: fx, retry: { times: 2, delay: 0 } });
    attachQueryLogger(query, { name: 'q', handler: (e) => entries.push(e), now });

    const scope = fork();
    await allSettled(query.start, { scope });

    const done = entries.find((e) => e.type === 'done');
    expect(done?.durationMs).toBe(100); // 300 - 200 (the retry run), not 300 - 100
  });

  it('scope option isolates the log to that fork', async () => {
    const entries: QueryLogEntry[] = [];
    const fx = createEffect(async (n: number) => n);
    const query = createQuery({ effect: fx });
    const scopeA = fork();
    const scopeB = fork();
    attachQueryLogger(query, { handler: (e) => entries.push(e), scope: scopeA });

    await allSettled(query.start, { scope: scopeA, params: 1 });
    await allSettled(query.start, { scope: scopeB, params: 2 });

    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.params === 1)).toBe(true); // nothing from scope B
  });

  it('unsubscribe stops logging', async () => {
    const entries: QueryLogEntry[] = [];
    const fx = createEffect(async (n: number) => n);
    const query = createQuery({ effect: fx });
    const stop = attachQueryLogger(query, { handler: (e) => entries.push(e) });
    stop();

    const scope = fork();
    await allSettled(query.start, { scope, params: 1 });
    expect(entries).toHaveLength(0);
  });
});
