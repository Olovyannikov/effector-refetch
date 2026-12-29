import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { allSettled, fork } = mode === 'esm' ? await import('effector') : require('effector');
  const { createQuery, createRequestFx, isHttpError } =
    mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  test(`${mode} keeps a 404 terminal when the client cannot read the body`, async () => {
    const raw = {
      response: {
        status: 404,
        get data() {
          throw new Error('unreadable');
        },
      },
    };
    let attempts = 0;
    const effect = createRequestFx(() => {
      attempts++;
      throw raw;
    });
    const read = createQuery({ effect, retry: 1 });
    const scope = fork();
    await allSettled(read.start, { scope });
    const error = scope.getState(read.$error);
    assert.equal(attempts, 1);
    assert.ok(isHttpError(error, 404));
    assert.equal(error.cause, raw);
  });
}
