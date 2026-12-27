# Optimistic updates

Show the new task immediately. On success, replace its temporary row with the saved task.
On failure, remove only the row for that write.

## Try it live

Add two tasks with identical text. Each appears immediately with a pending indicator.
After about 600 ms the simulated server assigns each task its own ID. Turn on write
rejection and add a third task with the same text. The first two survive the rollback.

<ClientOnly>
<OptimisticTodosDemo>
<template #code>

```ts
const { todosQuery, addTodo } = createTodoList(fetchTodos, addTodoOnServer);
await todosQuery.startAsync();
addTodo.mutate({ clientId: crypto.randomUUID(), text: 'Buy milk' });
```

</template>
</OptimisticTodosDemo>
</ClientOnly>

## Match each response to its edit {#the-pattern}

Generate a unique `clientId` once per addition, for example
`addTodo.mutate({ clientId: crypto.randomUUID(), text })`. Keep that ID across retries.
The server must return it in both the write response and the list. Two tasks with identical
text then stay independent even if the server normalizes the text or replies out of order.

<<< @/../examples/optimistic-todos.ts

If a refreshed list already contains the same `clientId`, `isApplied` skips the duplicate
insert. During a write, `todosQuery.cache.read` still returns the previous response.
A failed write leaves it cached. A successful write evicts the edited key, so the next
`start` loads the list again. For an immediate refresh on success, wire
`invalidate({ on: addTodo, refetch: todosQuery })`.

## Wait for a queued write

Use `applyOn: 'execute'` when the UI should show only writes that have started.
For example, queue two renames of the same item. The first name stays visible
while the second rename waits, including during retries of the first write.

```ts
import { createMutation, optimisticUpdate } from 'effector-refetch';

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
