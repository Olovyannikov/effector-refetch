import { allSettled, fork, serialize } from 'effector';
import {
  $queryCache,
  $queryServer,
  createJsonQuery,
  dehydrate,
  hydrate,
  inMemoryCache,
} from 'effector-refetch';

type Todo = { id: number; title: string };

export const todosQuery = createJsonQuery<number, Todo[]>({
  name: 'todos',
  request: { url: (id) => `https://api.example.com/users/${id}/todos` },
  cache: { staleAfter: 60_000 },
});

export async function renderOnServer(userId: number) {
  const cache = inMemoryCache();
  const scope = fork({
    values: [
      [$queryServer, true],
      [$queryCache, cache],
    ],
  });
  await allSettled(todosQuery.start, { scope, params: userId });
  return { values: serialize(scope), cache: dehydrate(cache) };
}

type Payload = Awaited<ReturnType<typeof renderOnServer>>;

export async function bootstrapOnClient(payload: Payload) {
  const cache = inMemoryCache();
  hydrate(cache, payload.cache);
  const scope = fork({ values: payload.values });
  await allSettled($queryCache, { scope, params: cache });
  return { scope };
}
