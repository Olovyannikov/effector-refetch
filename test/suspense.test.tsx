// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { Component, Suspense, type ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { allSettled, createEffect, createEvent, createStore, fork, scopeBind, serialize } from 'effector';
import { Provider } from 'effector-react';
import { createBarrier, createQuery } from '../src';
import { deferredEffect } from './support/harness';
import { useSuspenseQuery } from '../src/react';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? <span>boundary: {this.state.error.message}</span> : this.props.children;
  }
}

describe('useSuspenseQuery', () => {
  afterEach(() => cleanup());

  it.each(['done', 'fail'] as const)(
    'restores root dispatch after a scoped automatic load ends in %s',
    async (outcome) => {
      const scope = fork();
      const update = createEvent();
      const count = createStore(0).on(update, (n) => n + 1);
      const query = createQuery({
        handler: async (id: number) => {
          if (outcome === 'fail') throw new Error('offline');
          return 'user-' + id;
        },
      });
      function View() {
        return <span>{useSuspenseQuery(query, 7)}</span>;
      }
      render(
        <Provider value={scope}>
          <ErrorBoundary>
            <Suspense fallback="waiting">
              <View />
            </Suspense>
          </ErrorBoundary>
        </Provider>,
      );
      await screen.findByText(outcome === 'fail' ? 'boundary: offline' : 'user-7');
      // An extra allSettled here would hide a leaked ambient fork.
      update();
      expect(scope.getState(query.$status)).toBe(outcome);
      expect(scope.getState(count)).toBe(0);
      expect(count.getState()).toBe(1);
      expect(query.$status.getState()).toBe('initial');
    },
  );

  it.each([null, undefined])(
    'matches a hydrated null only to an explicit null, requested %s',
    async (input) => {
      const calls: (number | null | undefined)[] = [];
      const query = createQuery({
        name: 'suspense-null-' + String(input),
        handler: (id: number | null | undefined) => {
          calls.push(id);
          return String(id);
        },
      });
      const server = fork();
      await allSettled(query.start, { scope: server, params: null });
      const scope = fork({ values: JSON.parse(JSON.stringify(serialize(server))) });
      function View() {
        return <span>{useSuspenseQuery(query, input)}</span>;
      }
      render(
        <Provider value={scope}>
          <Suspense fallback="waiting">
            <View />
          </Suspense>
        </Provider>,
      );
      if (input === null) expect(screen.getByText('null')).toBeTruthy();
      else expect(screen.queryByText('null')).toBeNull();
      await waitFor(() => expect(screen.getByText(String(input))).toBeTruthy());
      expect(calls).toEqual(input === null ? [null] : [null, undefined]);
    },
  );

  it('waits for login before computing a mapped Suspense key', async () => {
    const login = createEvent();
    const $user = createStore('guest').on(login, () => 'Ada');
    const barrier = createBarrier({ active: $user.map((user) => user === 'guest') });
    const seen: string[] = [];
    const query = createQuery({
      barrier,
      source: $user,
      mapParams: (id: number, user) => {
        seen.push(user);
        return user + id;
      },
      effect: createEffect((key: string) => key),
      cache: true,
    });
    const scope = fork();
    function View() {
      return <span>{useSuspenseQuery(query, 7)}</span>;
    }
    render(
      <Provider value={scope}>
        <Suspense fallback={<span>waiting</span>}>
          <View />
        </Suspense>
      </Provider>,
    );
    expect(screen.getByText('waiting')).toBeTruthy();
    expect(seen).toEqual([]);
    await act(async () => {
      await allSettled(login, { scope });
    });
    await waitFor(() => expect(screen.getByText('Ada7')).toBeTruthy());
    expect(new Set(seen)).toEqual(new Set(['Ada']));

    await act(async () => scopeBind(barrier.lock, { scope })());
    expect(screen.getByText('waiting')).toBeTruthy();
    await act(async () => scopeBind(barrier.unlock, { scope })());
    expect(screen.queryByText('waiting')).toBeNull();
    expect(screen.getByText('Ada7')).toBeTruthy();
  });

  it('suspends while loading, then renders the data', async () => {
    const fx = createEffect(
      (id: number) =>
        new Promise<{ name: string }>((res) => setTimeout(() => res({ name: `user-${id}` }), 30)),
    );
    const query = createQuery({ effect: fx });

    function View() {
      const data = useSuspenseQuery(query, 5);
      return <span>{data.name}</span>;
    }

    render(
      <Suspense fallback={<span>loading…</span>}>
        <View />
      </Suspense>,
    );

    // auto-started and suspended → fallback first
    expect(screen.getByText('loading…')).toBeTruthy();

    // resolves → data shown
    await waitFor(() => expect(screen.getByText('user-5')).toBeTruthy());
  });

  it('suspends and resolves under a forked scope Provider (scope-aware settle)', async () => {
    const fx = createEffect(
      (id: number) =>
        new Promise<{ name: string }>((res) => setTimeout(() => res({ name: `user-${id}` }), 30)),
    );
    const query = createQuery({ effect: fx });
    const scope = fork();

    function View() {
      const data = useSuspenseQuery(query, 7);
      return <span>{data.name}</span>;
    }

    render(
      <Provider value={scope}>
        <Suspense fallback={<span>loading…</span>}>
          <View />
        </Suspense>
      </Provider>,
    );

    expect(screen.getByText('loading…')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('user-7')).toBeTruthy());
    // the run (and its settle, observed via the run caller) happened in the fork
    expect(scope.getState(query.$status)).toBe('done');
  });

  it('does not reuse a settled suspense promise for a later pending cycle (no render busy-loop)', async () => {
    const resolvers: Array<(v: { name: string }) => void> = [];
    const fx = createEffect((_id: number) => new Promise<{ name: string }>((res) => resolvers.push(res)));
    const query = createQuery({ effect: fx });

    let renders = 0;
    function View() {
      renders++;
      const data = useSuspenseQuery(query, 1);
      return <span>{data.name}</span>;
    }
    const ui = (
      <Suspense fallback={<span>loading…</span>}>
        <View />
      </Suspense>
    );

    // mount -> suspend -> unmount BEFORE the settle (the cached promise is orphaned)
    const first = render(ui);
    expect(screen.getByText('loading…')).toBeTruthy();
    await waitFor(() => expect(resolvers).toHaveLength(1));
    first.unmount();

    // cycle 1 settles: the orphaned cached promise resolves
    resolvers[0]({ name: 'first' });
    await new Promise((r) => setTimeout(r, 0));

    // a new pending cycle begins, then the component mounts again
    query.refresh(1);
    renders = 0;
    render(ui);
    expect(screen.getByText('loading…')).toBeTruthy();

    // with a stale RESOLVED promise in the cache React would retry-render in a hot loop here
    await new Promise((r) => setTimeout(r, 20));
    expect(renders).toBeLessThan(10);

    resolvers[1]({ name: 'second' });
    await waitFor(() => expect(screen.getByText('second')).toBeTruthy());
  });

  it('throws to the nearest Error Boundary on failure', async () => {
    const fx = createEffect((): Promise<number> => Promise.reject(new Error('nope')));
    const query = createQuery({ effect: fx });

    function View() {
      const n = useSuspenseQuery(query); // void params -> no second argument
      return <span>{n}</span>;
    }

    render(
      <ErrorBoundary>
        <Suspense fallback={<span>loading…</span>}>
          <View />
        </Suspense>
      </ErrorBoundary>,
    );

    await waitFor(() => expect(screen.getByText('boundary: nope')).toBeTruthy());
  });
});

