// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { allSettled, createEffect, createEvent, createStore, fork, serialize, type Scope } from 'effector';
import { createQuery, invalidate } from '../src';
import { deferredEffect } from './support/harness';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(p: () => boolean) {
  for (let i = 0; i < 50 && !p(); i++) await tick();
}

// A query that has already run once (status 'done', params recorded), no scope.
async function ranQuery() {
  let calls = 0;
  const fx = createEffect(async (id: number) => {
    calls++;
    return `v${id}-${calls}`;
  });
  const query = createQuery({ effect: fx });
  query.start(1);
  await until(() => query.$status.getState() === 'done');
  return { query, calls: () => calls };
}

describe('refetchOnMount', () => {
  describe('React', () => {
    afterEach(async () => (await import('@testing-library/react')).cleanup());

    it("'always' refetches with the last params on mount; default does nothing", async () => {
      const { render } = await import('@testing-library/react');
      const { useQuery } = await import('../src/react');

      const a = await ranQuery();
      function ViewA() {
        useQuery(a.query, { refetchOnMount: 'always' });
        return null;
      }
      render(<ViewA />);
      await until(() => a.calls() === 2);
      expect(a.calls()).toBe(2);

      const b = await ranQuery();
      function ViewB() {
        useQuery(b.query); // no option
        return null;
      }
      render(<ViewB />);
      await tick(20);
      expect(b.calls()).toBe(1); // untouched
    });
  });

  describe('React (void query)', () => {
    afterEach(async () => (await import('@testing-library/react')).cleanup());

    it("'always' refetches a query without params on mount", async () => {
      const { render } = await import('@testing-library/react');
      const { useQuery } = await import('../src/react');
      let calls = 0;
      const fx = createEffect(async () => ++calls);
      const query = createQuery({ effect: fx });
      query.start();
      await until(() => query.$status.getState() === 'done');

      function View() {
        useQuery(query, { refetchOnMount: 'always' });
        return null;
      }
      render(<View />);
      await until(() => calls === 2);
      expect(calls).toBe(2);
    });
  });

  describe('Vue', () => {
    it("'always' refetches on mount", async () => {
      const { mount } = await import('@vue/test-utils');
      const { defineComponent } = await import('vue');
      const { useQuery } = await import('../src/vue');

      const { query, calls } = await ranQuery();
      const Comp = defineComponent({
        setup() {
          useQuery(query, { refetchOnMount: 'always' });
          return () => null;
        },
      });
      mount(Comp, { attachTo: document.body });
      await until(() => calls() === 2);
      expect(calls()).toBe(2);
    });
  });

  describe('Solid', () => {
    it("'always' refetches on mount", async () => {
      const { render } = await import('solid-js/web');
      const h = (await import('solid-js/h')).default;
      const { useQuery } = await import('../src/solid');

      const { query, calls } = await ranQuery();
      const host = document.createElement('div');
      document.body.appendChild(host);
      const dispose = render(
        h(() => {
          useQuery(query, { refetchOnMount: 'always' });
          return null;
        }),
        host,
      );
      await until(() => calls() === 2);
      expect(calls()).toBe(2);
      dispose();
      host.remove();
    });
  });
});

function cachedProfile(name: string) {
  const calls: number[] = [];
  const changed = createEvent();
  const $enabled = createStore(true);
  const query = createQuery({
    name,
    enabled: $enabled,
    handler: (id: number) => calls.push(id),
    cache: { staleAfter: 10 },
  });
  invalidate({ on: changed, refetch: query, revalidate: false });
  return { query, calls, changed, $enabled };
}

async function mountProfile(
  framework: string,
  query: ReturnType<typeof cachedProfile>['query'],
  scope: Scope,
  count = 1,
  refetchOnMount: true | 'always' = true,
) {
  const options = { refetchOnMount };
  if (framework === 'React') {
    const { StrictMode } = await import('react');
    const { Provider } = await import('effector-react');
    const { render } = await import('@testing-library/react');
    const { useQuery } = await import('../src/react');
    function View() {
      useQuery(query, options);
      return null;
    }
    const view = render(
      <StrictMode>
        <Provider value={scope}>
          {Array.from({ length: count }, (_, key) => (
            <View key={key} />
          ))}
        </Provider>
      </StrictMode>,
    );
    return () => view.unmount();
  }
  if (framework === 'Vue') {
    const { mount } = await import('@vue/test-utils');
    const { EffectorScopePlugin } = await import('effector-vue');
    const { useQuery } = await import('../src/vue');
    const { h } = await import('vue');
    const View = {
      setup() {
        useQuery(query, options);
        return () => null;
      },
    };
    const view = mount(
      { render: () => Array.from({ length: count }, () => h(View)) },
      { global: { plugins: [EffectorScopePlugin({ scope }) as never] } },
    );
    return () => view.unmount();
  }
  const { Provider } = await import('effector-solid');
  const { createComponent, createRoot } = await import('solid-js');
  const { useQuery } = await import('../src/solid');
  return createRoot((dispose) => {
    createComponent(Provider, {
      value: scope,
      get children() {
        return Array.from({ length: count }, () =>
          createComponent(() => {
            useQuery(query, options);
            return null;
          }, {}),
        );
      },
    });
    return dispose;
  });
}

