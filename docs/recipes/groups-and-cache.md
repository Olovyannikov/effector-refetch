# Groups & cache access

## Invalidate a group of queries

A [factory](/recipes/defaults) registers the queries it creates. By default,
`api.invalidate` clears all cache keys of the selected queries and refetches queries
that have run with their last parameters. A query that only ran `prefetch` loses its
cached entries without starting a request.

```ts
import { createQueryFactory } from 'effector-refetch';

const api = createQueryFactory({ cache: true });
const todos = api.createQuery({ effect: fetchTodosFx });
const profile = api.createQuery({ effect: fetchProfileFx });

await Promise.all([todos.startAsync(), profile.startAsync()]);
api.invalidate();
```

To defer loading until the next read, set `revalidate: false`. A predicate selects
queries and `keys: 'current'` limits eviction to the displayed record. In SSR and tests,
pass the scope and payload to `allSettled`. Use `params: undefined` to invalidate the whole group.

```ts
import { allSettled } from 'effector';

await allSettled(api.invalidate, {
  scope,
  params: { predicate: (q) => q === todos, keys: 'current', revalidate: false },
});
```

## Cancel a group of queries

`api.cancel` cancels the factory’s active queries in the calling scope. It keeps
data and cached entries and leaves mutations running. To cancel one query, use
`todos.cancel()`.

```ts
import { allSettled } from 'effector';

await allSettled(api.cancel, { scope });
```

Its natural pair is a framework abort in an SSR loader — see
[Cancelling requests](/recipes/cancellation#bridging-an-outside-abortsignal-ssr-loaders).

## Reset a group on logout {#group-reset}

Group regular and JSON queries that hold account data in one factory. Pass a logout
event or a list of events to `resetOn`. Each event triggers `session.reset` in the
current scope. Wait for the reset before loading the next user's data.

```ts
import { allSettled, createEvent, fork, scopeBind } from 'effector';
import { createQueryFactory } from 'effector-refetch';

const loggedOut = createEvent();
const accountChanged = createEvent<number>();
const session = createQueryFactory({
  cache: true,
  resetOn: [loggedOut, accountChanged],
});
const profile = session.createQuery({ handler: (id: number) => ({ id }) });
const orders = session.createQuery({ handler: (id: number) => [id] });

const scope = fork();
await allSettled(profile.start, { scope, params: 7 });
await allSettled(orders.prefetch, { scope, params: 7 });
const readOrders = scopeBind(orders.cache.read, { scope });
const before = await readOrders(7); // before?.value → [7]
await allSettled(loggedOut, { scope });
const after = await readOrders(7); // null
```

Here `profile.$data` returns to `null` and both cache entries are gone, including the
prefetched orders. The reset cancels active, queued and barrier-blocked calls, restores
each query's initial state (including `initialData`) and clears errors and params.
It leaves mutations alone and never refetches. Late responses and prefetches cannot
refill the cleared entries.

For a single event use `resetOn: loggedOut`. The factory ignores payloads, so
`accountChanged(8)` clears the group without starting requests for account 8.
A store triggers a reset when its value changes. An effect triggers a reset when
called, even if it later fails. Use `resetOn: logoutFx.done` to reset only after
a successful logout.

If you already forward logout to `session.reset` with `sample`, remove that
connection when adopting `resetOn` to avoid duplicate cleanup.

Use `await allSettled(session.reset, { scope })` to trigger the reset directly and wait
for asynchronous cleanup. Automatic caches are isolated by fork. If two queries or forks
share an adapter and namespace, [purging that namespace](/api/queries#clearing-the-cache-on-logout)
affects both. Keep public data in a separate factory and namespace to retain it across logouts.

`session.cancel()` preserves data and cache entries. An individual `profile.reset()`
restores the query's initial state and keeps its cache.

## Reading and writing query data

Outside a scope, `getQueryData` and `setQueryData` access the query's global
state. Use the public query events to write to a specific fork.

```ts
import { allSettled } from 'effector';

await allSettled(todosQuery.setData, { scope, params: [firstTodo] });
await allSettled(todosQuery.updateData, {
  scope,
  params: (prev) => [...(prev ?? []), newTodo],
});
const todos = scope.getState(todosQuery.$data);
```

These [local edits](/api/queries#scoped-writes) evict only the displayed record’s cached response.
For mutation-driven edits use [`update`](/api/mutations#update) or
[`optimisticUpdate`](/recipes/optimistic).

To change a cached response by params without changing the displayed data, use
[`query.cache`](/api/queries#cache-entry).

## gcTime?

TanStack's `gcTime` evicts cache entries once they have no observers. effector-refetch
doesn't track observers (queries are plain units, not subscriptions), so the closest knob
is age-based eviction on the adapter: `inMemoryCache({ maxAge })` /
`localStorageCache({ maxAge })`, plus `maxEntries` for an LRU cap.
