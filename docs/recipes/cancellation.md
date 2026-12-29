# Cancelling requests

A query can discard a result even when the underlying work continues. To stop
the network request too, pass the query's `AbortSignal` to the transport.

## Where the signal comes from

`createRequestFx` provides the signal in the second argument. `createJsonRequestFx`
passes it to `fetch` for you.

```ts
import { createQuery, createRequestFx } from 'effector-refetch';

const getUserFx = createRequestFx(async (id: number, { signal }) => {
  const response = await fetch(`/api/users/${id}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
});

const userQuery = createQuery({ effect: getUserFx, name: 'user' });
```

Keep the signal out of query params. A named query can serialize settled params
for hydration. A live signal cannot make that round trip. Pass an external signal
to `attachToAbortSignal` in the loader instead.

## `cancel` vs `reset` vs `timeout`

| Action        | What stops                                   | Visible data        | Outcome for the interrupted call                        |
| ------------- | -------------------------------------------- | ------------------- | ------------------------------------------------------- |
| `cancel()`    | All lanes of this query in the current scope | Kept                | `aborted` with `cancelled`                              |
| `reset()`     | All lanes of this query in the current scope | Cleared             | `aborted` with `cancelled`                              |
| `TAKE_LATEST` | The previous run in the same lane            | Kept until replaced | `aborted` with `superseded`                             |
| `timeout`     | The current attempt                          | Kept on failure     | `fail` if retries are exhausted and no fallback applies |

- `cancel` restores the last settled status and keeps `$params` for replay.
  `reset` returns to `initial` and clears `$params`, `$dataParams` and `$errorParams`.
- For cancellation or supersession, `query.aborted` fires and `query.settled`
  reports `status: 'aborted'`. The `finished` events stay silent. A discarded
  `startAsync` rejects with an error you can check with `isAbortError`.
- A timeout aborts the transport attempt. If the call ultimately fails with
  that timeout, `finished.fail` fires and `settled` reports `status: 'fail'`.
  Use `isTimeoutError` to recognize it. There is no `aborted` event for a timeout.

See [query cancellation](/api/queries#cancelling-cancel-reset) for details.
For an [infinite feed](/api/pagination#cancelling-a-load), `feed.cancel()` keeps
pages and cursors. `feed.reset()` clears them. Infinite queries have no `aborted` event.

Cancelling a mutation rolls back its pending [optimistic update](/recipes/optimistic)
by default. Undoing a write that the server already applied can require a separate request.

## From the UI

In the [dependent queries example](/recipes/dependent-queries), the character
can finish loading before the location. Keep the button available through both
stages. `useUnit` binds the cancel events to the component's scope.

```tsx
import { useUnit } from 'effector-react';
import { characterQuery, originQuery } from './character-queries.js';

function StopButton() {
  const [loading, locating, cancelCharacter, cancelOrigin] = useUnit([
    characterQuery.$pending,
    originQuery.$pending,
    characterQuery.cancel,
    originQuery.cancel,
  ]);

  function stop() {
    cancelCharacter();
    cancelOrigin();
  }

  return loading || locating ? (
    <button type="button" onClick={stop}>
      Stop
    </button>
  ) : null;
}
```

## Bridging an outside AbortSignal (SSR loaders)

Save the [character model](/recipes/dependent-queries) as `character-queries.ts`
and the loader below as `character-loader.ts`. Each loader call creates its own
scope. Aborting one page load leaves other scopes alone.

<<< @/../examples/character-loader.ts

The bridge fires its targets immediately if the signal has already aborted.
Check `aborted` before starting work because the signal will never fire again.
Always pass the loader's `scope` and detach the listener in `finally`.
Cancellation reaches every target immediately. In a busy scope the bridge
shares a single wait for completion with the browser listeners.

In a [TanStack Start](/recipes/tanstack-start) route, pass the controller's
signal to the loader. A handler that receives a `Request` can use `request.signal`.

```ts
import { loadCharacter } from './character-loader.js';

export function loader({
  params,
  abortController,
}: {
  params: { id: string };
  abortController: AbortController;
}) {
  return loadCharacter(Number(params.id), abortController.signal);
}
```

For queries that share a [factory](/recipes/groups-and-cache), you can replace
the target array with `api.cancel`. This cancels the factory's queries in the
specified scope and leaves mutations running.

## On client-side navigation

`attachToRoute` resets the query on close by default. To keep the last result
when the user navigates away, turn that reset off and cancel on close.

```ts
import { sample } from 'effector';
import { attachToRoute } from 'effector-refetch';

attachToRoute({
  route: userRoute,
  query: userQuery,
  mapParams: ({ params }) => Number(params.id),
  resetOnClose: false,
});
sample({ clock: userRoute.closed, target: userQuery.cancel });
```

For a search box, `TAKE_LATEST` replaces a previous run in the same lane.
To stop a separate dependent query, wire it explicitly as in the
[character model](/recipes/dependent-queries).
