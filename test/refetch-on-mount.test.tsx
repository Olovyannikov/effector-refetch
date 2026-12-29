// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { allSettled, createEffect, createEvent, createStore, fork, serialize, type Scope } from 'effector';
import { createQuery, invalidate } from '../src';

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
) {
  const options = { refetchOnMount: true };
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
          <View />
        </Provider>
      </StrictMode>,
    );
    return () => view.unmount();
  }
  if (framework === 'Vue') {
    const { mount } = await import('@vue/test-utils');
    const { EffectorScopePlugin } = await import('effector-vue');
    const { useQuery } = await import('../src/vue');
    const view = mount(
      {
        setup() {
          useQuery(query, options);
          return () => null;
        },
      },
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
        useQuery(query, options);
        return null;
      },
    });
    return dispose;
  });
}

describe.each(['React', 'Vue', 'Solid'])('%s mount freshness', (framework) => {
  afterEach(() => vi.restoreAllMocks());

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
      const unmount = await mountProfile(framework, query, scope);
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
    const unmount = await mountProfile(framework, query, scope);
    try {
      await allSettled(scope);
      expect(calls).toEqual([8, 8]);
    } finally {
      unmount();
    }
  });
});
