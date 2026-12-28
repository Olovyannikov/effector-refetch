import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { allSettled, fork } = mode === 'esm' ? await import('effector') : require('effector');
  const { $queryServer, createNetworkBarrier, createQuery } =
    mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  test(`${mode} server queries do not wait for a browser online event`, { timeout: 5000 }, async () => {
    const scope = fork({ values: [[$queryServer, true]] });
    const barrier = createNetworkBarrier({ scope });
    const query = createQuery({ handler: () => 42, barrier, refetchInterval: 1000 });
    try {
      assert.equal(scope.getState(barrier.$online), true);
      await allSettled(query.start, { scope });
      assert.equal(scope.getState(query.$data), 42);
    } finally {
      barrier.stop();
    }
  });
}
