// @vitest-environment happy-dom
import { allSettled } from 'effector';
import { Provider } from 'effector-react';
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { appStarted, createAppScope, usersQuery } from '../examples/vite-users';
import { App } from '../examples/vite-app';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it('boots once outside React and retries a failed request in the same scope', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json([{ id: 1, name: 'Ada' }]));
  vi.stubGlobal('fetch', fetch);
  const scope = createAppScope();
  const other = createAppScope();
  await allSettled(appStarted, { scope });
  const view = render(
    <StrictMode>
      <Provider value={scope}>
        <App />
      </Provider>
    </StrictMode>,
  );
  expect(fetch).toHaveBeenCalledOnce();
  await act(async () => {
    fireEvent.click(view.getByText('Retry'));
    await allSettled(scope);
  });
  expect(view.getByText('Ada')).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(other.getState(usersQuery.$data)).toBeNull();
  expect(usersQuery.$data.getState()).toBeNull();
  expect(scope.getState(usersQuery.$status)).toBe('done');
  expect(localStorage.length).toBe(0);
});

it('only shares fresh directory rows when browser storage is enabled', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1000);
  let id = 0;
  const fetch = vi.fn(async () => Response.json([{ id: ++id, name: 'User' }]));
  vi.stubGlobal('fetch', fetch);
  async function boot(persist: boolean) {
    const scope = createAppScope(persist);
    await allSettled(appStarted, { scope });
    return scope.getState(usersQuery.$data)?.[0].id;
  }
  expect(await boot(true)).toBe(1);
  expect(await boot(true)).toBe(1);
  expect(await boot(false)).toBe(2);
  vi.setSystemTime(62_000);
  expect(await boot(true)).toBe(3);
  expect(fetch).toHaveBeenCalledTimes(3);
});
