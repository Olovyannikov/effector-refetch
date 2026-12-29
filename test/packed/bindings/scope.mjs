import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { Window } from 'happy-dom';

const require = createRequire(import.meta.url);
const browser = new Window();
for (const key of ['window', 'document', 'HTMLElement', 'SVGElement', 'Element'])
  globalThis[key] = browser[key];
after(() => browser.close());

const esm = (id) => import(id);
const cjs = (id) => require(id);

async function mount(framework, load, scope, View) {
  const host = document.createElement('div');
  if (framework === 'react') {
    const { createElement } = await load('react');
    const { createRoot } = await load('react-dom/client');
    const { flushSync } = await load('react-dom');
    const { Provider } = await load('effector-react');
    const root = createRoot(host);
    flushSync(() => root.render(createElement(Provider, { value: scope }, createElement(View))));
    return () => root.unmount();
  }
  if (framework === 'solid') {
    const { createComponent, createRoot } = await load('solid-js');
    const { Provider } = await load('effector-solid');
    return createRoot((dispose) => {
      createComponent(Provider, {
        value: scope,
        get children() {
          return createComponent(View, {});
        },
      });
      return dispose;
    });
  }
  const { createApp } = await load('vue');
  // The root effector-vue ESM entry imports a default export absent in Vue 3.
  const { EffectorScopePlugin } = require('effector-vue');
  const app = createApp({
    setup() {
      View();
      return () => null;
    },
  });
  app.use(EffectorScopePlugin({ scope })).mount(host);
  return () => app.unmount();
}

for (const [mode, load, other] of [
  ['esm', esm, cjs],
  ['cjs', cjs, esm],
]) {
  const { fork, allSettled, scopeBind } = await load('effector');
  const { createQuery } = await load('effector-refetch');
  const server = await other('effector');
  // Capture the root before mount. An async continuation can still see the provider scope.
  const rootState = scopeBind((store) => store.getState(), { safe: true });
  const foreign = await other('effector-refetch');

  for (const framework of ['react', 'solid', 'vue']) {
    const { useQuery, useSuspenseQuery } = await load('effector-refetch/' + framework);
    const name = mode + '-' + framework;

    test(name + ' restores JSON from the other build and refetches only in the client fork', async () => {
      const initial = foreign.createQuery({ name, handler: () => 'server', cache: { staleAfter: 0 } });
      const origin = server.fork();
      await server.allSettled(initial.start, { scope: origin, params: 7 });
      const values = JSON.parse(JSON.stringify(server.serialize(origin)));

      const scope = fork({ values });
      const calls = [];
      const query = createQuery({
        name,
        cache: { staleAfter: 0 },
        handler: (id) => {
          calls.push(id);
          return 'client';
        },
      });
      const seen = [];
      const dispose = await mount(framework, load, scope, () => {
        const { data } = useQuery(query, { refetchOnMount: true });
        // Both subscriptions mount against the same hydrated snapshot.
        useQuery(query, { refetchOnMount: true });
        seen.push(framework === 'solid' ? data() : framework === 'vue' ? data.value : data);
        return null;
      });
      try {
        await allSettled(scope);
        assert.equal(seen[0], 'server');
        assert.deepEqual(calls, [7]);
        assert.equal(scope.getState(query.$data), 'client');
        assert.equal(rootState(query.$data), null);
        assert.equal(origin.getState(initial.$data), 'server');
      } finally {
        dispose();
      }
    });

    for (const hook of [useQuery, useSuspenseQuery].filter(Boolean)) {
      test(
        name + (hook === useQuery ? ' useQuery' : ' Suspense') + ' rejects a foreign runtime before dispatch',
        async () => {
          const scope = fork();
          let calls = 0;
          const query = foreign.createQuery({ handler: () => ++calls });
          let error;
          const dispose = await mount(framework, load, scope, () => {
            try {
              if (hook === useQuery) useQuery(query).start();
              else useSuspenseQuery(query);
            } catch (cause) {
              error = cause;
            }
            return null;
          });
          try {
            await allSettled(scope);
            assert.equal(error?.message, 'Use one Effector runtime');
            assert.equal(calls, 0);
            assert.equal(query.$status.getState(), 'initial');
          } finally {
            dispose();
          }
        },
      );
    }
  }
}
