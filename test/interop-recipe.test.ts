import { allSettled } from 'effector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApolloClient, gql, HttpLink, InMemoryCache } from '@apollo/client/core';
import { apolloHandler } from '../src/apollo';
import * as apollo from '../examples/interop-apollo';
import * as tanstack from '../examples/interop-tanstack';

afterEach(() => vi.unstubAllGlobals());

for (const [name, { createUserScope, userQuery }] of [
  ['Apollo', apollo],
  ['TanStack', tanstack],
] as const) {
  describe(name, () => {
    it('reuses the client cache within one fork and isolates the same key across forks', async () => {
      let calls = 0;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const user = { id: '7', name: `user-${++calls}`, __typename: 'User' };
        if (url === '/graphql') {
          expect(JSON.parse(String(init.body)).variables).toEqual({ id: 7 });
          return Response.json({ data: { user } });
        }
        expect(url).toBe('/api/users/7');
        return Response.json(user);
      });
      const first = createUserScope();
      const second = createUserScope();
      for (const scope of [first, second, first]) {
        await allSettled(userQuery.start, { scope, params: 7 });
      }
      expect(first.getState(userQuery.$data)?.name).toBe('user-1');
      expect(second.getState(userQuery.$data)?.name).toBe('user-2');
      expect(calls).toBe(2);
    });

    it('reports an unsuccessful response', async () => {
      vi.stubGlobal('fetch', async () =>
        Response.json({ errors: [{ message: 'unavailable' }] }, { status: 503 }),
      );
      const scope = createUserScope();
      await allSettled(userQuery.start, { scope, params: 7 });
      expect(scope.getState(userQuery.$failed)).toBe(true);
    });

    it('cancels the request at the fetch boundary', async () => {
      const signals: AbortSignal[] = [];
      vi.stubGlobal(
        'fetch',
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            const signal = init.signal!;
            signals.push(signal);
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      );
      const scope = createUserScope();
      const pending = allSettled(userQuery.start, { scope, params: 7 });
      await vi.waitFor(() => expect(signals[0]?.aborted).toBe(false));
      const cancelled = allSettled(userQuery.cancel, { scope });
      expect(signals[0].aborted).toBe(true);
      await Promise.all([pending, cancelled]);
      expect(scope.getState(userQuery.$data)).toBeNull();
    });
  });
}

it('keeps the Apollo error when errorPolicy resolves a response without data', async () => {
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new HttpLink({ fetch: async () => Response.json({ errors: [{ message: 'user unavailable' }] }) }),
  });
  const document = gql`
    query User {
      user {
        name
      }
    }
  `;
  const run = apolloHandler(
    () => ({
      query: () => client.query({ query: document, errorPolicy: 'all' }),
    }),
    { document },
  );
  await expect(run(undefined)).rejects.toThrow('user unavailable');
});
