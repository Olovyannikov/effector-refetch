// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { allSettled, createEffect, fork, serialize } from 'effector';
import { Provider, useUnit } from 'effector-react';
import { createQuery, $queryServer } from '../src';
import { useQuery } from '../src/react';
import { deferredEffect } from './support/harness';

describe('useQuery (React binding)', () => {
  afterEach(() => cleanup());

  it('mounts fresh JSON data without a duplicate request and refetches an expired snapshot', async () => {
    let calls = 0;
    const query = createQuery({
      name: 'mounted',
      handler: (id: number) => id + ++calls,
      cache: { staleAfter: 60_000 },
    });
    function View() {
      const { data } = useQuery(query, { refetchOnMount: true });
      return <span>{data}</span>;
    }
    const server = fork({ values: [[$queryServer, true]] });
    await allSettled(query.start, { scope: server, params: 10 });
    const values = JSON.parse(JSON.stringify(serialize(server)));
    const fresh = render(
      <Provider value={fork({ values })}>
        <View />
      </Provider>,
    );
    expect(fresh.getByText('11')).toBeTruthy();
    expect(calls).toBe(1);
    fresh.unmount();

    const expired = fork({ values: { ...values, 'er/mounted/$stale': Date.now() - 1 } });
    render(
      <Provider value={expired}>
        <View />
      </Provider>,
    );
    await screen.findByText('12');
    expect(calls).toBe(2);
  });

  it('binds query writes from useQuery and useUnit to the provider', async () => {
    const query = createQuery({ handler: async () => 0, initialData: 0 });
    const scope = fork();
    function View() {
      const { setData, updateData, data } = useQuery(query);
      const units = useUnit(query);
      return (
        <button
          onClick={() => {
            setData(1);
            updateData((prev) => prev + 1);
            units.updateData((prev) => prev * 2);
          }}
        >
          {data}
        </button>
      );
    }
    render(
      <Provider value={scope}>
        <View />
      </Provider>,
    );
    const button = screen.getByRole('button');
    await act(async () => button.click());
    expect(button.textContent).toBe('4');
    expect(scope.getState(query.$data)).toBe(4);
    expect(query.$data.getState()).toBe(0);
  });

  it('reflects query state and binds triggers to the scope', async () => {
    const fx = createEffect(async (id: number) => `user-${id}`);
    const query = createQuery({ effect: fx });

    function View() {
      const { data, status, isPending, isInitialLoading, isRefetching, dataParams, errorParams } =
        useQuery(query);
      const load = isInitialLoading ? 'first' : isRefetching ? 'refetch' : 'idle';
      return (
        <div>
          <span data-testid="status">{isPending ? 'pending' : status}</span>
          <span data-testid="data">{data ?? 'null'}</span>
          <span data-testid="load">{load}</span>
          <span data-testid="owners">
            {String(dataParams)}/{String(errorParams)}
          </span>
        </div>
      );
    }

    const scope = fork();
    render(
      <Provider value={scope}>
        <View />
      </Provider>,
    );

    expect(screen.getByTestId('status').textContent).toBe('initial');
    expect(screen.getByTestId('data').textContent).toBe('null');

    await act(async () => {
      await allSettled(query.start, { scope, params: 7 });
    });

    expect(screen.getByTestId('status').textContent).toBe('done');
    expect(screen.getByTestId('data').textContent).toBe('user-7');
    expect(screen.getByTestId('owners').textContent).toBe('7/null');
  });

  it('reports the active call count and effect execution in the provided scope', async () => {
    const calls = deferredEffect<number, string>();
    const query = createQuery({ effect: calls.fx, concurrency: 'TAKE_EVERY' });
    const scope = fork();
    function View() {
      const { inFlight, fetching, start } = useQuery(query);
      return (
        <button onClick={() => start(1)}>
          {inFlight}/{String(fetching)}
        </button>
      );
    }
    render(
      <Provider value={scope}>
        <View />
      </Provider>,
    );
    const button = screen.getByRole('button');
    expect(button.textContent).toBe('0/false');
    act(() => {
      button.click();
      button.click();
    });
    expect(button.textContent).toBe('2/true');
    await act(async () => calls.resolve(0, 'first'));
    expect(button.textContent).toBe('1/true');
    await act(async () => calls.resolve(1, 'second'));
    expect(button.textContent).toBe('0/false');
  });

  it('triggers fired from the component update the scoped state', async () => {
    const fx = createEffect(async (id: number) => id * 10);
    const query = createQuery({ effect: fx });

    let startFn: (id: number) => void = () => {};
    function View() {
      const { data, start } = useQuery(query);
      startFn = start;
      return <span data-testid="data">{String(data ?? 'null')}</span>;
    }

    const scope = fork();
    render(
      <Provider value={scope}>
        <View />
      </Provider>,
    );

    await act(async () => {
      startFn(4);
    });

    await waitFor(() => expect(screen.getByTestId('data').textContent).toBe('40'));
    expect(scope.getState(query.$data)).toBe(40);
  });

  it('useUnit(query) works directly via the @@unitShape protocol', async () => {
    let calls = 0;
    const fx = createEffect(async (id: number) => {
      calls++;
      return `v${id}-${calls}`;
    });
    const query = createQuery({ effect: fx });

    let refetchFn: (id: number) => void = () => {};
    function View() {
      // exactly the shape the user asked for
      const { pending, refetch, data } = useUnit(query);
      refetchFn = refetch;
      return <span data-testid="cell">{`${pending ? 'pending' : 'idle'}:${data ?? 'null'}`}</span>;
    }

    const scope = fork();
    render(
      <Provider value={scope}>
        <View />
      </Provider>,
    );

    expect(screen.getByTestId('cell').textContent).toBe('idle:null');

    await act(async () => {
      await allSettled(query.start, { scope, params: 1 });
    });
    expect(screen.getByTestId('cell').textContent).toBe('idle:v1-1');

    // refetch fired from the component re-runs the effect
    await act(async () => {
      refetchFn(1);
    });
    await waitFor(() => expect(screen.getByTestId('cell').textContent).toBe('idle:v1-2'));
    expect(calls).toBe(2);
  });
});