describe.each(['React', 'Vue', 'Solid'])('%s mount freshness', (framework) => {
  afterEach(() => vi.restoreAllMocks());

  it.each([true, 'always'] as const)(
    'restores unbound dispatch after a failed %s mount refresh',
    async (mode) => {
      const { query, changed } = cachedProfile(framework + '-failed-' + mode);
      const handler = vi.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('offline'));
      const scope = fork({ handlers: [[query.effect, handler]] });
      const update = createEvent();
      const count = createStore(0).on(update, (n) => n + 1);
      await allSettled(query.start, { scope, params: 7 });
      await allSettled(changed, { scope });
      const unmount = await mountProfile(framework, query, scope, 2, mode);
      try {
        await until(() => scope.getState(query.$status) === 'fail');
        update();
        expect(handler.mock.calls).toEqual([[7], [7]]);
        expect(scope.getState(query.$status)).toBe('fail');
        expect(scope.getState(count)).toBe(0);
        expect(count.getState()).toBe(1);
        expect(query.$status.getState()).toBe('initial');
      } finally {
        unmount();
      }
    },
  );

  it.each([true, 'always'] as const)(
    'shares a refresh between siblings with refetchOnMount=%s',
    async (mode) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
      const { query, calls } = cachedProfile(framework + mode);
      const scope = fork();
      await allSettled(query.start, { scope, params: 7 });
      clock.mockReturnValue(110);
      const unmount = await mountProfile(framework, query, scope, 2, mode);
      try {
        await allSettled(scope);
        expect(calls).toEqual([7, 7]);
      } finally {
        unmount();
      }
    },
  );

  it('leaves a manual request running after unmount and lets another fork refresh independently', async () => {
    const { query, calls } = cachedProfile(framework + 'busy');
    const gate = deferredEffect<number, number>();
    const scope = fork({ handlers: [[query.effect, gate.fx]] });
    const other = fork();
    await allSettled(query.start, { scope: other, params: 8 });
    const manual = allSettled(query.startAsync, { scope, params: 8 });
    await until(() => gate.started.length === 1);
    try {
      const dispose = await mountProfile(framework, query, scope, 2, 'always');
      dispose();
      const unmount = await mountProfile(framework, query, other, 2, 'always');
      unmount();
      await allSettled(other);
      expect(gate.started).toEqual([8]);
      expect(calls).toEqual([8, 8]);
      expect(scope.getState(query.$pending)).toBe(true);
    } finally {
      gate.resolveAll(42);
    }
    await expect(manual).resolves.toEqual({ status: 'done', value: 42 });
  });

  it('allows a new refresh after the shared refresh fails', async () => {
    const { query } = cachedProfile(framework + 'failure');
    const handler = vi
      .fn()
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(3);
    const scope = fork({ handlers: [[query.effect, handler]] });
    await allSettled(query.start, { scope, params: 7 });
    for (const status of ['fail', 'done']) {
      const unmount = await mountProfile(framework, query, scope, 2, 'always');
      try {
        await allSettled(scope);
        expect(scope.getState(query.$status)).toBe(status);
      } finally {
        unmount();
      }
    }
    expect(handler.mock.calls).toEqual([[7], [7], [7]]);
  });

  it.each(['live', 'hydrated'])('checks the %s deadline in the provider scope', async (kind) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    const { query, calls } = cachedProfile(framework + kind);
    const origin = fork();
    await allSettled(query.start, { scope: origin, params: 7 });
    const scope = kind === 'live' ? origin : fork({ values: JSON.parse(JSON.stringify(serialize(origin))) });
    const other = fork();

    for (const [time, expected] of [
      [109, [7]],
      [110, [7, 7]],
      [111, [7, 7]],
    ] as const) {
      clock.mockReturnValue(time);
      const unmount = await mountProfile(framework, query, scope, 2);
      try {
        await allSettled(scope);
        expect(calls).toEqual(expected);
        expect(scope.getState(query.$data)).toBe(expected.length);
        expect(other.getState(query.$status)).toBe('initial');
      } finally {
        unmount();
      }
    }
  });

  it('respects disabled and initial queries and refetches an invalidated result', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(100);
    const { query, calls, changed, $enabled } = cachedProfile(framework);
    const scope = fork();
    const initial = await mountProfile(framework, query, scope);
    initial();
    expect(calls).toEqual([]);
    await allSettled(query.start, { scope, params: 8 });
    await allSettled(changed, { scope });
    expect(scope.getState(query.$stale)).toBe(true);
    await allSettled($enabled, { scope, params: false });
    const disabled = await mountProfile(framework, query, scope);
    disabled();
    expect(calls).toEqual([8]);
    await allSettled($enabled, { scope, params: true });
    const unmount = await mountProfile(framework, query, scope, 2);
    try {
      await allSettled(scope);
      expect(calls).toEqual([8, 8]);
    } finally {
      unmount();
    }
  });
});
