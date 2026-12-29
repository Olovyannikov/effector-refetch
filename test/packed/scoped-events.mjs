import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { allSettled, createEvent, createStore, fork, scopeBind } =
    mode === 'esm' ? await import('effector') : require('effector');
  const {
    attachToAbortSignal,
    createBarrier,
    createNetworkBarrier,
    createQuery,
    refetchOnReconnect,
    refetchOnWindowFocus,
  } = mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  function pollUntil(limit) {
    const interval = createStore(5);
    const calls = [];
    const query = createQuery({
      refetchInterval: interval,
      handler: async (id) => calls.push(id),
    });
    interval.on(query.finished.done, (ms, { result }) => (result === limit ? 0 : ms));
    const polled = new Promise((resolve) => {
      query.finished.done.watch(({ result }) => {
        if (result === limit) resolve();
      });
    });
    return { query, calls, polled };
  }

  test(`${mode} a scoped poll restores the root after an async refresh`, { timeout: 5000 }, async () => {
    const scope = fork();
    const update = createEvent();
    const count = createStore(0).on(update, (n) => n + 1);
    const { query, calls, polled } = pollUntil(2);
    await allSettled(query.start, { scope, params: 7 });
    await polled;
    await setImmediate();
    // Calling allSettled here would hide the leaked context.
    update();
    assert.deepEqual(calls, [7, 7]);
    assert.equal(scope.getState(count), 0);
    assert.equal(count.getState(), 1);
    assert.equal(query.$data.getState(), null);
  });

  test(`${mode} browser dispatch restores the root after each busy period`, { timeout: 5000 }, async () => {
    const scope = fork();
    const update = createEvent();
    const count = createStore(0).on(update, (n) => n + 1);
    let calls = 0;
    const query = createQuery({ handler: async () => ++calls });
    await allSettled(query.start, { scope });
    globalThis.window = new EventTarget();
    const stop = refetchOnWindowFocus(query, scope);
    const stopIdle = refetchOnReconnect(createQuery({ handler: () => 0 }), scope);
    try {
      for (let i = 1; i <= 2; i++) {
        // The second burst lands after an ignored reconnect settles but
        // before its completion callback gets to run.
        if (i === 2) {
          window.dispatchEvent(new Event('online'));
          await Promise.resolve();
        }
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('focus'));
        await setImmediate();
        // An extra allSettled here would hide a leaked ambient fork.
        update();
        assert.equal(scope.getState(count), 0);
        assert.equal(count.getState(), i);
        assert.equal(scope.getState(query.$data), 1 + 2 * i);
        assert.equal(query.$data.getState(), null);
      }
    } finally {
      stop();
      stopIdle();
      delete globalThis.window;
    }
  });

  test(
    `${mode} external events do not accumulate waits behind a locked query`,
    { timeout: 5000 },
    async () => {
      const scope = fork();
      const waiting = createQuery({ handler: () => 1, barrier: createBarrier({ active: true }) });
      const idle = createQuery({ handler: () => 2 });
      const abort = createEvent();
      const count = createStore(0).on(abort, (n, payload) => (payload === undefined ? n + 1 : -1));
      const pending = allSettled(waiting.start, { scope });
      // White-box test only. Effector exposes no public count of queued allSettled callbacks.
      const queued = () => scope.fxCount.scope.defers.length;
      const browser = new EventTarget();
      globalThis.window = browser;
      const stopFocus = refetchOnWindowFocus(idle, scope);
      const stopReconnect = refetchOnReconnect(idle, scope);
      const network = createNetworkBarrier({ scope });
      try {
        assert.equal(scope.getState(waiting.$pending), true);
        const before = queued();
        assert.equal(before, 1);
        for (let i = 0; i < 10; i++) {
          browser.dispatchEvent(new Event('focus'));
          browser.dispatchEvent(new Event('offline'));
          assert.equal(scope.getState(network.$online), false);
          browser.dispatchEvent(new Event('online'));
          assert.equal(scope.getState(network.$online), true);
          const controller = new AbortController();
          if (i % 2 === 1) controller.abort();
          const bridge = attachToAbortSignal({ signal: controller.signal, target: abort, scope });
          controller.abort();
          bridge.dispose();
        }
        stopFocus();
        stopReconnect();
        network.stop();
        await setImmediate();
        assert.equal(scope.getState(count), 10);
        assert.equal(count.getState(), 0);
        assert.equal(scope.getState(idle.$status), 'initial');
        assert.equal(scope.getState(waiting.$pending), true);
        assert.equal(queued(), before + 1);
        // Timer ticks reuse the existing browser wait while a separate request is blocked.
        const { query, calls, polled } = pollUntil(6);
        scopeBind(query.start, { scope })(7);
        await polled;
        await setImmediate();
        assert.deepEqual(calls, [7, 7, 7, 7, 7, 7]);
        assert.equal(queued(), before + 1);
      } finally {
        stopFocus();
        stopReconnect();
        network.stop();
        delete globalThis.window;
        scopeBind(waiting.cancel, { scope })();
        await pending;
      }
      await setImmediate();
      assert.equal(queued(), 0);
      assert.equal(count.getState(), 0);
    },
  );
}
