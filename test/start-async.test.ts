import { describe, it, expect } from 'vitest';
import { allSettled, createEffect, createWatch, fork, scopeBind } from 'effector';
import { createBarrier, createMutation, createQuery } from '../src';
import { abortableDeferred, deferredEffect } from './support/harness';

describe('startAsync', () => {
  it('resolves with the mapped data (in scope, via allSettled)', async () => {
    const fx = createEffect(async (id: number) => ({ id, name: `user-${id}` }));
    const query = createQuery({ effect: fx, mapData: ({ result }) => result.name });
    const scope = fork();

    const outcome = await allSettled(query.startAsync, { scope, params: 7 });
    expect(outcome).toEqual({ status: 'done', value: 'user-7' });
    expect(scope.getState(query.$data)).toBe('user-7');
  });

  it('resolves without a scope too', async () => {
    const fx = createEffect(async (n: number) => n * 2);
    const query = createQuery({ effect: fx });
    await expect(query.startAsync(21)).resolves.toBe(42);
  });

  it('rejects with the run error after retries are exhausted', async () => {
    let calls = 0;
    const fx = createEffect(async (_: number) => {
      calls++;
      throw new Error(`boom${calls}`);
    });
    const query = createQuery({ effect: fx, retry: 1 });
    const scope = fork();

    const outcome = (await allSettled(query.startAsync, { scope, params: 1 })) as unknown as {
      status: string;
      value: Error;
    };
    expect(outcome.status).toBe('fail');
    expect(outcome.value.message).toBe('boom2'); // the final attempt's error
    expect(calls).toBe(2);
  });

  it('rejects a superseded run with the abort reason', async () => {
    const d = abortableDeferred<number, string>();
    const query = createQuery({ effect: d.fx, concurrency: 'TAKE_LATEST' });
    const scope = fork();

    const first = allSettled(query.startAsync, { scope, params: 1 });
    const second = allSettled(query.startAsync, { scope, params: 2 });
    d.resolve(1, 'winner');

    const firstOutcome = (await first) as unknown as { status: string; value: unknown };
    expect(firstOutcome.status).toBe('fail');
    expect(String(firstOutcome.value)).toContain('superseded');
    expect(await second).toEqual({ status: 'done', value: 'winner' });
  });

  it('rejects on cancel with the "cancelled" reason', async () => {
    const d = abortableDeferred<number, string>();
    const query = createQuery({ effect: d.fx });
    const scope = fork();

    const run = allSettled(query.startAsync, { scope, params: 1 });
    await allSettled(query.cancel, { scope });

    const outcome = (await run) as unknown as { status: string; value: unknown };
    expect(outcome.status).toBe('fail');
    expect(String(outcome.value)).toContain('cancelled');
  });

  it('rejects when the enabled gate blocks the run', async () => {
    const { createStore } = await import('effector');
    const fx = createEffect(async (n: number) => n);
    const query = createQuery({ effect: fx, enabled: createStore(false) });
    const scope = fork();

    const outcome = (await allSettled(query.startAsync, { scope, params: 1 })) as unknown as {
      status: string;
      value: unknown;
    };
    expect(outcome.status).toBe('fail');
    expect(String(outcome.value)).toContain('disabled');
  });

  it('mutateAsync is the mutation alias', async () => {
    const fx = createEffect(async (text: string) => ({ ok: true, text }));
    const mutation = createMutation({ effect: fx });
    const scope = fork();

    const outcome = await allSettled(mutation.mutateAsync, { scope, params: 'save' });
    expect(outcome).toEqual({ status: 'done', value: { ok: true, text: 'save' } });
  });

  it('serves cache hits too (finished.done fires for them)', async () => {
    let calls = 0;
    const fx = createEffect(async (n: number) => {
      calls++;
      return `v${n}`;
    });
    const query = createQuery({ effect: fx, cache: true });
    const scope = fork();

    await allSettled(query.startAsync, { scope, params: 1 });
    const second = await allSettled(query.startAsync, { scope, params: 1 });
    expect(second).toEqual({ status: 'done', value: 'v1' });
    expect(calls).toBe(1); // second call resolved from the cache
  });
});

