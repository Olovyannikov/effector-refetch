import { allSettled, createEffect, fork, scopeBind } from 'effector';
import { historyAdapter } from '@effector/router';
import { createMemoryHistory } from 'history';
import { createMemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { createUserRoute } from '../examples/react-router';
import * as atomic from '../examples/atomic-router';
import * as effector from '../examples/effector-user-route';

afterEach(() => vi.unstubAllGlobals());

function navigation(id: string) {
  const controller = new AbortController();
  const request = new Request('https://app.test/users/' + id, { signal: controller.signal });
  return { args: { request, params: { id } }, abort: () => controller.abort() };
}

function pendingFetch() {
  const calls: { signal: AbortSignal; respond: (response: Response) => void }[] = [];
  vi.stubGlobal(
    'fetch',
    (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise<Response>((resolve, reject) => {
        calls.push({ signal, respond: resolve });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  return calls;
}

it('skips invalid or already aborted loads without cancelling the active one', async () => {
  const calls = pendingFetch();
  const { loader } = createUserRoute(fork());
  const first = loader(navigation('1').args);
  const old = navigation('2');
  old.abort();
  await expect(loader(old.args)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(loader(navigation('bad').args)).rejects.toMatchObject({ status: 400 });
  expect(calls).toHaveLength(1);
  expect(calls[0].signal.aborted).toBe(false);
  calls[0].respond(Response.json({ id: 1, name: 'Alice' }));
  await expect(first).resolves.toMatchObject({ id: 1 });
});

it('returns its own result without waiting for unrelated work and reuses a fresh entry', async () => {
  const scope = fork();
  const { loader } = createUserRoute(scope);
  let release!: () => void;
  const work = createEffect(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const pending = scopeBind(work, { scope })();
  const user = { id: 2, name: 'Alice' };
  const fetch = vi.fn(async () => Response.json(user));
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(loader(navigation('2').args)).resolves.toEqual(user);
    await expect(loader(navigation('2').args)).resolves.toEqual(user);
    expect(fetch).toHaveBeenCalledOnce();
    expect(scope.getState(work.pending)).toBe(true);
  } finally {
    release();
    await pending;
  }
});

it('detaches superseded signals and keeps the current abort handler in each fork', async () => {
  const calls = pendingFetch();
  const a = createUserRoute(fork());
  const b = createUserRoute(fork());
  const old = navigation('1');
  const current = navigation('2');
  const first = a.loader(old.args);
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const second = a.loader(current.args);
  old.abort();
  const other = b.loader(navigation('2').args);
  await expect(first).rejects.toMatchObject({ reason: 'superseded' });
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  expect(calls.map((c) => c.signal.aborted)).toEqual([true, false, false]);
  current.abort();
  await expect(second).rejects.toMatchObject({ reason: 'cancelled' });
  expect(calls.map((c) => c.signal.aborted)).toEqual([true, true, false]);
  calls[2].respond(Response.json({ id: 2, name: 'Bob' }));
  await expect(other).resolves.toMatchObject({ name: 'Bob' });
});

it('surfaces HTTP failures to React Router instead of rendering stale data', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ error: 'missing' }, { status: 404 }));
  const router = createMemoryRouter([{ path: '/' }, createUserRoute(fork())], { initialEntries: ['/'] });
  try {
    await router.navigate('/users/3');
    expect(Object.values(router.state.errors ?? {})).toMatchObject([{ kind: 'http', status: 404 }]);
  } finally {
    router.dispose();
  }
});

it('starts the atomic-router example from history and follows parameter changes', async () => {
  const scope = fork();
  const history = createMemoryHistory({ initialEntries: ['/users/1'] });
  await allSettled(atomic.router.setHistory, { scope, params: history });
  expect(scope.getState(atomic.userQuery.$data)?.id).toBe('1');
  history.push('/users/2');
  await allSettled(scope);
  expect(scope.getState(atomic.userQuery.$data)?.id).toBe('2');
  history.push('/');
  await allSettled(scope);
  expect(scope.getState(atomic.userQuery.$data)).toBeNull();
});

it('starts the @effector/router example from its adapter and resets when leaving', async () => {
  const scope = fork();
  const history = createMemoryHistory({ initialEntries: ['/users/1'] });
  await allSettled(effector.router.setHistory, { scope, params: historyAdapter(history) });
  expect(scope.getState(effector.userQuery.$data)?.id).toBe('1');
  await allSettled(effector.userRoute.open, { scope, params: { params: { id: '2' } } });
  expect(scope.getState(effector.userQuery.$data)?.id).toBe('2');
  await allSettled(effector.homeRoute.open, { scope, params: {} });
  expect(scope.getState(effector.userQuery.$data)).toBeNull();
});
