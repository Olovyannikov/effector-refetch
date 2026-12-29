import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { allSettled, fork } = mode === 'esm' ? await import('effector') : require('effector');
  const { createQuery, ValidationError } =
    mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  test(
    `${mode} releases a run when the validator throws an unprintable value`,
    { timeout: 5000 },
    async () => {
      const cause = Object.create(null);
      const read = createQuery({
        handler: () => 42,
        validate: () => {
          throw cause;
        },
      });
      const scope = fork();
      const result = await allSettled(read.startAsync, { scope });
      assert.equal(result.status, 'fail');
      assert.ok(result.value instanceof ValidationError);
      assert.equal(result.value.cause, cause);
      assert.equal(result.value.value, 42);
      assert.equal(scope.getState(read.$inFlight), 0);
      assert.equal(scope.getState(read.$error), result.value);
    },
  );
}
