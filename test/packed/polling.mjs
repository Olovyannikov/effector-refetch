import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { allSettled, createEvent, createStore, fork } =
    mode === 'esm' ? await import('effector') : require('effector');
  const { createQuery } = mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  test(`${mode} polling only passes supported intervals to the host timer`, async (t) => {
    const change = createEvent();
    const interval = createStore(30 * 86_400_000).on(change, (_, value) => value);
    const query = createQuery({ handler: (id) => id, refetchInterval: interval });
    const scope = fork();
    const timer = t.mock.method(globalThis, 'setTimeout', () => ({}));
    const clear = t.mock.method(globalThis, 'clearTimeout', () => {});

    await allSettled(query.start, { scope, params: 7 });
    assert.equal(scope.getState(query.$data), 7);
    assert.equal(timer.mock.callCount(), 0);

    await allSettled(change, { scope, params: 2_147_483_647 });
    assert.equal(timer.mock.callCount(), 1);
    assert.equal(timer.mock.calls[0].arguments[1], 2_147_483_647);

    await allSettled(change, { scope, params: Infinity });
    assert.equal(timer.mock.callCount(), 1);
    assert.equal(clear.mock.callCount(), 1);
    assert.equal(clear.mock.calls[0].arguments[0], timer.mock.calls[0].result);
  });
}
