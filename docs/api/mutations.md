# Mutations & invalidation

## createMutation

A mutation is a write-flavored query: the same effect-first engine (status, retry,
concurrency, lifecycle) without cache/refresh/stale, plus a `mutate` alias.
Concurrency defaults to `TAKE_EVERY` so independent writes don't cancel each other.

Mutations ignore factory and scope retry defaults. For a write that is safe to repeat,
set `retry` on the mutation or call [`retry(save, 1)`](/api/operators#retry).
If the server supports idempotency keys, reuse one key across all attempts of the same write.

```ts
import { createMutation } from 'effector-refetch';

const addTodo = createMutation({ effect: addTodoFx, retry: 2 });
addTodo.mutate({ text: 'Buy milk' });
```

Exposes `{ start, mutate, reset, cancel, $data, $error, $status, $pending, $inFlight, $fetching, $params,
$dataParams, $errorParams, started, settled, finished, aborted }` and works with `useUnit(mutation)`.

Use `mutation.effect` for fork overrides. Observe attempts through
[`mutation.inspect`](/api/introspection) or pass the mutation to `attachQueryLogger`.

Use [`started` and `settled`](/api/queries#run-lifecycle) to match each write
with its outcome by `runId`, even when two identical writes finish in reverse order.
`mutate` and `mutateAsync` are aliases of `start` and `startAsync`. Choose one target
per write. Listing both `start` and `mutate` in the same `sample` triggers two writes
under the default `TAKE_EVERY` strategy.

Discarded writes reject `mutateAsync` with an [`AbortError`](/api/queries#async-abort).
Use `isAbortError(error)` to check `error.reason`. A discarded write leaves `finished.fail` silent.

If two writes wait behind a locked barrier, `$inFlight` is `2`, `$pending` is `true`
and `$fetching` is `false`. When the first write starts its effect, `$fetching` turns
`true`. Each write releases its place in the count on settlement or cancellation.

With concurrent writes, `$params` follows start order. If write B succeeds and
then A fails, `$dataParams` holds B's input and `$errorParams` holds A's input.
`useUnit(mutation)` exposes these as `dataParams` and `errorParams`.

`cancel` / `reset` behave exactly as on a query — the in-flight write is aborted for real, an
in-flight `optimisticUpdate` rolls back, and `$status` falls back to the last settled value.
See [Cancelling](/api/queries#cancelling-cancel-reset) for the full semantics and
[Cancelling requests](/recipes/cancellation) for wiring an outside abort (a router, a closing
dialog) to it.

### Inline effect types

Both `createMutation` and `factory.createMutation` infer callback types from
an inline effect. Here `result` has type `{ title: string }`, `params` is a string
and `mutateAsync` returns `Promise<string>`.

```ts
import { createEffect } from 'effector';
import { createQueryFactory } from 'effector-refetch';

const factory = createQueryFactory();
const rename = factory.createMutation({
  effect: createEffect(async (title: string) => ({ title: title.trim() })),
  validate: ({ result }) => result.title.length > 0,
  mapData: ({ result }) => result.title,
  mapError: ({ error, params }) => ({ title: params, message: error.message }),
});
```

## invalidate

Invalidate a query after a successful mutation, query or effect, or when an event fires.
Both `on` and `refetch` accept a single unit or an array. An optional `filter` checks
the trigger payload before any cache change.

```ts
import { invalidate } from 'effector-refetch';

invalidate({ on: addTodo, refetch: todosQuery });
invalidate({ on: rename, refetch: profile, keys: 'current', filter: ({ result }) => result.changed });
```

### Choosing what to refresh

`invalidate`, `invalidateTag` and `factory.invalidate` share these options for regular queries.

| Option                  | Behavior                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `keys: 'all'` (default) | Clear the matching cache namespace, including other filters and prefetched entries. Revalidate the last requested input. |
| `keys: 'current'`       | Evict the displayed record’s captured cache key and keep unrelated keys. Revalidate its public input when available.     |
| `revalidate: false`     | Evict the selected entries and set `$stale` on a query that has run. Keep `$data` visible and wait for the next read.    |

By default, revalidation runs immediately for queries whose `$status` is no longer
`initial`. A query used only for prefetch stays idle. With `keys: 'current'`, such
a query has no displayed key to evict. A refresh evaluates `mapParams` with the
current source. Pending optimistic edits stay attached to their original records.

**Migration.** Explicit and factory invalidation previously refreshed only the last
input. Use `keys: 'current'` if other filters should stay cached. For logout, use
`factory.reset` to clear visible state and detach pending edits.

## invalidateTag

Tag queries to invalidate them across modules. A query matches if any tag overlaps.

```ts
import { invalidateTag, createQuery } from 'effector-refetch';

const todosQuery = createQuery({ effect: fetchTodosFx, cache: true, tags: ['todos'] });
invalidateTag('todos');
invalidateTag(['todos', 'stats']);
invalidateTag({ tags: 'todos', keys: 'current', revalidate: false });
```

String and array calls use the defaults. Listeners typed with `InvalidateTagPayload`
also handle the object form. A matching infinite query clears its
[window cache](/api/pagination#caching-windows-by-filter) and calls `refetchAll` for the
selected filter. Set `keys: 'current'` to evict just that window from the cache.
With `revalidate: false`, the visible pages stay in place until the next start.

## update

Patch a query's `$data` directly from a result — no refetch:

```ts
import { update } from 'effector-refetch';

update({ query: todosQuery, on: addTodo, fn: ({ data, result }) => [...(data ?? []), result] });
```

For a regular query, `update` evicts the raw response for the
[displayed record](/api/queries#scoped-writes). Other keys stay cached.

## optimisticUpdate

`applyOn` controls when the optimistic edit appears in `$data`.

- `'accept'` (default) shows it as soon as the mutation is accepted, even behind a barrier or in a queue.
- `'execute'` waits for the first effect attempt. Retries reuse the edit. If the run is cancelled before execution, no edit appears, even with `rollbackOnFailure: false`.

Both modes capture the displayed record and the edit order at acceptance.
Use `isApplied` to recognize an insert that already appears in a refreshed list.

```ts
import { optimisticUpdate } from 'effector-refetch';

optimisticUpdate({
  query: todosQuery,
  on: addTodo,
  isApplied: ({ data, params }) => !!data?.some((t) => t.clientId === params.clientId),
  update: ({ data, params }) => [{ ...params, pending: true }, ...(data ?? [])],
  commit: ({ data, params, result }) =>
    (data ?? []).map((t) => (t.clientId === params.clientId ? result : t)),
});

addTodo.mutate({ clientId: crypto.randomUUID(), text: 'Buy milk' });
```

- Optional `isApplied` checks the data before applying the edit. Returning `true` skips both `update` and `commit` for that snapshot.
- `commit` receives the mutation result after `mapData`. Without it, the edit keeps the result of `update`. Keep all three callbacks pure because they may run again.
- Failure or cancellation removes that run’s edit. Set `rollbackOnFailure: false` to retain it. Resetting the target query detaches all its edits.
- Pending edits and rollbacks leave cached responses intact. Success evicts only the key captured when the mutation was accepted, even after the user switches filters.
- Add `invalidate({ on: addTodo, refetch: todosQuery })` to clear other filters and refresh the list on success.

See [parallel optimistic edits](/recipes/optimistic).
