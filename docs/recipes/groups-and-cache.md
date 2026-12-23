# Groups & cache access

## Invalidate a group of queries

A [factory](/recipes/defaults) registers every query it creates, so you can refetch them
together — the effector-flavored equivalent of `queryClient.invalidateQueries`:

```ts
import { createQueryFactory } from 'effector-refetch';

const { createQuery, invalidate } = createQueryFactory();

const todos = createQuery({ effect: fetchTodosFx });
const profile = createQuery({ effect: fetchProfileFx });

// refetch every query that has run
invalidate();

// or narrow with a predicate (receives the query object)
invalidate({ predicate: (q) => q === todos });
```

`invalidate` is a plain event — scope-correct and composable:
`sample({ clock: loggedOut, target: invalidate })`. Only queries that have already run are
refetched, with their last params.

In SSR / tests it carries an optional payload, so `allSettled` needs `params` spelled out:

```ts
await allSettled(invalidate, { scope, params: undefined }); // all
await allSettled(invalidate, { scope, params: { predicate: (q) => q === todos } });
```

Need separate groups? Use multiple factories.

## Cancel a group of queries

The same registry backs `cancel`, which aborts the in-flight runs of every query the factory
created:

```ts
const { createQuery, cancel } = createQueryFactory();

cancel(); // abort whatever is in flight
await allSettled(cancel, { scope }); // SSR / tests
```

It takes no predicate, unlike `invalidate`: cancelling an idle query is already a no-op, so
"cancel all" costs nothing, and narrowing to one query is just `todos.cancel()`. Mutations are
not registered by the factory and are unaffected.

Its natural pair is a framework abort in an SSR loader — see
[Cancelling requests](/recipes/cancellation#bridging-an-outside-abortsignal-ssr-loaders).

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
