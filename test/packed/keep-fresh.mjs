import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const esm = mode === 'esm';
  const { allSettled, createEvent, fork } = esm ? await import('effector') : require('effector');
  const { createQuery, keepFresh } = esm ? await import('effector-refetch') : require('effector-refetch');
  const foreign = esm ? require('effector-refetch') : await import('effector-refetch');

  test(mode + ' rejects a foreign keepFresh helper before trigger setup', async () => {
    const calls = [];
    const query = createQuery({ handler: (id) => calls.push(id) });
    const fired = createEvent();
    const setup = createEvent();
    const teardown = createEvent();
    let setups = 0;
    setup.watch(() => setups++);
    const trigger = { '@@trigger': () => ({ fired, setup, teardown }) };

    assert.throws(() => foreign.keepFresh(query, { triggers: [trigger] }), /Use one Effector runtime/);
    assert.equal(setups, 0);
    keepFresh(query, { triggers: [trigger] });
    assert.equal(setups, 1);
    const scope = fork();
    await allSettled(query.start, { scope, params: 7 });
    await allSettled(fired, { scope });
    assert.deepEqual(calls, [7, 7]);
    assert.equal(scope.getState(query.$data), 2);
    assert.equal(query.$data.getState(), null);
  });

  test(mode + ' browser helpers remain inert outside the browser', () => {
    const query = createQuery({ handler: String });
    foreign.refetchOnWindowFocus(query)();
    foreign.refetchOnReconnect(query)();
  });
}
