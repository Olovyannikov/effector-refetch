import { createEffect, type Effect } from 'effector';
import { createMutation, createQuery, type QueryCache, type QueryCacheEntry } from 'effector-refetch';

type User = { id: number; name: string };
const effect = createEffect((id: number): User => ({ id, name: 'Ada' }));
const q = createQuery({
  effect,
  mapParams: (id: string) => +id,
  mapData: ({ result }) => result.name,
  cache: true,
});
const read: Effect<string, QueryCacheEntry<User> | null, unknown> = q.cache.read;
const write: Promise<void> = q.cache.write({ params: '1', value: { id: 1, name: 'Ada' } });
const remove: Promise<void> = q.cache.remove('1');
// @ts-expect-error takes public params, not an effect input
q.cache.read(1);
// @ts-expect-error only raw results belong in storage
q.cache.write({ params: '1', value: 'Ada' });
// @ts-expect-error removing a record also uses public params
q.cache.remove(1);
const empty = createQuery<void, null>({ handler: () => null, cache: true });
empty.cache.write({ params: undefined, value: null });
empty.cache.read();
empty.cache.remove();

const access: QueryCache<string, User> = q.cache;
const mutation = createMutation({ effect });
// @ts-expect-error mutations do not expose query cache operations
mutation.cache.read(1);
