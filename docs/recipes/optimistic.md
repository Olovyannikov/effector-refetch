# Optimistic updates

Show a change instantly, roll back on failure, reconcile with the server on success —
then optionally `invalidate` to confirm against server truth (the TanStack pattern).

## Try it live

A todo list over a simulated API (~600 ms delay). Adds show up instantly as a dimmed
optimistic item, then solidify when the server commits. Flip the toggle to make the
server reject writes and watch the rollback; fire several adds quickly — `TAKE_EVERY`
keeps a separate optimistic layer per mutation.

<OptimisticTodosDemo>
<template #code>

```ts
import { createQuery, createMutation, optimisticUpdate } from 'effector-refetch';

interface Todo {
  id: number;
  text: string;
  pending?: boolean; // only on the optimistic temp item
}

const todosQuery = createQuery({ handler: fetchTodos }); // simulated API, ~600ms
const addTodo = createMutation({
  handler: addTodoOnServer,
  concurrency: 'TAKE_EVERY', // parallel adds — each keeps its own optimistic layer
});

optimisticUpdate({
  query: todosQuery,
  on: addTodo,
  // applied instantly on addTodo.mutate(text)
  update: ({ data, params }) => [...(data ?? []), { id: 0, text: params, pending: true }],
  // reconcile the temp item with the server result on success
  commit: ({ data, result }) => (data ?? []).map((t) => (t.pending && t.text === result.text ? result : t)),
  // rollbackOnFailure: true (default) — a failed add removes ONLY its own layer
});

addTodo.mutate('Buy milk'); // appears immediately; commits or rolls back ~600ms later
```

</template>
</OptimisticTodosDemo>

## The pattern

```ts
import { createQuery, createMutation, optimisticUpdate, invalidate } from 'effector-refetch';

const todosQuery = createQuery({ effect: fetchTodosFx });
const addTodo = createMutation({ effect: addTodoFx });

optimisticUpdate({
  query: todosQuery,
  on: addTodo,
  // applied immediately on addTodo.mutate(...)
  update: ({ data, params }) => [{ id: -1, text: params.text, pending: true }, ...(data ?? [])],
  // reconcile the temp item with the server result on success
  commit: ({ data, result }) => (data ?? []).map((t) => (t.id === -1 ? result : t)),
  // rollbackOnFailure defaults to true
});

// reconcile against server truth as well
invalidate({ on: addTodo, refetch: todosQuery });

addTodo.mutate({ text: 'Buy milk' });
```

## Wait for a queued write

Use `applyOn: 'execute'` when the UI should show only writes that have started.
For example, queue two renames of the same item. The first name stays visible
while the second rename waits, including during retries of the first write.

```ts
const rename = createMutation({ effect: renameFx, concurrency: 'QUEUE' });

optimisticUpdate({
  query: todosQuery,
  on: rename,
  applyOn: 'execute',
  update: ({ data, params }) =>
    (data ?? []).map((todo) => (todo.id === params.id ? { ...todo, text: params.text } : todo)),
});
```

If a barrier blocks the rename on list A and the user opens list B, unlocking the
barrier never applies A’s edit to B. Resetting the target while the mutation waits
detaches the edit, even if the user reopens A before the effect starts.

## How it works

Within each fork, all `optimisticUpdate` calls targeting one query share an ordered
list of edits. When the mutation is accepted, the edit binds to the displayed
record’s key. Regular queries use the params after `mapParams` and honor `cache.key`.
Infinite queries use the list params.

Switching from filter A to B keeps A’s edits out of B’s data. Returning to A
while the mutation is pending applies the edit to the latest snapshot again.
Only confirmed data transfers through SSR.

- If A starts before B and B completes first, B’s result stays after A’s edit. This also works when both mutations have identical params.
- If A fails, its edit disappears and B’s confirmed result remains. Cancelling a mutation affects only its own pending runs.
- If a refreshed list already includes the new item, use [`isApplied` with a client ID](/api/mutations#optimisticupdate). Without this check the edit runs again over the new snapshot.
- `todosQuery.reset` detaches every edit. A late mutation response cannot change a newly loaded list, even for the same key.

Try [`examples/optimistic-parallel.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/optimistic-parallel.ts).
