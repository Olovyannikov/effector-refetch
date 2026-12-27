import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { createEvent, fork, scopeBind } = mode === 'esm' ? await import('effector') : require('effector');
  const { createContract, createQuery, ValidationError } =
    mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  for (const [kind, parse] of [
    ['sync', (raw) => Number(raw)],
    ['async', async (raw) => Number(raw)],
  ]) {
    test(`${mode} cache.write settles in its fork after ${kind} parse`, { timeout: 5000 }, async () => {
      const query = createQuery({
        handler: (id) => String(id),
        contract: createContract({ parse }),
        validate: ({ result }) => Number.isInteger(result) && result > 0,
        cache: true,
      });
      const scope = fork();
      const other = fork();
      const write = scopeBind(query.cache.write, { scope });
      const read = scopeBind(query.cache.read, { scope });

      await write({ params: 3, value: '42' });
      await assert.rejects(write({ params: 3, value: '-1' }), ValidationError);
      assert.equal((await read(3)).value, '42');
      assert.equal(await scopeBind(query.cache.read, { scope: other })(3), null);
      assert.equal(await query.cache.read(3), null);
      assert.equal(scope.getState(query.$data), null);
    });
  }

  test(`${mode} purge invalidates only the pending write in its own fork`, { timeout: 5000 }, async () => {
    const purge = createEvent();
    let resume;
    const gate = new Promise((resolve) => {
      resume = resolve;
    });
    const query = createQuery({
      handler: () => '0',
      contract: createContract({
        parse: async (raw) => {
          await gate;
          return Number(raw);
        },
      }),
      cache: { purge },
    });
    const a = fork();
    const b = fork();
    const first = scopeBind(query.cache.write, { scope: a })({ params: 1, value: '10' });
    const second = scopeBind(query.cache.write, { scope: b })({ params: 1, value: '20' });
    scopeBind(purge, { scope: a })();
    resume();

    await Promise.all([assert.rejects(first, /Cache write invalidated/), second]);
    assert.equal(await scopeBind(query.cache.read, { scope: a })(1), null);
    assert.equal((await scopeBind(query.cache.read, { scope: b })(1)).value, '20');
  });
}
