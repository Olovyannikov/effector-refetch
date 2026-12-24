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

## invalidate

Refetch queries when something succeeds:

```ts
import { invalidate } from 'effector-refetch';

invalidate({ on: addTodo, refetch: todosQuery });
```

- **`on`** — a Mutation/Query (fires on success), an `Event`, or an `Effect`; or an array.
- **`refetch`** — a query or array; each re-runs with its last params, only if it ran before (`status !== 'initial'`), bypassing cache freshness.
- **`filter`** — optional gate on the trigger payload (e.g. `{ params, result }`).

## invalidateTag

Cross-module invalidation without importing the queries at the call site: give queries
`tags`, fire the tag from anywhere:

```ts
import { invalidateTag, createQuery, createInfiniteQuery } from 'effector-refetch';

const todosQuery = createQuery({ effect: fetchTodosFx, cache: true, tags: ['todos'] });
const feedQuery = createInfiniteQuery({ effect: fetchPageFx, tags: ['todos'] /* … */ });

sample({ clock: addTodo.finished.done, fn: () => 'todos', target: invalidateTag });
// or a batch: invalidateTag(['todos', 'stats'])
```

A matching tag makes every tagged query **purge its cache namespace** (prefetch-warmed
entries and entries under other params don't survive) and **refetch with its last params**
(only if it has run). A tagged infinite query re-runs `refetchAll` — the whole accumulated
window. Scope-correct: `allSettled(invalidateTag, { scope, params: 'todos' })`.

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
- Add `invalidate({ on: addTodo, refetch: todosQuery })` for an immediate refetch. If the change affects several filters, use [tag invalidation](#invalidatetag) or `cache.purge`.

See [parallel optimistic edits](/recipes/optimistic).
