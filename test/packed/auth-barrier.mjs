import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const { createEffect, createEvent, createStore, fork, scopeBind } =
    mode === 'esm' ? await import('effector') : require('effector');
  const { createBarrier, createQuery } =
    mode === 'esm' ? await import('effector-refetch') : require('effector-refetch');

  test(`${mode} sign-in releases only the requests in its own fork`, { timeout: 5000 }, async () => {
    const authorized = createEvent();
    const loggedOut = createEvent();
    const $unauthorized = createStore(true)
      .on(authorized, () => false)
      .reset(loggedOut);
    const barrier = createBarrier({ active: $unauthorized });
    const calls = [];
    const effect = createEffect((id) => {
      calls.push(id);
      return id;
    });
    const profile = createQuery({ effect, barrier });
    const first = fork();
    const second = fork();
    const a = scopeBind(profile.startAsync, { scope: first })('a');
    const b = scopeBind(profile.startAsync, { scope: second })('b');

    assert.deepEqual(calls, []);
    scopeBind(authorized, { scope: second })();
    assert.equal(await b, 'b');
    assert.deepEqual(calls, ['b']);
    assert.equal(first.getState(profile.$pending), true);
    assert.equal(first.getState(barrier.$locked), true);

    scopeBind(loggedOut, { scope: second })();
    scopeBind(authorized, { scope: first })();
    assert.equal(await a, 'a');
    assert.deepEqual(calls, ['b', 'a']);
    assert.equal(first.getState(barrier.$locked), false);
    assert.equal(second.getState(barrier.$locked), true);
  });
}
