import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, version } from 'react';
import { renderToString } from 'react-dom/server';

const require = createRequire(import.meta.url);
for (const mode of ['esm', 'cjs']) {
  const load = (name) => (mode === 'esm' ? import(name) : require(name));
  for (const initialIsOpen of [false, true]) {
    test(`${mode} React ${version} renders the ${initialIsOpen ? 'open' : 'closed'} devtools panel`, async () => {
      const { allSettled, fork } = await load('effector');
      const { Provider } = await load('effector-react');
      const { createQuery } = await load('effector-refetch');
      const { EffectorQueryDevtools } = await load('effector-refetch/devtools');
      const scope = fork();
      const user = createQuery({ handler: (id) => ({ name: 'user-' + id }) });
      await allSettled(user.start, { scope, params: 7 });
      const html = renderToString(
        createElement(
          Provider,
          { value: scope },
          createElement(EffectorQueryDevtools, { queries: { user }, initialIsOpen }),
        ),
      );
      assert.match(html, initialIsOpen ? /user-7/ : /eq-devtools-toggle/);
    });
  }
}
