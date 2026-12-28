import { QueryClient } from '@tanstack/query-core';
import { createStore, fork } from 'effector';
import { createQuery, createRequestFx } from 'effector-refetch';
import { withTanstackCache } from 'effector-refetch/tanstack';

type User = { id: string; name: string };
const $client = createStore<QueryClient | null>(null, { serialize: 'ignore' });

export function createUserScope(client = new QueryClient()) {
  return fork({ values: [[$client, client]] });
}

function getClient() {
  const client = $client.getState();
  if (!client) throw new Error('Use createUserScope()');
  return client;
}

export const userQuery = createQuery({
  effect: createRequestFx(
    withTanstackCache(
      getClient,
      async (id: number, ctx): Promise<User> => {
        const response = await fetch(`/api/users/${id}`, { signal: ctx?.signal });
        if (!response.ok) throw response;
        return response.json();
      },
      { queryKey: (id) => ['user', id], staleTime: 60_000 },
    ),
  ),
});