describe('useSuspenseQuery — cancel while suspended (audit regression)', () => {
  afterEach(() => cleanup());

  it('a cancelled data-less query does not hang in the fallback: the retry render restarts it', async () => {
    let calls = 0;
    const resolvers: Array<(v: string) => void> = [];
    const fx = createEffect((_: void) => {
      calls++;
      return new Promise<string>((res) => resolvers.push(res));
    });
    const query = createQuery({ effect: fx });
    const scope = fork();

    function View() {
      const v = useSuspenseQuery(query);
      return <span>value: {v}</span>;
    }
    render(
      <Provider value={scope}>
        <Suspense fallback={<span>loading</span>}>
          <View />
        </Suspense>
      </Provider>,
    );
    expect(screen.getByText('loading')).toBeTruthy();
    await waitFor(() => expect(calls).toBe(1));

    // cancel the in-flight run: no data, status back to initial. Before the fix the
    // suspense promise never resolved and the component hung in the fallback forever.
    // NOT awaited: the first run's promise never settles (non-abortable effect), so the
    // scope never goes idle — which is exactly the hardest flavor of this bug.
    const cancelled = allSettled(query.cancel, { scope });

    // the retry render auto-restarts the query...
    await waitFor(() => expect(calls).toBe(2));
    // ...and the second run's data renders normally
    resolvers[1]('recovered');
    await waitFor(() => expect(screen.getByText('value: recovered')).toBeTruthy());

    resolvers[0]('stale'); // let the zombie run settle so the scope can idle
    await cancelled;
  });
});

