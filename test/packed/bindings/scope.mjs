import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window } from 'happy-dom';

const require = createRequire(import.meta.url);
const browser = new Window();
for (const key of ['window', 'document', 'HTMLElement', 'SVGElement', 'Element'])
  globalThis[key] = browser[key];
after(() => browser.close());

const esm = (id) => import(id);
const cjs = (id) => require(id);

async function mountReact(load, scope, child) {
  const { createElement } = await load('react');
  const { createRoot } = await load('react-dom/client');
  const { flushSync } = await load('react-dom');
  const { Provider } = await load('effector-react');
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(scope ? createElement(Provider, { value: scope }, child) : child));
  return { host, dispose: () => root.unmount() };
}

async function mount(framework, load, scope, View) {
  if (framework === 'react') {
    const { createElement } = await load('react');
    return (await mountReact(load, scope, createElement(View))).dispose;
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
  const host = document.createElement('div');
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
  const { inspect } = await load('effector/inspect');
  const { createQuery, createBarrier, refetchOnWindowFocus, refetchOnReconnect } =
    await load('effector-refetch');
  const server = await other('effector');
  const foreign = await other('effector-refetch');

  for (const [event, listen] of [
    ['focus', refetchOnWindowFocus],
    ['online', refetchOnReconnect],
  ]) {
    test(
      mode + ' rejects a foreign ' + event + ' subscription before registering or reusing a listener',
      async (t) => {
        const calls = [];
        const query = foreign.createQuery({ handler: (id) => calls.push(id) });
        const scope = server.fork();
        await server.allSettled(query.start, { scope, params: 7 });
        const add = t.mock.method(browser, 'addEventListener');
        const subscribe = () => {
          const stop = listen(query, scope);
          t.after(stop);
        };
        assert.throws(subscribe, /Use one Effector runtime/);
        assert.equal(add.mock.callCount(), 0);

        const local = event === 'focus' ? foreign.refetchOnWindowFocus : foreign.refetchOnReconnect;
        const stop = local(query, scope);
        t.after(stop);
        assert.throws(subscribe, /Use one Effector runtime/);
        assert.equal(add.mock.callCount(), 1);
        browser.dispatchEvent(new browser.Event(event));
        await server.allSettled(scope);
        stop();
        browser.dispatchEvent(new browser.Event(event));
        await server.allSettled(scope);
        assert.deepEqual(calls, [7, 7]);
        assert.equal(scope.getState(query.$data), 2);
        assert.equal(query.$data.getState(), null);
      },
    );

    test(mode + ' shares ' + event + ' subscriptions in each fork', async () => {
      const calls = [];
      const query = createQuery({ handler: (id) => calls.push(id) });
      const a = fork();
      const b = fork();
      await allSettled(query.start, { scope: a, params: 7 });
      await allSettled(query.start, { scope: b, params: 8 });
      const first = listen(query, a);
      const second = listen(query, a);
      const other = listen(query, b);
      const dispatch = async () => {
        browser.dispatchEvent(new browser.Event(event));
        await Promise.all([allSettled(a), allSettled(b)]);
      };
      try {
        await dispatch();
        assert.deepEqual(calls, [7, 8, 7, 8]);
        first();
        first();
        other();
        await dispatch();
        assert.deepEqual(calls, [7, 8, 7, 8, 7]);
        second();
        await dispatch();
        assert.deepEqual(calls, [7, 8, 7, 8, 7]);
      } finally {
        first();
        second();
        other();
      }
    });
  }

  test(mode + ' Suspense restores root dispatch after an automatic load', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { createStore, createEvent } = await load('effector');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const scope = fork();
    const update = createEvent();
    const count = createStore(0).on(update, (n) => n + 1);
    const ready = Promise.withResolvers();
    const query = createQuery({ handler: async (id) => id });
    function View() {
      const value = useSuspenseQuery(query, 7);
      useEffect(() => ready.resolve(value), [value]);
      return String(value);
    }
    const { dispose } = await mountReact(
      load,
      scope,
      createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
    );
    try {
      assert.equal(await ready.promise, 7);
      await setImmediate();
      update();
      assert.equal(scope.getState(query.$data), 7);
      assert.equal(scope.getState(count), 0);
      assert.equal(count.getState(), 1);
      assert.equal(query.$data.getState(), null);
    } finally {
      dispose();
    }
  });

  test(mode + ' Suspense shares the browser wait in a busy fork', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const scope = fork();
    const waiting = createQuery({ barrier: createBarrier({ active: true }), handler: () => 1 });
    const pending = allSettled(waiting.start, { scope });
    const stop = refetchOnWindowFocus(createQuery({ handler: () => 0 }), scope);
    const query = createQuery({ handler: async (id) => id });
    const ready = [Promise.withResolvers(), Promise.withResolvers()];
    function View({ id }) {
      const value = useSuspenseQuery(query, id);
      useEffect(() => ready[id].resolve(value), [id, value]);
      return String(value);
    }
    // Only the test reads Effector's private count of allSettled callbacks.
    const queued = () => scope.fxCount.scope.defers.length;
    const before = queued();
    const row = (id) => createElement(Suspense, { fallback: 'waiting' }, createElement(View, { id }));
    const { dispose } = await mountReact(load, scope, createElement('div', null, row(0), row(1)));
    try {
      assert.deepEqual(await Promise.all(ready.map((r) => r.promise)), [0, 1]);
      assert.equal(scope.getState(waiting.$pending), true);
      assert.equal(queued(), before + 1);
      window.dispatchEvent(new browser.Event('focus'));
      assert.equal(queued(), before + 1);
    } finally {
      dispose();
      stop();
      scopeBind(waiting.cancel, { scope })();
      await pending;
    }
    await setImmediate();
    assert.equal(queued(), 0);
  });

  for (const gate of ['lock', 'disable']) {
    test(
      mode + ' Suspense rechecks a layout-effect ' + gate + ' before starting',
      { timeout: 5000 },
      async () => {
        const { createElement, Suspense, useLayoutEffect, useEffect } = await load('react');
        const { createStore, createEvent, createEffect } = await load('effector');
        const { useSuspenseQuery } = await load('effector-refetch/react');
        const scope = fork();
        const barrier = createBarrier();
        const toggle = createEvent();
        const locale = createEvent();
        const calls = [];
        const starts = [];
        const query = createQuery({
          barrier,
          enabled: createStore(true).on(toggle, (_, v) => v),
          source: createStore('en').on(locale, (_, v) => v),
          mapParams: (id, lang) => lang + '/' + id,
          effect: createEffect(async (key) => {
            calls.push(key);
            return key;
          }),
        });
        query.started.watch(({ params }) => starts.push(params));
        const first = Promise.withResolvers();
        const second = Promise.withResolvers();
        function Parent() {
          useLayoutEffect(() => {
            if (gate === 'lock') scopeBind(barrier.lock, { scope })();
            else scopeBind(toggle, { scope })(false);
          }, []);
          return createElement(Suspense, { fallback: 'waiting' }, createElement(View));
        }
        function View() {
          const value = useSuspenseQuery(query, 7);
          useEffect(() => {
            if (value === 'ru/7') first.resolve();
            else second.resolve();
          }, [value]);
          return value;
        }
        const { host, dispose } = await mountReact(load, scope, createElement(Parent));
        try {
          await setImmediate();
          assert.deepEqual(starts, []);
          assert.equal(scope.getState(query.$inFlight), 0);
          scopeBind(locale, { scope })('ru');
          await setImmediate();
          assert.equal(host.textContent, 'waiting');
          assert.deepEqual(calls, []);
          if (gate === 'lock') await allSettled(barrier.unlock, { scope });
          else await allSettled(toggle, { scope, params: true });
          await first.promise;
          assert.equal(host.textContent, 'ru/7');
          await allSettled(locale, { scope, params: 'en' });
          await second.promise;
          assert.equal(host.textContent, 'en/7');
          assert.deepEqual(starts, [7, 7]);
          assert.deepEqual(calls, ['ru/7', 'en/7']);
          assert.equal(query.$data.getState(), null);
        } finally {
          dispose();
          scopeBind(barrier.unlock, { scope })();
        }
      },
    );
  }

  for (const gate of ['locked', 'disabled']) {
    test(mode + ' root Suspense ignores fork updates while ' + gate, { timeout: 5000 }, async () => {
      const { createElement, Suspense, useEffect } = await load('react');
      const { createEvent, createStore } = await load('effector');
      const { useSuspenseQuery } = await load('effector-refetch/react');
      const barrier = createBarrier({ active: gate === 'locked' });
      const enable = createEvent();
      const locale = createStore('en');
      const calls = [];
      const query = createQuery({
        barrier,
        enabled: createStore(gate === 'locked').on(enable, () => true),
        source: locale,
        mapParams: (id, lang) => lang + '/' + id,
        handler: (key) => {
          calls.push(key);
          return key;
        },
      });
      const scope = fork();
      const { promise: committed, resolve } = Promise.withResolvers();
      let renders = 0;
      function View() {
        renders++;
        const name = useSuspenseQuery(query, 7);
        useEffect(() => resolve(name), [name]);
        return name;
      }
      const { host, dispose } = await mountReact(
        load,
        undefined,
        createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
      );
      try {
        // Let React finish any speculative renders before counting retries.
        await setImmediate();
        await setImmediate();
        const before = renders;
        await allSettled(query.reset, { scope });
        await allSettled(locale, { scope, params: 'fr' });
        await allSettled(enable, { scope });
        await allSettled(barrier.unlock, { scope });
        await setImmediate();
        await setImmediate();
        const after = renders;
        assert.equal(host.textContent, 'waiting');
        assert.deepEqual(calls, []);
        if (gate === 'locked') barrier.unlock();
        else enable();
        assert.equal(await committed, 'en/7');
        assert.deepEqual(calls, ['en/7']);
        assert.equal(after, before);
      } finally {
        dispose();
      }
    });
  }

  test(mode + ' Suspense waits for the barrier in its own fork', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const barrier = createBarrier({ active: true });
    const calls = [];
    const query = createQuery({
      barrier,
      handler: (id) => {
        calls.push(id);
        return 'Ada';
      },
    });
    const scope = fork();
    const other = fork();
    const { promise: committed, resolve } = Promise.withResolvers();
    function View() {
      const name = useSuspenseQuery(query, 7);
      useEffect(() => resolve(name), [name]);
      return name;
    }
    const { host, dispose } = await mountReact(
      load,
      scope,
      createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
    );
    try {
      assert.equal(host.textContent, 'waiting');
      await allSettled(barrier.unlock, { scope: other });
      await setImmediate();
      assert.deepEqual(calls, []);
      assert.equal(scope.getState(query.$status), 'initial');
      assert.equal(host.textContent, 'waiting');
      await allSettled(barrier.unlock, { scope });
      assert.equal(await committed, 'Ada');
      assert.equal(host.textContent, 'Ada');
      assert.deepEqual(calls, [7]);
      assert.equal(scope.getState(query.$data), 'Ada');
      assert.equal(other.getState(query.$data), null);
    } finally {
      dispose();
    }
  });

  for (const manual of [true, false]) {
    test(
      mode + ' Suspense wakes on the first overlapping result, manual=' + manual,
      { timeout: 5000 },
      async () => {
        const { createElement, Suspense, useEffect } = await load('react');
        const { useSuspenseQuery } = await load('effector-refetch/react');
        const scope = fork();
        const slow = Promise.withResolvers();
        const shown = Promise.withResolvers();
        const calls = [];
        const query = createQuery({
          concurrency: 'TAKE_EVERY',
          handler: (id) => {
            calls.push(id);
            return calls.length === 1 ? slow.promise : 'fast';
          },
        });
        function View() {
          const value = useSuspenseQuery(query, 7);
          useEffect(() => shown.resolve(value), [value]);
          return value;
        }
        const pending = manual ? allSettled(query.startAsync, { scope, params: 7 }) : undefined;
        const { host, dispose } = await mountReact(
          load,
          scope,
          createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
        );
        try {
          await setImmediate();
          assert.equal(host.textContent, 'waiting');
          scopeBind(query.refresh, { scope })(7);
          assert.equal(await shown.promise, 'fast');
          assert.equal(scope.getState(query.$inFlight), 1);
          assert.equal(host.textContent, 'fast');
          slow.resolve('late');
          if (manual) assert.deepEqual(await pending, { status: 'done', value: 'late' });
          await allSettled(scope);
          await setImmediate();
          assert.equal(host.textContent, 'late');
          assert.deepEqual(calls, [7, 7]);
        } finally {
          slow.resolve('late');
          await pending;
          dispose();
        }
      },
    );
  }

  for (const timing of ['pending', 'complete']) {
    test(mode + ' Suspense remount with a ' + timing + ' retry', { timeout: 5000 }, async () => {
      const { Component, createElement, Suspense, useEffect } = await load('react');
      const { useSuspenseQuery } = await load('effector-refetch/react');
      const scope = fork();
      const gates = Array.from({ length: 3 }, () => Promise.withResolvers());
      const caught = Promise.withResolvers();
      const shown = Promise.withResolvers();
      const calls = [];
      const query = createQuery({
        concurrency: 'TAKE_EVERY',
        handler: (id) => gates[calls.push(id) - 1].promise,
      });
      class Boundary extends Component {
        static getDerivedStateFromError(error) {
          return { error };
        }
        componentDidCatch(error) {
          caught.resolve(error.message);
        }
        render() {
          return this.state?.error?.message ?? this.props.children;
        }
      }
      function View() {
        const value = useSuspenseQuery(query, 7);
        useEffect(() => shown.resolve(value), [value]);
        return value;
      }
      const visit = () =>
        mountReact(
          load,
          scope,
          createElement(
            Boundary,
            null,
            createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
          ),
        );
      const first = allSettled(query.startAsync, { scope, params: 7 });
      const refresh = scopeBind(query.refresh, { scope });
      let ui = await visit();
      try {
        refresh(7);
        gates[1].reject(new Error('offline'));
        assert.equal(await caught.promise, 'offline');
        ui.dispose();
        refresh(7);
        if (timing === 'complete') {
          gates[2].resolve('new');
          await setImmediate();
        }
        ui = await visit();
        assert.equal(ui.host.textContent, timing === 'pending' ? 'waiting' : 'new');
        if (timing === 'pending') gates[2].resolve('new');
        assert.equal(await shown.promise, 'new');
        assert.equal(scope.getState(query.$inFlight), 1);
        gates[0].resolve('late');
        assert.deepEqual(await first, { status: 'done', value: 'late' });
        await setImmediate();
        assert.equal(ui.host.textContent, 'late');
        assert.deepEqual(calls, [7, 7, 7]);
      } finally {
        gates.forEach((gate) => gate.resolve('cleanup'));
        await first;
        ui.dispose();
      }
    });
  }

  for (const timing of ['before', 'after']) {
    test(mode + ' Suspense reset ' + timing + ' unmount releases only its own observer', async () => {
      const { createElement, StrictMode, Suspense } = await load('react');
      const { useSuspenseQuery } = await load('effector-refetch/react');
      const query = createQuery({ handler: (id) => 'user-' + id });
      const count = () => query.__.suspense.$snapshot.updates.graphite.next.length;
      const before = count();
      const scope = fork();
      const other = fork();
      const blocked = Promise.withResolvers();
      function View() {
        useSuspenseQuery(query, 1);
        throw blocked.promise;
      }
      const mount = (target) =>
        mountReact(
          load,
          target,
          createElement(
            StrictMode,
            null,
            createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
          ),
        );
      await allSettled(query.start, { scope: other, params: 1 });
      const sibling = await mount(other);
      try {
        for (let i = 0; i < 3; i++) {
          await allSettled(query.start, { scope, params: 1 });
          const ui = await mount(scope);
          try {
            assert.equal(ui.host.textContent, 'waiting');
            assert.equal(count(), before + 2);
            if (timing === 'before') scopeBind(query.reset, { scope })();
          } finally {
            ui.dispose();
          }
          if (timing === 'after') scopeBind(query.reset, { scope })();
          assert.equal(count(), before + 1);
          assert.equal(other.getState(query.$data), 'user-1');
        }
      } finally {
        sibling.dispose();
        scopeBind(query.reset, { scope: other })();
      }
      assert.equal(count(), before);
    });
  }

  for (const timing of ['overlap', 'refresh', 'unmount', 'temporary mount']) {
    test(
      mode + ' Suspense retains a shared result before commit during ' + timing,
      { timeout: 5000 },
      async () => {
        const { createElement, Suspense, useEffect } = await load('react');
        const { useSuspenseQuery } = await load('effector-refetch/react');
        const { createEvent, createStore } = await load('effector');
        const update = createEvent();
        const count = createStore(0).on(update, (n) => n + 1);
        const scope = fork();
        const sibling = Promise.withResolvers();
        const shown = Promise.withResolvers();
        const old = Promise.withResolvers();
        const fresh = Promise.withResolvers();
        const second = Promise.withResolvers();
        const calls = [];
        const query = createQuery({
          concurrency: 'TAKE_EVERY',
          handler: (id) => {
            calls.push(id);
            if (id === 2) {
              sibling.resolve();
              return second.promise;
            }
            return calls.length === 1 ? old.promise : fresh.promise;
          },
        });
        function View() {
          const first = useSuspenseQuery(query, 1);
          const next = useSuspenseQuery(query, 2);
          useEffect(() => shown.resolve([first, next]), [first, next]);
          return first + '/' + next;
        }
        const pending = allSettled(query.startAsync, { scope, params: 1 });
        function First() {
          return useSuspenseQuery(query, 1);
        }
        let firstReader;
        if (timing === 'unmount' || timing === 'temporary mount') {
          old.resolve('old');
          await pending;
          if (timing === 'unmount') firstReader = await mountReact(load, scope, createElement(First));
        }
        const refresh = scopeBind(query.refresh, { scope });
        const { host, dispose } = await mountReact(
          load,
          scope,
          createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
        );
        try {
          if (timing === 'overlap') refresh(1);
          old.resolve('old');
          await sibling.promise;
          if (firstReader || timing === 'temporary mount') {
            // Let React finish rendering the suspended tree before the other root leaves.
            await setImmediate();
            await setImmediate();
            firstReader ??= await mountReact(load, scope, createElement(First));
            assert.equal(firstReader.host.textContent, 'old');
            firstReader.dispose();
          }
          if (timing !== 'overlap') refresh(1);
          fresh.resolve('new');
          await setImmediate();
          assert.equal(scope.getState(query.$data), 'new');
          assert.equal(host.textContent, 'waiting');
          second.resolve('Bob');
          assert.deepEqual(await shown.promise, ['new', 'Bob']);
          assert.deepEqual(await pending, { status: 'done', value: 'old' });
          assert.deepEqual(calls, timing === 'overlap' ? [1, 1, 2] : [1, 2, 1]);
          await setImmediate();
          update();
          assert.equal(scope.getState(count), 0);
          assert.equal(count.getState(), 1);
          assert.equal(query.$data.getState(), null);
        } finally {
          old.resolve('old');
          fresh.resolve('new');
          second.resolve('Bob');
          await pending;
          dispose();
        }
      },
    );
  }

  for (const [timing, outcome] of [
    ['stays', 'sibling success'],
    ['leaves early', 'sibling success'],
    ['stays', 'sibling failure'],
    ['leaves early', 'sibling failure'],
  ]) {
    test(
      mode + ' Suspense cleanup on ' + outcome + ' when the first reader ' + timing,
      { timeout: 5000 },
      async () => {
        const { Component, createElement, StrictMode, Suspense, useEffect, useState } = await load('react');
        const { useSuspenseQuery } = await load('effector-refetch/react');
        const scope = fork();
        const fails = outcome === 'sibling failure';
        const started = Promise.withResolvers();
        const slow = Promise.withResolvers();
        const ready = [Promise.withResolvers(), Promise.withResolvers()];
        const calls = [];
        const query = createQuery({
          concurrency: 'TAKE_EVERY',
          handler: (id) => {
            calls.push(id);
            if (id === 1) {
              if (calls.length > 2) return 'recovered';
              started.resolve();
              return slow.promise;
            }
            return calls.length > 2 ? 'fresh' : 'first';
          },
        });
        function View({ id }) {
          const value = useSuspenseQuery(query, id);
          useEffect(() => ready[id].resolve(value), [id, value]);
          return value;
        }
        const row = (id) => createElement(Suspense, { fallback: 'waiting' }, createElement(View, { id }));
        const count = () => query.__.suspense.$snapshot.updates.graphite.next.length;
        const before = count();
        const { flushSync } = await load('react-dom');
        let leave;
        function First() {
          const [visible, setVisible] = useState(true);
          leave = () => setVisible(false);
          return visible ? row(0) : null;
        }
        class Boundary extends Component {
          static getDerivedStateFromError(error) {
            return { error };
          }
          componentDidCatch(error) {
            ready[1].resolve(error.message);
          }
          render() {
            return this.state?.error?.message ?? this.props.children;
          }
        }
        const pair = await mountReact(
          load,
          scope,
          createElement(StrictMode, null, createElement(First), createElement(Boundary, null, row(1))),
        );
        try {
          await started.promise;
          assert.equal(await ready[0].promise, 'first');
          assert.equal(pair.host.textContent, 'firstwaiting');
          if (timing === 'leaves early') flushSync(leave);
          if (fails) slow.reject(new Error('offline'));
          else slow.resolve('second');
          const expected = fails ? 'offline' : 'second';
          assert.equal(await ready[1].promise, expected);
          assert.equal(pair.host.textContent, timing === 'leaves early' ? expected : 'first' + expected);
        } finally {
          slow.resolve('second');
          pair.dispose();
        }
        if (!fails) assert.equal(count(), before);
        ready[0] = Promise.withResolvers();
        const revisit = await mountReact(load, scope, row(0));
        try {
          assert.equal(await ready[0].promise, 'fresh');
          assert.deepEqual(calls, [0, 1, 0]);
        } finally {
          revisit.dispose();
        }
        if (fails) {
          // A failure can still be retained for an Error Boundary retry.
          await allSettled(query.refresh, { scope, params: 1 });
          ready[1] = Promise.withResolvers();
          const retry = await mountReact(load, scope, row(1));
          try {
            assert.equal(await ready[1].promise, 'recovered');
            assert.deepEqual(calls, [0, 1, 0, 1]);
          } finally {
            retry.dispose();
          }
        }
        assert.equal(count(), before);
      },
    );
  }

  test(mode + ' Suspense applies every mounted refresh in completion order', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const scope = fork();
    const ready = [Promise.withResolvers(), Promise.withResolvers()];
    const slow = Promise.withResolvers();
    const calls = [];
    const query = createQuery({
      concurrency: 'TAKE_EVERY',
      handler: (id) => {
        calls.push(id);
        if (calls.length === 3) return slow.promise;
        return (calls.length <= 2 ? 'old' : 'new') + id;
      },
    });
    function View({ id }) {
      const value = useSuspenseQuery(query, id);
      useEffect(() => ready[id].resolve(), [id]);
      return value;
    }
    const row = (id) => createElement(Suspense, { fallback: 'waiting' }, createElement(View, { id }));
    // Test-only graph check for cleanup on both supported Effector versions.
    const subscriptions = () => query.__.suspense.$snapshot.updates.graphite.next.length;
    const before = subscriptions();
    const { host, dispose } = await mountReact(load, scope, createElement('div', null, row(0), row(1)));
    let pending;
    try {
      await Promise.all(ready.map((r) => r.promise));
      const refresh = scopeBind(query.refresh, { scope });
      pending = allSettled(query.refresh, { scope, params: 0 });
      await setImmediate();
      refresh(0);
      await setImmediate();
      assert.equal(scope.getState(query.$inFlight), 1);
      assert.equal(scope.getState(query.$data), 'new0');
      assert.equal(host.textContent, 'new0old1');
      refresh(1);
      await setImmediate();
      assert.equal(host.textContent, 'new0new1');
      slow.resolve('late0');
      await pending;
      await setImmediate();
      assert.equal(host.textContent, 'late0new1');
      assert.deepEqual(calls, [0, 1, 0, 0, 1]);
      assert.equal(query.$data.getState(), null);
      assert.equal(subscriptions(), before + 1);
    } finally {
      slow.resolve('late0');
      await pending;
      dispose();
    }
    assert.equal(subscriptions(), before);
  });

  test(mode + ' Suspense reuses a hydrated sibling while another key loads', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const name = 'users-' + mode;
    const preload = foreign.createQuery({ name, handler: () => 'Ada' });
    const source = server.fork();
    await server.allSettled(preload.start, { scope: source, params: 1 });
    const scope = fork({ values: JSON.parse(JSON.stringify(server.serialize(source))) });
    const loaded = Promise.withResolvers();
    const committed = Promise.withResolvers();
    const calls = [];
    const query = createQuery({
      name,
      handler: (id) => {
        calls.push(id);
        return id === 2 ? loaded.promise : 'duplicate';
      },
    });
    const second = allSettled(query.start, { scope, params: 2 });
    function User({ id }) {
      const value = useSuspenseQuery(query, id);
      useEffect(() => {
        if (id === 2) committed.resolve();
      }, [id]);
      return value;
    }
    const row = (id) => createElement(Suspense, { fallback: 'waiting' }, createElement(User, { id }));
    const { host, dispose } = await mountReact(load, scope, createElement('div', null, row(1), row(2)));
    try {
      assert.equal(host.textContent, 'Adawaiting');
      assert.equal(scope.getState(query.$status), 'pending');
      loaded.resolve('Bob');
      await Promise.all([second, committed.promise]);
      assert.equal(host.textContent, 'AdaBob');
      assert.deepEqual(calls, [2]);
      assert.equal(query.$data.getState(), null);
    } finally {
      loaded.resolve('Bob');
      await second;
      dispose();
    }
  });

  test(mode + ' Suspense keeps mounted data visible during a refresh', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { flushSync } = await load('react-dom');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const scope = fork();
    const refresh = Promise.withResolvers();
    const updated = Promise.withResolvers();
    const calls = [];
    const query = createQuery({
      handler: (id) => {
        calls.push(id);
        return calls.length === 1 ? 'Ada' : refresh.promise;
      },
    });
    await allSettled(query.start, { scope, params: 7 });
    function View() {
      const name = useSuspenseQuery(query, 7);
      useEffect(() => {
        if (name === 'Grace') updated.resolve();
      }, [name]);
      return name;
    }
    const { host, dispose } = await mountReact(
      load,
      scope,
      createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
    );
    try {
      assert.equal(host.textContent, 'Ada');
      flushSync(() => scopeBind(query.refetch, { scope })(7));
      assert.equal(scope.getState(query.$pending), true);
      assert.equal(host.textContent, 'Ada');
      refresh.resolve('Grace');
      await updated.promise;
      assert.equal(host.textContent, 'Grace');
      assert.deepEqual(calls, [7, 7]);
    } finally {
      refresh.resolve('Grace');
      dispose();
    }
  });

  test(mode + ' disabled Suspense returns to a loaded key before commit', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { createStore, createEffect } = await load('effector');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const enabled = createStore(true);
    const locale = createStore('en');
    const scope = fork();
    const committed = Promise.withResolvers();
    const calls = [];
    const query = createQuery({
      enabled,
      source: locale,
      mapParams: (id, lang) => lang + '/' + id,
      effect: createEffect((key) => {
        calls.push(key);
        return key;
      }),
    });
    await allSettled(query.start, { scope, params: 7 });
    await allSettled(enabled, { scope, params: false });
    await allSettled(locale, { scope, params: 'ru' });
    function View() {
      const value = useSuspenseQuery(query, 7);
      useEffect(() => committed.resolve(value), [value]);
      return value;
    }
    const { host, dispose } = await mountReact(
      load,
      scope,
      createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
    );
    try {
      await setImmediate();
      assert.equal(host.textContent, 'waiting');
      await allSettled(locale, { scope, params: 'en' });
      assert.equal(await committed.promise, 'en/7');
      assert.equal(host.textContent, 'en/7');
      assert.deepEqual(calls, ['en/7']);
      assert.equal(scope.getState(query.$enabled), false);
      assert.equal(query.$data.getState(), null);
    } finally {
      dispose();
    }
  });

  test(mode + ' Suspense follows a changed source before the first commit', { timeout: 5000 }, async () => {
    const { createElement, Suspense, useEffect } = await load('react');
    const { createStore, createEvent, createEffect } = await load('effector');
    const { useSuspenseQuery } = await load('effector-refetch/react');
    const scope = fork();
    const change = createEvent();
    const first = Promise.withResolvers();
    const committed = Promise.withResolvers();
    const calls = [];
    const query = createQuery({
      source: createStore('en').on(change, (_, locale) => locale),
      mapParams: (id, locale) => locale + '/' + id,
      effect: createEffect((key) => {
        calls.push(key);
        return key === 'en/7' ? first.promise : key;
      }),
    });
    function View() {
      const value = useSuspenseQuery(query, 7);
      useEffect(() => committed.resolve(value), [value]);
      return value;
    }
    const { host, dispose } = await mountReact(
      load,
      scope,
      createElement(Suspense, { fallback: 'waiting' }, createElement(View)),
    );
    try {
      // Let React finish any scheduled retry of the initial render first.
      await setImmediate();
      assert.deepEqual(calls, ['en/7']);
      assert.equal(host.textContent, 'waiting');
      scopeBind(change, { scope })('ru');
      assert.equal(await committed.promise, 'ru/7');
      first.resolve('en/7');
      await allSettled(scope);
      await setImmediate();
      assert.equal(host.textContent, 'ru/7');
      assert.deepEqual(calls, ['en/7', 'ru/7']);
    } finally {
      first.resolve('en/7');
      dispose();
    }
  });

  for (const framework of ['react', 'solid', 'vue']) {
    const { useQuery, useSuspenseQuery } = await load('effector-refetch/' + framework);
    const name = mode + '-' + framework;

    test(name + ' restores root dispatch after refetchOnMount', async () => {
      const { createStore, createEvent } = await load('effector');
      const scope = fork();
      const update = createEvent();
      const count = createStore(0).on(update, (n) => n + 1);
      const calls = [];
      const query = createQuery({ handler: async (id) => calls.push(id) });
      await allSettled(query.start, { scope, params: 7 });
      const dispose = await mount(framework, load, scope, () => {
        useQuery(query, { refetchOnMount: 'always' });
        return null;
      });
      try {
        // A consumer allSettled here would hide an ambient fork leak.
        await setImmediate();
        update();
        assert.deepEqual(calls, [7, 7]);
        assert.equal(scope.getState(query.$data), 2);
        assert.equal(scope.getState(count), 0);
        assert.equal(count.getState(), 1);
        assert.equal(query.$data.getState(), null);
      } finally {
        dispose();
      }
    });

    test(name + ' shares one wait for accepted mount refreshes only', { timeout: 5000 }, async () => {
      const scope = fork();
      const calls = [];
      const query = createQuery({ handler: async (id) => calls.push(id), cache: { staleAfter: 60_000 } });
      await allSettled(query.start, { scope, params: 7 });
      const waiting = createQuery({ barrier: createBarrier({ active: true }), handler: () => 1 });
      const pending = allSettled(waiting.start, { scope });
      const stop = refetchOnWindowFocus(createQuery({ handler: () => 0 }), scope);
      // Private count for this test only. The caller's own wait must survive.
      const queued = () => scope.fxCount.scope.defers.length;
      const before = queued();
      const visit = async (mode) => {
        const dispose = await mount(framework, load, scope, () => {
          useQuery(query, { refetchOnMount: mode });
          return null;
        });
        dispose();
        await setImmediate();
      };
      try {
        await visit(true);
        assert.deepEqual(calls, [7]);
        assert.equal(queued(), before);
        await visit('always');
        await visit('always');
        assert.deepEqual(calls, [7, 7, 7]);
        assert.equal(queued(), before + 1);
        browser.dispatchEvent(new browser.Event('focus'));
        assert.equal(queued(), before + 1);
      } finally {
        stop();
        scopeBind(waiting.cancel, { scope })();
        await pending;
      }
      await setImmediate();
      assert.equal(queued(), 0);
    });

    test(name + ' preserves a hydrated null on mount and a live void on focus', async () => {
      const key = name + '-nullable';
      const initial = foreign.createQuery({ name: key, handler: String });
      const origin = server.fork();
      await server.allSettled(initial.start, { scope: origin, params: null });
      const scope = fork({ values: JSON.parse(JSON.stringify(server.serialize(origin))) });
      const calls = [];
      const query = createQuery({ name: key, handler: (id) => calls.push(id) });
      const dispose = await mount(framework, load, scope, () => {
        useQuery(query, { refetchOnMount: 'always' });
        return null;
      });
      const stop = refetchOnWindowFocus(query, scope);
      try {
        await allSettled(scope);
        browser.dispatchEvent(new browser.Event('focus'));
        await allSettled(scope);
        await allSettled(query.start, { scope, params: undefined });
        browser.dispatchEvent(new browser.Event('focus'));
        await allSettled(scope);
        assert.deepEqual(calls, [null, null, undefined, undefined]);
      } finally {
        stop();
        dispose();
      }
    });

    test(name + ' restores JSON from the other build and refetches only in the client fork', async (t) => {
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
      // Observe both destinations. A direct getState() after allSettled can still
      // see the provider, and Effector 23.0.0 cannot scopeBind a plain function.
      const writes = { root: [], client: [] };
      for (const target of [undefined, scope]) {
        const stop = inspect({
          scope: target,
          fn({ kind, name, value }) {
            if (kind === 'store' && name === query.$data.shortName) {
              writes[target ? 'client' : 'root'].push(value);
            }
          },
        });
        t.after(() => stop());
      }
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
        assert.deepEqual(writes, { root: [], client: ['client'] });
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
