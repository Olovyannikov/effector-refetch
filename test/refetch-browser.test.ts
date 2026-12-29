// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { allSettled, createEffect, createStore, fork } from 'effector';
import { createBarrier, createQuery, refetchOnReconnect, refetchOnWindowFocus } from '../src';
import { deferredEffect } from './support/harness';

describe('refetchOnWindowFocus / refetchOnReconnect', () => {
  const teardowns: Array<() => void> = [];
  afterEach(() => {
    teardowns.splice(0).forEach((t) => t());
  });

  it.each([
    ['focus', refetchOnWindowFocus],
    ['online', refetchOnReconnect],
  ] as const)('shares %s subscriptions until the last listener leaves', async (event, listen) => {
    const calls: number[] = [];
    const query = createQuery({ handler: (id: number) => calls.push(id) });
    await query.startAsync(7);
    const first = listen(query);
    const second = listen(query);
    teardowns.push(first, second);

    window.dispatchEvent(new Event(event));
    expect(calls).toEqual([7, 7]);
    first();
    first();
    window.dispatchEvent(new Event(event));
    expect(calls).toEqual([7, 7, 7]);

    second();
    window.dispatchEvent(new Event(event));
    expect(calls).toEqual([7, 7, 7]);
    const third = listen(query);
    teardowns.push(third);
    second();
    window.dispatchEvent(new Event(event));
    expect(calls).toEqual([7, 7, 7, 7]);
  });

  it('keeps every accepted focus refresh behind a barrier after unsubscribe', async () => {
    const calls: number[] = [];
    const barrier = createBarrier();
    const query = createQuery({
      handler: (id: number) => calls.push(id),
      barrier,
      concurrency: 'TAKE_EVERY',
    });
    const scope = fork();
    await allSettled(query.start, { scope, params: 7 });
    await allSettled(barrier.lock, { scope });
    const stop = refetchOnWindowFocus(query, scope);
    teardowns.push(stop);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    stop();
    window.dispatchEvent(new Event('focus'));
    expect(scope.getState(query.$inFlight)).toBe(2);
    expect(calls).toEqual([7]);
    await allSettled(barrier.unlock, { scope });
    expect(calls).toEqual([7, 7, 7]);
    expect(scope.getState(query.$inFlight)).toBe(0);
  });

  it('keeps queries, events and forks independent and reads the current enabled state', async () => {
    const calls: number[] = [];
    const $enabled = createStore(true);
    const handler = (id: number) => calls.push(id);
    const query = createQuery({ handler, enabled: $enabled });
    const another = createQuery({ handler });
    const a = fork();
    const b = fork();
    const stop = refetchOnWindowFocus(query, a);
    teardowns.push(
      stop,
      refetchOnWindowFocus(query, a),
      refetchOnWindowFocus(query, b),
      refetchOnReconnect(query, a),
      refetchOnWindowFocus(another, a),
    );
    window.dispatchEvent(new Event('focus'));
    expect(calls).toEqual([]);

    await allSettled(query.start, { scope: a, params: 1 });
    await allSettled(query.start, { scope: b, params: 2 });
    await allSettled(another.start, { scope: a, params: 3 });
    window.dispatchEvent(new Event('focus'));
    await Promise.all([allSettled(a), allSettled(b)]);
    expect(calls).toEqual([1, 2, 3, 1, 2, 3]);

    stop();
    await allSettled($enabled, { scope: b, params: false });
    await allSettled(query.start, { scope: a, params: 4 });
    window.dispatchEvent(new Event('online'));
    await allSettled(a);
    window.dispatchEvent(new Event('focus'));
    await Promise.all([allSettled(a), allSettled(b)]);
    expect(calls.slice(6)).toEqual([4, 4, 4, 3]);
    expect(a.getState(query.$params)).toBe(4);
    expect(b.getState(query.$params)).toBe(2);
  });

  it('removes the last listener without cancelling an active refresh or later manual launches', async () => {
    const gate = deferredEffect<number, string>();
    const query = createQuery({ effect: gate.fx });
    const scope = fork();
    const load = allSettled(query.start, { scope, params: 1 });
    gate.resolve(0, 'first');
    await load;
    const stop = refetchOnReconnect(query, scope);
    teardowns.push(stop);
    window.dispatchEvent(new Event('online'));
    stop();
    window.dispatchEvent(new Event('online'));
    expect(gate.started).toEqual([1, 1]);
    gate.resolve(1, 'updated');
    await allSettled(scope);
    expect(scope.getState(query.$data)).toBe('updated');

    const manual = allSettled(query.refetch, { scope, params: 2 });
    gate.resolve(2, 'manual');
    await manual;
    expect(scope.getState(query.$data)).toBe('manual');
  });

  it('does not count a server registration as a browser subscriber', async () => {
    const calls: number[] = [];
    const query = createQuery({ handler: (id: number) => calls.push(id) });
    await query.startAsync(7);
    vi.stubGlobal('window', undefined);
    try {
      teardowns.push(refetchOnWindowFocus(query));
    } finally {
      vi.unstubAllGlobals();
    }
    const stop = refetchOnWindowFocus(query);
    teardowns.push(stop);
    window.dispatchEvent(new Event('focus'));
    stop();
    window.dispatchEvent(new Event('focus'));
    expect(calls).toEqual([7, 7]);
  });

  it('refetches on window focus once the query has run', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return id;
    });
    const query = createQuery({ effect: fx });
    teardowns.push(refetchOnWindowFocus(query));

    // before any run, focus does nothing
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(calls).toBe(0);

    query.start(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);

    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
  });

  it('refetches a query without params (void) on focus', async () => {
    let calls = 0;
    const fx = createEffect(async () => ++calls);
    const query = createQuery({ effect: fx });
    teardowns.push(refetchOnWindowFocus(query));

    query.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);

    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
  });

  it('refetches when coming back online', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return id;
    });
    const query = createQuery({ effect: fx });
    teardowns.push(refetchOnReconnect(query));

    query.start(5);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);

    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
  });

  it('fires the refetch into the provided scope (fork-correct)', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return id;
    });
    const query = createQuery({ effect: fx });
    const scope = fork();
    teardowns.push(refetchOnWindowFocus(query, scope));

    // run the query in the scope (never globally)
    await allSettled(query.start, { scope, params: 7 });
    expect(calls).toBe(1);
    expect(scope.getState(query.$params)).toBe(7);

    // focus fires the trigger into the scope -> refetch with the scoped last params
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
    expect(scope.getState(query.$status)).toBe('done');
    expect(query.$status.getState()).toBe('initial'); // global store untouched
  });

  it('reuses one graph for both event types across subscriptions', () => {
    const query = createQuery({ effect: createEffect(async (id: number) => id) });
    // the wiring is created lazily on the first subscribe — measure after one full cycle
    refetchOnWindowFocus(query)();
    const links = () =>
      (query.$state as unknown as { graphite: { family: { links: unknown[] } } }).graphite.family.links
        .length;
    const before = links();
    for (let i = 0; i < 5; i++) {
      refetchOnWindowFocus(query)();
      refetchOnReconnect(query)();
    }
    expect(links()).toBe(before);
  });

  it('refetches exactly once after unsubscribe/resubscribe cycles', async () => {
    let calls = 0;
    const query = createQuery({
      effect: createEffect(async (id: number) => {
        calls++;
        return id;
      }),
    });
    for (let i = 0; i < 3; i++) refetchOnWindowFocus(query)(); // subscribe + immediately unsubscribe
    teardowns.push(refetchOnWindowFocus(query));

    query.start(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);

    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2); // one active listener -> one refetch
  });

  it('unsubscribe stops listening', async () => {
    let calls = 0;
    const query = createQuery({
      effect: createEffect(async (id: number) => {
        calls++;
        return id;
      }),
    });
    const stop = refetchOnWindowFocus(query);
    query.start(1);
    await new Promise((r) => setTimeout(r, 0));
    stop();
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
  });
});