describe('useSuspenseQuery — parameter ownership', () => {
  afterEach(() => cleanup());

  // Inspect the graph only in tests to verify observer lifetime.
  function observerCount(updates: unknown) {
    return () => (updates as { graphite: { next: unknown[] } }).graphite.next.length;
  }

  function setup(concurrency: 'TAKE_EVERY' | 'TAKE_LATEST' = 'TAKE_LATEST') {
    const calls = deferredEffect<number, string>();
    const query = createQuery({ name: 'users', effect: calls.fx, concurrency });
    function User({ id }: { id: number }) {
      const name = useSuspenseQuery(query, id);
      return <span data-testid={'user-' + id}>{name}</span>;
    }
    const row = (id: number) => (
      <Suspense fallback={<span>waiting for {id}</span>}>
        <User id={id} />
      </Suspense>
    );
    return { calls, query, row };
  }

  it.each(['finish', 'cancel', 'fail'] as const)(
    'shows overlapping TAKE_EVERY results for each mounted key before an older run can %s',
    async (outcome) => {
      const { calls, query, row } = setup('TAKE_EVERY');
      const scope = fork();
      const refresh = scopeBind(query.refresh, { scope });
      render(
        <Provider value={scope}>
          <ErrorBoundary>{row(1)}</ErrorBoundary>
          {row(2)}
        </Provider>,
      );
      await waitFor(() => expect(calls.started).toEqual([1, 2]));
      await act(async () => {
        calls.resolve(0, 'Ada');
        calls.resolve(1, 'Bob');
      });
      let pending: Promise<unknown>;
      await act(async () => {
        pending = allSettled(query.refresh, { scope, params: 1 });
      });
      await act(async () => refresh(1));
      await act(async () => calls.resolve(3, 'Grace'));
      expect(scope.getState(query.$inFlight)).toBe(1);
      expect(scope.getState(query.$data)).toBe('Grace');
      expect(screen.getByText('Grace')).toBeTruthy();
      await act(async () => {
        refresh(2);
        calls.resolve(4, 'Alan');
      });
      expect(screen.getByText('Grace')).toBeTruthy();
      expect(screen.getByText('Alan')).toBeTruthy();
      await act(async () => {
        if (outcome === 'cancel') scopeBind(query.cancel, { scope })();
        if (outcome === 'fail') calls.reject(2, new Error('offline'));
        else calls.resolve(2, 'Eve');
        await pending;
      });
      const expected = outcome === 'fail' ? 'boundary: offline' : outcome === 'cancel' ? 'Grace' : 'Eve';
      expect(screen.getByText(expected)).toBeTruthy();
      expect(screen.getByText('Alan')).toBeTruthy();
      expect(calls.started).toEqual([1, 2, 1, 1, 2]);
    },
  );

  it('keeps both key updates when React batches refreshes into a single render', async () => {
    const { calls, query, row } = setup('TAKE_EVERY');
    render(
      <>
        {row(1)}
        {row(2)}
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => {
      calls.resolve(0, 'Ada');
      calls.resolve(1, 'Bob');
    });
    await act(async () => {
      query.refresh(1);
      query.refresh(2);
      calls.resolve(2, 'Grace');
      calls.resolve(3, 'Alan');
    });
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(screen.getByText('Alan')).toBeTruthy();
  });

  it('shares one observer per fork and removes it when the last mounted reader leaves', async () => {
    const { query, row } = setup('TAKE_EVERY');
    const first = fork({ handlers: [[query.effect, (id: number) => 'first-' + id]] });
    const second = fork({ handlers: [[query.effect, (id: number) => 'second-' + id]] });
    // Count subscriptions only in this test. Each query update must reach one
    // observer per mounted fork, regardless of the number of readers.
    const count = observerCount(query.__.suspense.$snapshot.updates);
    const before = count();
    const view = (both: boolean) => (
      <Provider value={first}>
        {row(1)}
        {both && row(2)}
      </Provider>
    );
    const a = render(view(true));
    await screen.findByText('first-1');
    await screen.findByText('first-2');
    expect(count()).toBe(before + 1);
    const b = render(<Provider value={second}>{row(1)}</Provider>);
    await screen.findByText('second-1');
    expect(count()).toBe(before + 2);
    a.rerender(view(false));
    expect(count()).toBe(before + 2);
    await act(async () => {
      await allSettled(query.refresh, { scope: second, params: 1 });
      await allSettled(query.refresh, { scope: first, params: 2 });
    });
    expect(screen.getByText('first-1')).toBeTruthy();
    expect(screen.getByText('second-1')).toBeTruthy();
    a.unmount();
    expect(count()).toBe(before + 1);
    b.unmount();
    expect(count()).toBe(before);
  });

  it.each([
    [1, 'stays'],
    [2, 'stays'],
    [1, 'leaves early'],
    [2, 'leaves early'],
  ] as const)('releases the earlier result when user %i commits first and %s', async (first, timing) => {
    const { calls, query, row } = setup('TAKE_EVERY');
    const count = observerCount(query.__.suspense.$snapshot.updates);
    const before = count();
    const scope = fork();
    const last = 3 - first;
    const view = (hide?: number) => (
      <Provider value={scope}>
        {hide !== 1 && row(1)}
        {hide !== 2 && row(2)}
      </Provider>
    );
    const ui = render(view());
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => calls.resolve(first - 1, 'earlier'));
    expect(screen.getByText('earlier')).toBeTruthy();
    expect(screen.getByText('waiting for ' + last)).toBeTruthy();
    if (timing === 'leaves early') ui.rerender(view(first));
    await act(async () => calls.resolve(last - 1, 'latest'));
    expect(screen.getByText('latest')).toBeTruthy();
    expect(count()).toBe(before + 1);
    ui.unmount();
    expect(count()).toBe(before);

    // Only the last result still belongs to the query. The earlier reader
    // must not turn its render retry window into a cache on remount.
    const latest = render(<Provider value={scope}>{row(last)}</Provider>);
    expect(latest.container.textContent).toBe('latest');
    latest.unmount();
    const revisit = render(<Provider value={scope}>{row(first)}</Provider>);
    try {
      await waitFor(() => expect(calls.started).toEqual([1, 2, first]));
      await act(async () => calls.resolve(2, 'fresh'));
      expect(revisit.container.textContent).toBe('fresh');
    } finally {
      revisit.unmount();
      await act(async () => calls.resolveAll('cleanup'));
    }
    expect(count()).toBe(before);
  });

  it.each(['stays', 'leaves early'] as const)(
    'releases the earlier result when a sibling fails and the first reader %s',
    async (timing) => {
      const { calls, query, row } = setup('TAKE_EVERY');
      const scope = fork();
      const view = (showFirst: boolean) => (
        <Provider value={scope}>
          {showFirst && row(1)}
          <ErrorBoundary>{row(2)}</ErrorBoundary>
        </Provider>
      );
      const ui = render(view(true));
      await waitFor(() => expect(calls.started).toEqual([1, 2]));
      await act(async () => calls.resolve(0, 'earlier'));
      expect(screen.getByText('earlier')).toBeTruthy();
      if (timing === 'leaves early') ui.rerender(view(false));
      await act(async () => calls.reject(1, new Error('offline')));
      expect(screen.getByText('boundary: offline')).toBeTruthy();
      if (timing === 'stays') expect(screen.getByText('earlier')).toBeTruthy();
      ui.unmount();

      const revisit = render(<Provider value={scope}>{row(1)}</Provider>);
      try {
        expect(revisit.container.textContent).toBe('waiting for 1');
        await waitFor(() => expect(calls.started).toEqual([1, 2, 1]));
        await act(async () => calls.resolve(2, 'fresh'));
        expect(revisit.container.textContent).toBe('fresh');
      } finally {
        revisit.unmount();
        await act(async () => calls.resolveAll('cleanup'));
      }
    },
  );

  it('keeps a shared result when an unrelated reader fails before the last wait ends', async () => {
    const { calls, query, row } = setup('TAKE_EVERY');
    const scope = fork();
    const preload = allSettled(query.start, { scope, params: 1 });
    calls.resolve(0, 'Ada');
    await preload;
    function Both() {
      const a = useSuspenseQuery(query, 1);
      const b = useSuspenseQuery(query, 2);
      return (
        <span>
          {a} and {b}
        </span>
      );
    }
    const ui = render(
      <Provider value={scope}>
        <Suspense fallback="waiting">
          <Both />
        </Suspense>
        <ErrorBoundary>{row(3)}</ErrorBoundary>
      </Provider>,
    );
    try {
      await waitFor(() => expect(calls.started).toEqual([1, 2, 3]));
      const temporary = render(<Provider value={scope}>{row(1)}</Provider>);
      temporary.unmount();
      await act(async () => calls.reject(2, new Error('offline')));
      expect(screen.getByText('boundary: offline')).toBeTruthy();
      expect(screen.getByText('waiting')).toBeTruthy();
      await act(async () => calls.resolve(1, 'Bob'));
      expect(calls.started).toEqual([1, 2, 3]);
      expect(screen.getByText('Ada and Bob')).toBeTruthy();
    } finally {
      ui.unmount();
      await act(async () => calls.resolveAll('cleanup'));
    }
  });

  it.each([
    ['unchanged', 'before'],
    ['refreshed', 'before'],
    ['failed', 'before'],
    ['unchanged', 'during'],
    ['refreshed', 'during'],
    ['failed', 'during'],
  ] as const)(
    'keeps a shared %s result when a reader mounts %s the wait and leaves',
    async (outcome, timing) => {
      const { calls, query, row } = setup('TAKE_EVERY');
      const scope = fork();
      const first = allSettled(query.start, { scope, params: 1 });
      calls.resolve(0, 'Ada');
      await first;
      const count = observerCount(query.__.suspense.$snapshot.updates);
      const before = count();
      const mountOne = () => render(<Provider value={scope}>{row(1)}</Provider>);
      const mounted = timing === 'before' ? mountOne() : undefined;
      function Both() {
        const a = useSuspenseQuery(query, 1);
        const b = useSuspenseQuery(query, 2);
        return (
          <span>
            {a} and {b}
          </span>
        );
      }
      const pending = render(
        <Provider value={scope}>
          <ErrorBoundary>
            <Suspense fallback="waiting">
              <Both />
            </Suspense>
          </ErrorBoundary>
        </Provider>,
      );
      try {
        await waitFor(() => expect(calls.started).toEqual([1, 2]));
        const other = mounted ?? mountOne();
        expect(other.container.textContent).toBe('Ada');
        other.unmount();
        if (outcome !== 'unchanged') {
          scopeBind(query.refresh, { scope })(1);
          await act(async () => {
            if (outcome === 'refreshed') calls.resolve(2, 'Grace');
            else calls.reject(2, new Error('offline'));
          });
        }
        await act(async () => calls.resolve(1, 'Bob'));
        expect(calls.started).toEqual(outcome === 'unchanged' ? [1, 2] : [1, 2, 1]);
        expect(pending.container.textContent).toBe(
          outcome === 'failed'
            ? 'boundary: offline'
            : outcome === 'refreshed'
              ? 'Grace and Bob'
              : 'Ada and Bob',
        );
      } finally {
        pending.unmount();
        await act(async () => calls.resolveAll('cleanup'));
      }
      if (outcome !== 'failed') expect(count()).toBe(before);
    },
  );

  it('keeps the original deadline during a disabled wait and releases other scopes immediately', async () => {
    const enabled = createStore(true);
    const query = createQuery({ enabled, handler: (id: number) => 'user-' + id });
    const first = fork();
    const other = fork();
    for (const scope of [first, other]) await allSettled(query.start, { scope, params: 1 });
    await allSettled(enabled, { scope: first, params: false });
    const count = observerCount(query.__.suspense.$snapshot.updates);
    const before = count();
    function One() {
      return <span>{useSuspenseQuery(query, 1)}</span>;
    }
    function Both() {
      useSuspenseQuery(query, 1);
      return <span>{useSuspenseQuery(query, 2)}</span>;
    }
    vi.useFakeTimers();
    try {
      const waiting = render(
        <Provider value={first}>
          <Suspense fallback="waiting">
            <Both />
          </Suspense>
        </Provider>,
      );
      expect(waiting.container.textContent).toBe('waiting');
      vi.advanceTimersByTime(20_000);
      for (const scope of [first, other]) {
        const temporary = render(
          <Provider value={scope}>
            <One />
          </Provider>,
        );
        expect(temporary.container.textContent).toBe('user-1');
        temporary.unmount();
        expect(count()).toBe(before + 1);
      }
      waiting.unmount();
      vi.advanceTimersByTime(9_999);
      expect(count()).toBe(before + 1);
      vi.advanceTimersByTime(1);
      expect(count()).toBe(before);
    } finally {
      vi.useRealTimers();
      await allSettled(query.reset, { scope: first });
    }
  });

  it('keeps both mounted readers visible during a same-key refresh', async () => {
    const { calls, query, row } = setup();
    const scope = fork();
    const view = (count: number) => (
      <Provider value={scope}>
        {row(1)}
        {count === 2 && row(1)}
      </Provider>
    );
    const ui = render(view(2));
    await waitFor(() => expect(calls.started).toEqual([1]));
    await act(async () => calls.resolve(0, 'Ada'));
    expect(screen.getAllByText('Ada')).toHaveLength(2);

    await act(async () => scopeBind(query.refetch, { scope })(1));
    expect(screen.queryAllByText('waiting for 1')).toHaveLength(0);
    expect(screen.getAllByText('Ada')).toHaveLength(2);
    ui.rerender(view(1));
    expect(screen.queryAllByText('waiting for 1')).toHaveLength(0);
    expect(screen.getByText('Ada')).toBeTruthy();
    await act(async () => calls.resolve(1, 'Grace'));
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(calls.started).toEqual([1, 1]);
  });

  it('retains a hydrated success until a refresh fails, then reaches the error boundary', async () => {
    const { calls, query, row } = setup();
    const server = fork({ handlers: [[query.effect, () => 'Ada']] });
    await allSettled(query.start, { scope: server, params: 1 });
    const scope = fork({ values: JSON.parse(JSON.stringify(serialize(server))) });
    render(
      <Provider value={scope}>
        <ErrorBoundary>{row(1)}</ErrorBoundary>
      </Provider>,
    );
    expect(screen.getByText('Ada')).toBeTruthy();
    await act(async () => scopeBind(query.refresh, { scope })(1));
    expect(screen.queryAllByText('waiting for 1')).toHaveLength(0);
    await act(async () => calls.reject(0, new Error('offline')));
    expect(screen.getByText('boundary: offline')).toBeTruthy();
    expect(calls.started).toEqual([1]);
  });

  it('keeps the previous value on cancellation and forgets it on reset', async () => {
    const { calls, query, row } = setup();
    render(row(1));
    await waitFor(() => expect(calls.started).toEqual([1]));
    await act(async () => calls.resolve(0, 'Ada'));
    await act(async () => query.refresh(1));
    expect(screen.queryAllByText('waiting for 1')).toHaveLength(0);
    await act(async () => query.cancel());
    expect(screen.getByText('Ada')).toBeTruthy();
    await act(async () => query.reset());
    await waitFor(() => expect(calls.started).toEqual([1, 1, 1]));
    expect(screen.getByText('waiting for 1')).toBeTruthy();
    await act(async () => calls.resolve(1, 'obsolete'));
    expect(screen.getByText('waiting for 1')).toBeTruthy();
    await act(async () => calls.resolve(2, 'Grace'));
    expect(screen.getByText('Grace')).toBeTruthy();
  });

  it('retries the first suspended read when its source changes before commit', async () => {
    const calls = deferredEffect<number, string>();
    const change = createEvent<number>();
    const query = createQuery({
      effect: calls.fx,
      source: createStore(0).on(change, (_, n) => n),
      mapParams: (id: number, offset) => id + offset,
    });
    const scope = fork();
    function View() {
      return <span>{useSuspenseQuery(query, 1)}</span>;
    }
    render(
      <Provider value={scope}>
        <Suspense fallback="waiting">
          <View />
          <View />
        </Suspense>
      </Provider>,
    );
    try {
      await waitFor(() => expect(calls.started).toEqual([1]));
      await act(async () => scopeBind(change, { scope })(10));
      await waitFor(() => expect(calls.started).toEqual([1, 11]));
      await act(async () => calls.resolve(1, 'Grace'));
      expect(screen.getAllByText('Grace')).toHaveLength(2);
      await act(async () => calls.resolve(0, 'obsolete'));
      expect(screen.getAllByText('Grace')).toHaveLength(2);
      expect(calls.started).toEqual([1, 11]);
    } finally {
      await act(async () => calls.resolveAll('cleanup'));
    }
  });

  it('reuses a manual load across equivalent source updates and wakes only its own fork', async () => {
    const calls = deferredEffect<number, string>();
    const change = createEvent<number>();
    const seen: number[] = [];
    const query = createQuery({
      effect: calls.fx,
      source: { offset: createStore(0).on(change, (_, n) => n) },
      mapParams: (id: number, { offset }) => {
        seen.push(offset);
        return id + Math.floor(offset / 10);
      },
    });
    const scope = fork();
    const other = fork();
    const manual = scopeBind(query.startAsync, { scope })(1);
    // Restore the ambient scope after the manual load and its suspended sibling.
    const idle = allSettled(scope);
    function View() {
      return <span>{useSuspenseQuery(query, 1)}</span>;
    }
    render(
      <Provider value={scope}>
        <Suspense fallback="waiting">
          <View />
        </Suspense>
      </Provider>,
    );
    try {
      await waitFor(() => expect(calls.started).toEqual([1]));
      await act(async () => scopeBind(change, { scope: other })(20));
      expect(calls.started).toEqual([1]);
      expect(seen).not.toContain(20);

      // Waking once for an equivalent key must not lose the next notification.
      await act(async () => scopeBind(change, { scope })(1));
      await waitFor(() => expect(seen).toContain(1));
      expect(calls.started).toEqual([1]);
      await act(async () => scopeBind(change, { scope })(10));
      await waitFor(() => expect(calls.started).toEqual([1, 2]));
      await act(async () => calls.resolve(1, 'Grace'));
      expect(screen.getByText('Grace')).toBeTruthy();
      await act(async () => calls.resolve(0, 'Ada'));
      await expect(manual).resolves.toBe('Ada');
      await idle;
      expect(screen.getByText('Grace')).toBeTruthy();
      expect(other.getState(query.$status)).toBe('initial');
    } finally {
      await act(async () => calls.resolveAll('cleanup'));
    }
  });

  it('suspends again when the mapped key changes during a refresh', async () => {
    const calls = deferredEffect<number, string>();
    const change = createEvent<number>();
    const query = createQuery({
      effect: calls.fx,
      source: createStore(0).on(change, (_, n) => n),
      mapParams: (id: number, offset) => id + offset,
    });
    function View() {
      return <span>{useSuspenseQuery(query, 1)}</span>;
    }
    render(
      <Suspense fallback="waiting">
        <View />
      </Suspense>,
    );
    await waitFor(() => expect(calls.started).toEqual([1]));
    await act(async () => calls.resolve(0, 'Ada'));
    await act(async () => query.refresh(1));
    expect(screen.queryByText('waiting')).toBeNull();
    await act(async () => change(10));
    await waitFor(() => expect(calls.started).toEqual([1, 1, 11]));
    expect(screen.getByText('waiting')).toBeTruthy();
    await act(async () => calls.resolve(1, 'obsolete'));
    expect(screen.getByText('waiting')).toBeTruthy();
    await act(async () => calls.resolve(2, 'Grace'));
    expect(screen.getByText('Grace')).toBeTruthy();
  });

  it('keeps a loaded sibling on its own result while another key loads', async () => {
    const { calls, query, row } = setup();
    const loaded = query.startAsync(1);
    calls.resolve(0, 'Ada');
    await loaded;
    render(
      <>
        {row(1)}
        {row(2)}
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    expect(screen.getByTestId('user-1').textContent).toBe('Ada');
    expect(screen.queryByTestId('user-2')).toBeNull();
    await act(async () => calls.resolve(1, 'Bob'));
    expect(screen.getByTestId('user-1').textContent).toBe('Ada');
    expect(screen.getByTestId('user-2').textContent).toBe('Bob');
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
  });

  it('reuses a preloaded key when a different key is already pending at mount', async () => {
    const { calls, query, row } = setup();
    const scope = fork();
    const first = allSettled(query.start, { scope, params: 1 });
    calls.resolve(0, 'Ada');
    await first;
    const second = allSettled(query.start, { scope, params: 2 });
    expect(scope.getState(query.$status)).toBe('pending');
    render(
      <Provider value={scope}>
        {row(1)}
        {row(2)}
      </Provider>,
    );
    await act(async () => Promise.resolve());
    expect(calls.started).toEqual([1, 2]);
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('waiting for 2')).toBeTruthy();
    await act(async () => {
      calls.resolve(1, 'Bob');
      await second;
    });
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  it.each(['auto', 'manual', 'both running'] as const)(
    'shows the first matching TAKE_EVERY completion before commit (%s)',
    async (mode) => {
      const { calls, query, row } = setup('TAKE_EVERY');
      const scope = fork();
      const manual = mode === 'auto' ? undefined : allSettled(query.startAsync, { scope, params: 1 });
      const refresh = scopeBind(query.refresh, { scope });
      if (mode === 'both running') refresh(1);
      render(
        <Provider value={scope}>
          {row(1)}
          {row(1)}
        </Provider>,
      );
      await act(async () => Promise.resolve());
      if (mode !== 'both running') refresh(1);
      expect(screen.getAllByText('waiting for 1')).toHaveLength(2);
      expect(calls.started).toEqual([1, 1]);
      await act(async () => calls.resolve(1, 'Grace'));
      expect(scope.getState(query.$inFlight)).toBe(1);
      expect(screen.getAllByText('Grace')).toHaveLength(2);
      await act(async () => {
        calls.resolve(0, 'Ada');
        if (manual) await expect(manual).resolves.toEqual({ status: 'done', value: 'Ada' });
      });
      expect(screen.getAllByText('Ada')).toHaveLength(2);
      expect(calls.started).toEqual([1, 1]);
    },
  );

  it('sends an overlapping failure to the boundary before the first load finishes', async () => {
    const { calls, query, row } = setup('TAKE_EVERY');
    const pending = query.startAsync(1);
    render(<ErrorBoundary>{row(1)}</ErrorBoundary>);
    query.refresh(1);
    await act(async () => calls.reject(1, new Error('offline')));
    expect(screen.getByText('boundary: offline')).toBeTruthy();
    calls.resolve(0, 'Ada');
    await expect(pending).resolves.toBe('Ada');
  });

  it.each(['pending', 'done', 'fail'] as const)(
    'rechecks a %s retry after a first-read failure while the original run is still pending',
    async (retry) => {
      const { calls, query, row } = setup('TAKE_EVERY');
      const scope = fork();
      const refresh = scopeBind(query.refresh, { scope });
      const first = allSettled(query.startAsync, { scope, params: 1 });
      const view = (attempt: number) => (
        <Provider value={scope}>
          <ErrorBoundary key={attempt}>{row(1)}</ErrorBoundary>
        </Provider>
      );
      const ui = render(view(0));
      refresh(1);
      await act(async () => calls.reject(1, new Error('offline')));
      expect(screen.getByText('boundary: offline')).toBeTruthy();

      // A new run for another key is not a retry of the failed read.
      refresh(2);
      ui.rerender(view(1));
      expect(screen.getByText('boundary: offline')).toBeTruthy();
      await act(async () => calls.resolve(2, 'Bob'));
      refresh(1);
      if (retry === 'done') await act(async () => calls.resolve(3, 'Grace'));
      if (retry === 'fail') await act(async () => calls.reject(3, new Error('unavailable')));
      ui.rerender(view(2));
      if (retry === 'pending') {
        expect(screen.getByText('waiting for 1')).toBeTruthy();
        await act(async () => calls.resolve(3, 'Grace'));
      }
      expect(screen.getByText(retry === 'fail' ? 'boundary: unavailable' : 'Grace')).toBeTruthy();
      expect(scope.getState(query.$inFlight)).toBe(1);
      await act(async () => {
        calls.resolve(0, 'Ada');
        await expect(first).resolves.toEqual({ status: 'done', value: 'Ada' });
      });
      if (retry !== 'fail') expect(screen.getByText('Ada')).toBeTruthy();
      expect(calls.started).toEqual([1, 1, 2, 1]);
    },
  );

  it('shares and releases the first-read watch without joining another fork or key', async () => {
    const { calls, query, row } = setup('TAKE_EVERY');
    const { $activeRuns } = query.__.suspense;
    // A root watch receives updates from forks too. Count only test-time graph links.
    const count = () =>
      ($activeRuns.updates as unknown as { graphite: { next: unknown[] } }).graphite.next.length;
    const before = count();
    const first = query.startAsync(1);
    const second = query.startAsync(2);
    render(
      <>
        {row(1)}
        {row(2)}
      </>,
    );
    expect(count()).toBe(before + 1);
    const other = fork({ handlers: [[query.effect, () => 'foreign']] });
    await act(async () => {
      await Promise.all([1, 2].map((params) => allSettled(query.refresh, { scope: other, params })));
    });
    expect(screen.getByText('waiting for 1')).toBeTruthy();
    expect(screen.getByText('waiting for 2')).toBeTruthy();
    query.refresh(1);
    await act(async () => calls.resolve(2, 'Grace'));
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(screen.getByText('waiting for 2')).toBeTruthy();
    expect(count()).toBe(before + 1);
    // Only the original startAsync callback remains on the slower request.
    expect($activeRuns.getState()[0].callers).toHaveLength(1);
    await act(async () => calls.resolve(1, 'Bob'));
    await expect(second).resolves.toBe('Bob');
    expect(count()).toBe(before);
    await act(async () => calls.resolve(0, 'Ada'));
    await expect(first).resolves.toBe('Ada');
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  it('keeps waiting for its mapped key after the same ID completes for another source', async () => {
    const calls = deferredEffect<string, string>();
    const change = createEvent<string>();
    const query = createQuery({
      concurrency: 'TAKE_EVERY',
      effect: calls.fx,
      source: createStore('en').on(change, (_, next) => next),
      mapParams: (id: number, lang) => lang + '/' + id,
    });
    function View() {
      return <span>{useSuspenseQuery(query, 7)}</span>;
    }
    query.start(7);
    render(
      <Suspense fallback="waiting">
        <View />
      </Suspense>,
    );
    await act(async () => {
      change('ru');
      query.refresh(7);
      change('en');
      calls.resolve(1, 'Russian');
    });
    expect(screen.getByText('waiting')).toBeTruthy();
    query.refresh(7);
    await act(async () => calls.resolve(2, 'English'));
    expect(screen.getByText('English')).toBeTruthy();
    await act(async () => calls.resolve(0, 'Late'));
    expect(screen.getByText('Late')).toBeTruthy();
    expect(calls.started).toEqual(['en/7', 'ru/7', 'en/7']);
  });

  it('joins a pending refresh of the same key on first mount', async () => {
    const { calls, query, row } = setup();
    const first = query.startAsync(1);
    calls.resolve(0, 'Ada');
    await first;
    query.refresh(1);
    render(row(1));
    expect(screen.getByText('waiting for 1')).toBeTruthy();
    expect(screen.queryByText('Ada')).toBeNull();
    await act(async () => calls.resolve(1, 'Grace'));
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(calls.started).toEqual([1, 1]);
  });

  it('keeps a hydrated failure in its own boundary when a sibling is pending at mount', async () => {
    const { calls, query, row } = setup();
    const server = fork({
      handlers: [
        [
          query.effect,
          () => {
            throw new Error('missing');
          },
        ],
      ],
    });
    await allSettled(query.start, { scope: server, params: 1 });
    const scope = fork({ values: JSON.parse(JSON.stringify(serialize(server))) });
    const second = allSettled(query.start, { scope, params: 2 });
    expect(scope.getState(query.$error)).toBeNull();
    render(
      <Provider value={scope}>
        <ErrorBoundary>{row(1)}</ErrorBoundary>
        <ErrorBoundary>{row(2)}</ErrorBoundary>
      </Provider>,
    );
    expect(screen.getByText('boundary: missing')).toBeTruthy();
    expect(screen.getByText('waiting for 2')).toBeTruthy();
    await act(async () => {
      calls.resolve(0, 'Bob');
      await second;
    });
    expect(calls.started).toEqual([2]);
    expect(screen.getByText('Bob')).toBeTruthy();
    expect(query.$data.getState()).toBeNull();
  });

  it('shares one load per key and accepts reverse-order sibling results', async () => {
    const { calls, row } = setup();
    render(
      <>
        {row(1)}
        {row(2)}
        {row(1)}
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => calls.resolve(1, 'Bob'));
    expect(screen.getByText('Bob')).toBeTruthy();
    await act(async () => calls.resolve(0, 'Ada'));
    expect(screen.getAllByText('Ada')).toHaveLength(2);
    expect(screen.getByText('Bob')).toBeTruthy();
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
  });

  it('switches params while suspended without showing the late result', async () => {
    const { calls, row } = setup();
    const ui = render(row(1));
    await waitFor(() => expect(calls.started).toEqual([1]));
    ui.rerender(row(2));
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => calls.resolve(1, 'Bob'));
    await act(async () => calls.resolve(0, 'Ada'));
    expect(screen.getByTestId('user-2').textContent).toBe('Bob');
    expect(screen.queryByText('Ada')).toBeNull();
    expect(calls.started).toHaveLength(2);
  });

  it('only reuses JSON hydration for the matching params and fork', async () => {
    const { calls, query, row } = setup();
    async function hydrated(value: string) {
      const scope = fork({ handlers: [[query.effect, () => value]] });
      await allSettled(query.start, { scope, params: 1 });
      return fork({ values: JSON.parse(JSON.stringify(serialize(scope))) });
    }
    const a = await hydrated('a1');
    const b = await hydrated('b1');
    render(
      <>
        <Provider value={a}>
          {row(1)}
          {row(2)}
        </Provider>
        <Provider value={b}>
          {row(1)}
          {row(2)}
        </Provider>
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([2, 2]));
    expect(screen.getByText('a1')).toBeTruthy();
    expect(screen.getByText('b1')).toBeTruthy();
    await act(async () => calls.resolve(1, 'b2'));
    expect(screen.getByText('b2')).toBeTruthy();
    expect(screen.getByText('waiting for 2')).toBeTruthy();
    await act(async () => calls.resolve(0, 'a2'));
    for (const name of ['a1', 'a2', 'b1', 'b2']) expect(screen.getByText(name)).toBeTruthy();
    expect(calls.started).toHaveLength(2);
  });

  it('restarts only the cancelled key without waiting for an abandoned transport', async () => {
    const { calls, query, row } = setup();
    const scope = fork();
    const ui = render(<Provider value={scope}>{row(1)}</Provider>);
    await waitFor(() => expect(calls.started).toEqual([1]));
    await act(async () => calls.resolve(0, 'Ada'));
    ui.rerender(<Provider value={scope}>{row(2)}</Provider>);
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => scopeBind(query.cancel, { scope })());
    await waitFor(() => expect(calls.started).toEqual([1, 2, 2]));
    await act(async () => calls.resolve(2, 'Bob'));
    await act(async () => calls.resolve(1, 'obsolete'));
    expect(screen.getByTestId('user-2').textContent).toBe('Bob');
  });

  it('does not throw one sibling’s error into the other boundary', async () => {
    const { calls, row } = setup();
    render(
      <>
        <ErrorBoundary>{row(1)}</ErrorBoundary>
        <ErrorBoundary>{row(2)}</ErrorBoundary>
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => calls.reject(0, new Error('first only')));
    await act(async () => calls.resolve(1, 'Bob'));
    expect(screen.getAllByText('boundary: first only')).toHaveLength(1);
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  it.each(['successful', 'failed'] as const)(
    'keeps a %s refresh while a second key delays the first commit',
    async (outcome) => {
      const { calls, query } = setup('TAKE_EVERY');
      const scope = fork();
      const first = allSettled(query.start, { scope, params: 1 });
      calls.resolve(0, 'Ada');
      await first;
      function Both() {
        const a = useSuspenseQuery(query, 1);
        const b = useSuspenseQuery(query, 2);
        return (
          <span>
            {a} and {b}
          </span>
        );
      }
      render(
        <Provider value={scope}>
          <ErrorBoundary>
            <Suspense fallback="waiting">
              <Both />
            </Suspense>
          </ErrorBoundary>
        </Provider>,
      );
      await waitFor(() => expect(calls.started).toEqual([1, 2]));
      scopeBind(query.refresh, { scope })(1);
      await act(async () => {
        if (outcome === 'successful') calls.resolve(2, 'Grace');
        else calls.reject(2, new Error('offline'));
      });
      expect(screen.getByText('waiting')).toBeTruthy();
      await act(async () => calls.resolve(1, 'Bob'));
      expect(screen.getByText(outcome === 'successful' ? 'Grace and Bob' : 'boundary: offline')).toBeTruthy();
      expect(calls.started).toEqual([1, 2, 1]);
      expect(scope.getState(query.$data)).toBe('Bob');
    },
  );

  it('cancels abandoned retry timers only in the reset scope', async () => {
    const query = createQuery({ handler: (id: number) => 'user-' + id });
    const first = fork();
    const other = fork();
    const count = observerCount(query.__.suspense.$snapshot.updates);
    const before = count();
    const blocked = new Promise<never>(() => {});
    function View({ id }: { id: number }): never {
      useSuspenseQuery(query, id);
      throw blocked;
    }
    await query.startAsync(1);
    for (const scope of [first, other]) await allSettled(query.start, { scope, params: 1 });
    vi.useFakeTimers();
    try {
      const timers = vi.getTimerCount();
      for (const scope of [first, other, undefined]) {
        const view = (
          <Suspense fallback="waiting">
            <View id={1} />
          </Suspense>
        );
        render(scope ? <Provider value={scope}>{view}</Provider> : view).unmount();
      }
      await allSettled(query.start, { scope: first, params: 2 });
      render(
        <Provider value={first}>
          <Suspense fallback="waiting">
            <View id={2} />
          </Suspense>
        </Provider>,
      ).unmount();
      // One observer per scope, one deadline per retained key.
      expect(count()).toBe(before + 3);
      expect(vi.getTimerCount()).toBe(timers + 4);
      scopeBind(query.reset, { scope: first })();
      expect(count()).toBe(before + 2);
      expect(vi.getTimerCount()).toBe(timers + 2);
      query.reset();
      expect(count()).toBe(before + 1);
      expect(vi.getTimerCount()).toBe(timers + 1);
      expect(other.getState(query.$data)).toBe('user-1');
      vi.advanceTimersByTime(30_000);
      expect(count()).toBe(before);
      expect(vi.getTimerCount()).toBe(timers);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the old observer while a second key is suspended and retries after reset', async () => {
    const { query, calls } = setup('TAKE_EVERY');
    const scope = fork();
    const count = observerCount(query.__.suspense.$snapshot.updates);
    const before = count();
    const preload = allSettled(query.start, { scope, params: 1 });
    calls.resolve(0, 'old');
    await preload;
    function Both() {
      const a = useSuspenseQuery(query, 1);
      const b = useSuspenseQuery(query, 2);
      return (
        <span>
          {a} and {b}
        </span>
      );
    }
    const ui = render(
      <Provider value={scope}>
        <Suspense fallback="waiting">
          <Both />
        </Suspense>
      </Provider>,
    );
    try {
      await waitFor(() => expect(calls.started).toEqual([1, 2]));
      expect(count()).toBe(before + 1);
      await act(async () => scopeBind(query.reset, { scope })());
      await waitFor(() => expect(calls.started).toEqual([1, 2, 1]));
      expect(count()).toBe(before);
      await act(async () => calls.resolve(2, 'Ada'));
      await waitFor(() => expect(calls.started).toEqual([1, 2, 1, 2]));
      expect(count()).toBe(before + 1);
      await act(async () => calls.resolve(1, 'obsolete'));
      expect(ui.container.textContent).toBe('waiting');
      await act(async () => calls.resolve(3, 'Bob'));
      expect(ui.container.textContent).toBe('Ada and Bob');
    } finally {
      ui.unmount();
      await act(async () => calls.resolveAll('cleanup'));
    }
    expect(count()).toBe(before);
  });

  it.each(['absent', 'leaves', 'stays'] as const)(
    'expires an abandoned render when a mounted reader is %s',
    async (reader) => {
      const { calls, query, row } = setup();
      const first = query.startAsync(1);
      calls.resolve(0, 'Ada');
      await first;
      const count = observerCount(query.__.suspense.$snapshot.updates);
      const before = count();
      const blocked = new Promise<never>(() => {});
      function View(): never {
        useSuspenseQuery(query, 1);
        throw blocked;
      }
      vi.useFakeTimers();
      try {
        const mounted = reader === 'absent' ? undefined : render(row(1));
        const ui = render(
          <Suspense fallback="waiting">
            <View />
          </Suspense>,
        );
        ui.unmount();
        if (reader === 'leaves') mounted?.unmount();
        vi.advanceTimersByTime(29_999);
        expect(count()).toBe(before + 1);
        vi.advanceTimersByTime(1);
        if (reader === 'stays') {
          expect(count()).toBe(before + 1);
          mounted?.unmount();
        }
        expect(count()).toBe(before);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('keeps a preloaded result through a shared boundary retry before the first commit', async () => {
    const { calls, query } = setup();
    const loaded = query.startAsync(1);
    calls.resolve(0, 'Ada');
    await loaded;
    function Both() {
      const a = useSuspenseQuery(query, 1);
      const b = useSuspenseQuery(query, 2);
      return (
        <span>
          {a} and {b}
        </span>
      );
    }
    render(
      <Suspense fallback="loading">
        <Both />
      </Suspense>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => calls.resolve(1, 'Bob'));
    expect(calls.started).toEqual([1, 2]);
    expect(screen.getByText('Ada and Bob')).toBeTruthy();
  });

  it('shares structurally equal keys and waits for the scoped enabled gate', async () => {
    const calls = deferredEffect<{ id: number; page: number }, string>();
    const enable = createEvent();
    const query = createQuery({ enabled: createStore(false).on(enable, () => true), effect: calls.fx });
    function View() {
      const a = useSuspenseQuery(query, { id: 1, page: 2 });
      const b = useSuspenseQuery(query, { page: 2, id: 1 });
      return (
        <span>
          {a} and {b}
        </span>
      );
    }
    const scope = fork();
    render(
      <Provider value={scope}>
        <Suspense fallback="loading">
          <View />
        </Suspense>
      </Provider>,
    );
    expect(calls.started).toHaveLength(0);
    await act(async () => scopeBind(enable, { scope })());
    await waitFor(() => expect(calls.started).toEqual([{ id: 1, page: 2 }]));
    await act(async () => calls.resolve(0, 'Ada'));
    expect(screen.getByText('Ada and Ada')).toBeTruthy();
    expect(calls.started).toHaveLength(1);
  });

  it.each(['locked', 'disabled'])('ignores fork updates while the root is %s', async (gate) => {
    const barrier = createBarrier({ active: gate === 'locked' });
    const enable = createEvent();
    const change = createEvent<string>();
    const map = vi.fn((id: number, lang: string) => lang + '/' + id);
    const calls: string[] = [];
    const query = createQuery({
      barrier,
      enabled: createStore(gate === 'locked').on(enable, () => true),
      source: createStore('en').on(change, (_, v) => v),
      mapParams: map,
      effect: createEffect((key: string) => {
        calls.push(key);
        return key;
      }),
    });
    const count = observerCount(query.reset);
    const initial = count();
    let renders = 0;
    function View() {
      renders++;
      return <span>{useSuspenseQuery(query, 7)}</span>;
    }
    await act(async () => {
      render(
        <Suspense fallback="waiting">
          <View />
        </Suspense>,
      );
    });
    const before = renders;
    map.mockClear();
    const scope = fork();
    await act(async () => {
      await allSettled(query.reset, { scope });
      await allSettled(change, { scope, params: 'fr' });
      await allSettled(enable, { scope });
      await allSettled(barrier.unlock, { scope });
    });
    expect(renders).toBe(before);
    expect(map).not.toHaveBeenCalled();
    await act(async () => query.reset());
    expect(renders).toBeGreaterThan(before);
    expect(count()).toBe(initial + 1);
    await act(async () => change('ru'));
    if (gate === 'locked') expect(map).not.toHaveBeenCalled();
    else expect(map).toHaveBeenLastCalledWith(7, 'ru');
    expect(calls).toEqual([]);
    await act(async () => (gate === 'locked' ? barrier.unlock() : enable()));
    expect(screen.getByText('ru/7')).toBeTruthy();
    expect(calls).toEqual(['ru/7']);
    expect(count()).toBe(initial);
  });

  it('only retries a pending root read on root source changes', async () => {
    const calls = deferredEffect<number, string>();
    const change = createEvent<number>();
    const map = vi.fn((id: number, offset: number) => id + offset);
    const query = createQuery({
      effect: calls.fx,
      source: createStore(0).on(change, (_, n) => n),
      mapParams: map,
    });
    const count = observerCount(query.__.suspense.$mapSrc.updates);
    const initial = count();
    function View() {
      return <span>{useSuspenseQuery(query, 1)}</span>;
    }
    render(
      <Suspense fallback="waiting">
        <View />
      </Suspense>,
    );
    try {
      await waitFor(() => expect(calls.started).toEqual([1]));
      map.mockClear();
      await act(async () => allSettled(change, { scope: fork(), params: 20 }));
      expect(map).not.toHaveBeenCalled();
      await act(async () => change(10));
      expect(calls.started).toEqual([1, 11]);
      await act(async () => calls.resolve(1, 'Grace'));
      expect(screen.getByText('Grace')).toBeTruthy();
      await act(async () => calls.resolve(0, 'obsolete'));
      expect(count()).toBe(initial);
    } finally {
      await act(async () => calls.resolveAll('cleanup'));
    }
  });

  async function disabledReader(barrier?: ReturnType<typeof createBarrier>) {
    const enabled = createStore(true);
    const locale = createStore('en');
    const calls: string[] = [];
    const mapped: string[] = [];
    const query = createQuery({
      enabled,
      barrier,
      source: locale,
      mapParams: (id: number, lang) => {
        mapped.push(lang);
        return lang + '/' + id;
      },
      effect: createEffect((key: string) => {
        calls.push(key);
        return key;
      }),
    });
    const scope = fork();
    await allSettled(query.start, { scope, params: 7 });
    await allSettled(enabled, { scope, params: false });
    await allSettled(locale, { scope, params: 'ru' });
    function View() {
      return <span>{useSuspenseQuery(query, 7)}</span>;
    }
    render(
      <Provider value={scope}>
        <Suspense fallback="waiting">
          <View />
        </Suspense>
      </Provider>,
    );
    return { scope, enabled, locale, query, calls, mapped };
  }

  it('rechecks a disabled read when its source returns to a preloaded key', async () => {
    const { scope, enabled, locale, calls, mapped } = await disabledReader();
    const other = fork();
    const switchLocale = (lang: string, target = scope) =>
      act(async () => {
        await allSettled(locale, { scope: target, params: lang });
      });
    expect(screen.getByText('waiting')).toBeTruthy();
    const before = mapped.length;
    await switchLocale('fr', other);
    expect(mapped).toHaveLength(before);
    await switchLocale('de');
    expect(mapped).toContain('de');
    expect(screen.getByText('waiting')).toBeTruthy();
    await switchLocale('en');
    expect(screen.getByText('en/7')).toBeTruthy();
    expect(scope.getState(enabled)).toBe(false);
    expect(calls).toEqual(['en/7']);
  });

  it('waits for unlock before reusing a matching key while still disabled', async () => {
    const barrier = createBarrier();
    const { scope, enabled, locale, calls, mapped } = await disabledReader(barrier);
    await act(async () => scopeBind(barrier.lock, { scope })());
    const before = mapped.length;
    await act(async () => {
      await allSettled(locale, { scope, params: 'en' });
    });
    expect(mapped).toHaveLength(before);
    expect(screen.getByText('waiting')).toBeTruthy();
    await act(async () => scopeBind(barrier.unlock, { scope })());
    expect(screen.getByText('en/7')).toBeTruthy();
    expect(scope.getState(enabled)).toBe(false);
    expect(calls).toEqual(['en/7']);
  });

  it('forgets a preloaded key on reset and waits for enablement after unlock', async () => {
    const barrier = createBarrier();
    const { scope, enabled, locale, query, calls } = await disabledReader(barrier);
    await act(async () => scopeBind(barrier.lock, { scope })());
    await act(async () => scopeBind(query.reset, { scope })());
    await act(async () => scopeBind(barrier.unlock, { scope })());
    await act(async () => {
      await allSettled(locale, { scope, params: 'en' });
    });
    expect(screen.getByText('waiting')).toBeTruthy();
    expect(calls).toEqual(['en/7']);
    await act(async () => {
      await allSettled(enabled, { scope, params: true });
    });
    expect(screen.getByText('en/7')).toBeTruthy();
    expect(calls).toEqual(['en/7', 'en/7']);
  });

  it.each(['lock', 'disable'] as const)(
    'rechecks a %s between render and automatic start before assigning a caller to a key',
    async (gate) => {
      const scope = fork();
      const barrier = createBarrier();
      const toggle = createEvent<boolean>();
      const change = createEvent<string>();
      const calls: string[] = [];
      const lifecycle: string[] = [];
      const query = createQuery({
        barrier,
        enabled: createStore(true).on(toggle, (_, next) => next),
        source: createStore('en').on(change, (_, next) => next),
        mapParams: (id: number, lang) => lang + '/' + id,
        effect: createEffect((key: string) => {
          calls.push(key);
          return key;
        }),
      });
      query.started.watch(() => lifecycle.push('start'));
      query.finished.skip.watch(() => lifecycle.push('skip'));
      function View() {
        return <span>{useSuspenseQuery(query, 7)}</span>;
      }
      render(
        <Provider value={scope}>
          <Suspense fallback="waiting">
            <View />
          </Suspense>
        </Provider>,
      );
      // Change eligibility before the first render's microtask can register a caller.
      if (gate === 'lock') scopeBind(barrier.lock, { scope })();
      else scopeBind(toggle, { scope })(false);
      await act(async () => Promise.resolve());
      await act(async () => scopeBind(change, { scope })('ru'));
      expect(screen.getByText('waiting')).toBeTruthy();
      expect(calls).toEqual([]);

      await act(async () => {
        if (gate === 'lock') await allSettled(barrier.unlock, { scope });
        else await allSettled(toggle, { scope, params: true });
      });
      expect(screen.getByText('ru/7')).toBeTruthy();
      await act(async () => scopeBind(change, { scope })('en'));
      expect(calls).toEqual(['ru/7', 'en/7']);
      expect(screen.getByText('en/7')).toBeTruthy();
      expect(lifecycle).toEqual(['start', 'start']);
      expect(query.$status.getState()).toBe('initial');
    },
  );

  it('joins a matching manual start between render and the scheduled auto-start', async () => {
    const { calls, query, row } = setup();
    render(row(1));
    query.start(1);
    await act(async () => calls.resolve(0, 'Ada'));
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(calls.started).toEqual([1]);
  });

  it('keeps separate public params when mapData uses them and effect params match', async () => {
    const calls = deferredEffect<number, string>();
    const query = createQuery({
      effect: calls.fx,
      mapParams: (key: string) => Number(key),
      mapData: ({ params, result }) => params + ' ' + result,
    });
    function View({ id }: { id: string }) {
      return <span>{useSuspenseQuery(query, id)}</span>;
    }
    render(
      <>
        <Suspense fallback="one">
          <View id="1" />
        </Suspense>
        <Suspense fallback="two">
          <View id="01" />
        </Suspense>
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 1]));
    await act(async () => calls.resolveAll('Ada'));
    expect(screen.getByText('1 Ada')).toBeTruthy();
    expect(screen.getByText('01 Ada')).toBeTruthy();
  });

  it('joins a manual load and forgets both keys on reset', async () => {
    const { calls, query, row } = setup();
    query.start(1);
    render(
      <>
        {row(1)}
        {row(2)}
      </>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 2]));
    await act(async () => {
      calls.resolve(0, 'Ada');
      calls.resolve(1, 'Bob');
    });
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
    await act(async () => query.reset());
    await waitFor(() => expect(calls.started).toEqual([1, 2, 1, 2]));
    await act(async () => {
      calls.resolve(2, 'new Ada');
      calls.resolve(3, 'new Bob');
    });
    expect(screen.getByText('new Ada')).toBeTruthy();
    expect(screen.getByText('new Bob')).toBeTruthy();
  });

  it('uses the mapped params captured for a failure even after the source changes', async () => {
    const calls = deferredEffect<number, string>();
    const change = createEvent<number>();
    const query = createQuery({
      effect: calls.fx,
      source: createStore(0).on(change, (_, n) => n),
      mapParams: (id: number, offset) => id + offset,
    });
    const pending = query.startAsync(1);
    calls.reject(0, new Error('old source'));
    await expect(pending).rejects.toThrow('old source');
    change(10);
    function View() {
      return <span>{useSuspenseQuery(query, 1)}</span>;
    }
    render(
      <ErrorBoundary>
        <Suspense fallback="loading">
          <View />
        </Suspense>
      </ErrorBoundary>,
    );
    await waitFor(() => expect(calls.started).toEqual([1, 11]));
    await act(async () => calls.resolve(1, 'new source'));
    expect(screen.getByText('new source')).toBeTruthy();
  });
});