describe('finished.fail with retries (regression)', () => {
  it('fires exactly once — with the final error, not the intermediate ones', async () => {
    const { createWatch } = await import('effector');
    let calls = 0;
    const fx = createEffect(async (_: number) => {
      calls++;
      throw new Error(`boom${calls}`);
    });
    const query = createQuery({ effect: fx, retry: 2 });
    const scope = fork();
    const fails: string[] = [];
    createWatch({
      unit: query.finished.fail,
      scope,
      fn: ({ error }) => fails.push((error as Error).message),
    });

    await allSettled(query.start, { scope, params: 1 });

    expect(calls).toBe(3);
    // before the atomic fail-verdict, the second-to-last attempt double-fired
    // finished.fail with its intermediate error (boom2 here)
    expect(fails).toEqual(['boom3']);
  });
});

describe('startAsync — dropped runs (audit regressions)', () => {
  it('a debounce-superseded call rejects instead of hanging', async () => {
    const fx = createEffect(async (q: string) => `r:${q}`);
    const query = createQuery({ effect: fx, debounce: 20 });
    const scope = fork();

    const first = allSettled(query.startAsync, { scope, params: 'a' });
    const second = allSettled(query.startAsync, { scope, params: 'ab' });

    const firstOutcome = (await first) as unknown as { status: string; value: unknown };
    expect(firstOutcome.status).toBe('fail');
    expect(String(firstOutcome.value)).toContain('superseded');
    expect(await second).toEqual({ status: 'done', value: 'r:ab' });
  });

  it('dedupe-coalesced calls with the same params all resolve with the winner', async () => {
    let calls = 0;
    const resolvers: Array<(v: string) => void> = [];
    const fx = createEffect((_: number) => {
      calls++;
      return new Promise<string>((res) => resolvers.push(res));
    });
    const query = createQuery({ effect: fx, concurrency: 'TAKE_EVERY', cache: { dedupe: true } });
    const scope = fork();

    const a = allSettled(query.startAsync, { scope, params: 1 });
    const b = allSettled(query.startAsync, { scope, params: 1 }); // coalesced into a's run
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    resolvers[0]('shared');

    expect(await a).toEqual({ status: 'done', value: 'shared' });
    expect(await b).toEqual({ status: 'done', value: 'shared' });
  });
});

describe('async caller identity', () => {
  it('resolves identical mutations independently in reverse order', async () => {
    const d = deferredEffect<number, string>();
    const mutation = createMutation({ effect: d.fx });
    const scope = fork();
    const first = allSettled(mutation.mutateAsync, { scope, params: 1 });
    const second = allSettled(mutation.mutateAsync, { scope, params: 1 });
    d.resolve(1, 'second');
    d.resolve(0, 'first');
    expect(await Promise.all([first, second])).toEqual([
      { status: 'done', value: 'first' },
      { status: 'done', value: 'second' },
    ]);
  });

  it('does not deliver an ordinary start or another failure to an identical caller', async () => {
    const d = deferredEffect<number, string>();
    const mutation = createMutation({ effect: d.fx });
    const scope = fork();
    const first = allSettled(mutation.mutateAsync, { scope, params: 1 });
    const ordinary = allSettled(mutation.start, { scope, params: 1 });
    const last = allSettled(mutation.mutateAsync, { scope, params: 1 });
    const error = new Error('last');
    d.resolve(1, 'ordinary');
    d.reject(2, error);
    d.resolve(0, 'first');
    await ordinary;
    expect(await last).toEqual({ status: 'fail', value: error });
    expect(await first).toEqual({ status: 'done', value: 'first' });
  });

  it('rejects only the duplicate dropped by TAKE_FIRST', async () => {
    const d = deferredEffect<number, string>();
    const query = createQuery({ effect: d.fx, concurrency: 'TAKE_FIRST' });
    const scope = fork();
    const first = allSettled(query.startAsync, { scope, params: 1 });
    const second = allSettled(query.startAsync, { scope, params: 1 });
    d.resolve(0, 'first');
    expect(await first).toEqual({ status: 'done', value: 'first' });
    expect(await second).toMatchObject({
      status: 'fail',
      value: expect.objectContaining({ message: expect.stringContaining('take-first-busy') }),
    });
  });

  it.each(['cancel', 'reset'] as const)(
    'settles blocked calls on %s without opening the barrier',
    async (action) => {
      const barrier = createBarrier({ active: true });
      const d = deferredEffect<number, string>();
      const query = createQuery({ effect: d.fx, barrier });
      const scope = fork();
      const discarded: unknown[] = [];
      createWatch({ unit: query.aborted, scope, fn: (e) => discarded.push(e) });
      const result = allSettled(query.startAsync, { scope, params: 1 });
      const stop = allSettled(query[action], { scope });
      await Promise.all([result, stop]);
      expect(scope.getState(barrier.$locked)).toBe(true);
      expect(scope.getState(query.$pending)).toBe(false);
      await allSettled(barrier.unlock, { scope });
      expect(await result).toMatchObject({
        status: 'fail',
        value: expect.objectContaining({ message: expect.stringContaining('cancelled') }),
      });
      expect(discarded).toEqual([{ params: 1, reason: 'cancelled' }]);
      expect(d.started).toEqual([]);
    },
  );
});

describe('async execution boundaries', () => {
  it('lets an async caller join an ordinary start by cache key, including an empty key', async () => {
    const d = deferredEffect<number, string>();
    const query = createQuery({
      effect: d.fx,
      concurrency: 'TAKE_EVERY',
      cache: { key: () => '', dedupe: true },
    });
    const scope = fork();
    const plain = allSettled(query.start, { scope, params: 1 });
    const joined = allSettled(query.startAsync, { scope, params: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    d.resolveAll('joined');
    expect(d.started).toEqual([1]);
    expect(await joined).toEqual({ status: 'done', value: 'joined' });
    await plain;
  });

  it('cancels a cached start before it can enter a locked barrier', async () => {
    const barrier = createBarrier({ active: true });
    const query = createQuery({ effect: createEffect((id: number) => id), barrier, cache: true });
    const scope = fork();
    const result = allSettled(query.startAsync, { scope, params: 1 });
    const stop = allSettled(query.cancel, { scope });
    await Promise.all([result, stop]);
    expect(scope.getState(barrier.$locked)).toBe(true);
    expect(await result).toMatchObject({ status: 'fail' });
  });

  it('leaves other waiters on the same barrier in their own scopes', async () => {
    const barrier = createBarrier({ active: true });
    const effect = createEffect((id: number) => id);
    const query = createQuery({ effect, barrier });
    const other = createQuery({ effect, barrier });
    const a = fork();
    const b = fork();
    const first = scopeBind(query.startAsync, { scope: a })(1);
    const second = scopeBind(other.startAsync, { scope: a })(1);
    const separate = scopeBind(query.startAsync, { scope: b })(1);
    scopeBind(query.cancel, { scope: a })();
    await expect(first).rejects.toThrow('cancelled');
    expect(a.getState(other.$pending)).toBe(true);
    expect(b.getState(query.$pending)).toBe(true);
    await allSettled(barrier.unlock, { scope: a });
    await expect(second).resolves.toBe(1);
    expect(b.getState(barrier.$locked)).toBe(true);
    await allSettled(barrier.unlock, { scope: b });
    await expect(separate).resolves.toBe(1);
  });

  it('shares one blocked execution for deduped callers', async () => {
    const barrier = createBarrier({ active: true });
    let calls = 0;
    const query = createQuery({
      effect: createEffect((id: number) => id + ++calls),
      barrier,
      cache: { dedupe: true },
      concurrency: 'TAKE_EVERY',
    });
    const scope = fork();
    const first = allSettled(query.startAsync, { scope, params: 1 });
    const second = allSettled(query.startAsync, { scope, params: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await allSettled(barrier.unlock, { scope });
    expect(calls).toBe(1);
    expect(await second).toEqual(await first);
  });
});

it('does not dedupe a new start into an already superseded run', async () => {
  const d = deferredEffect<string, string>();
  const query = createQuery({ effect: d.fx, cache: { dedupe: true } });
  const scope = fork();
  // Wait for each cache miss so all three transports really overlap.
  const launch = async (params: string) => {
    let signal!: () => void;
    const started = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const stop = createWatch({ unit: d.fx, scope, fn: signal });
    const result = allSettled(query.startAsync, { scope, params });
    await started;
    stop();
    return { result };
  };
  const { result: first } = await launch('a');
  const { result: middle } = await launch('b');
  const { result: last } = await launch('a');
  d.resolveAll('ok');
  expect(d.started).toEqual(['a', 'b', 'a']);
  expect(await last).toEqual({ status: 'done', value: 'ok' });
  expect(await first).toMatchObject({ status: 'fail' });
  expect(await middle).toMatchObject({ status: 'fail' });
});
