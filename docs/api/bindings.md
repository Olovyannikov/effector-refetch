# Framework bindings

A query implements effector's `@@unitShape` protocol, so you can pass it straight to
`useUnit` from **effector-react**, **effector-vue** or **effector-solid** — no wrapper needed.

```tsx
// React
import { useUnit } from 'effector-react';

function UserCard({ id }: { id: number }) {
  const { data, pending, error, refetch } = useUnit(userQuery);
  return pending ? <Spinner /> : <div onClick={() => refetch(id)}>{data?.name}</div>;
}
```

```vue
<!-- Vue -->
<script setup lang="ts">
import { useUnit } from 'effector-vue/composition';
const { data, pending, refetch } = useUnit(userQuery);
</script>
```

`useUnit(query)` yields `{ data, error, status, pending, inFlight, fetching, isInitialLoading, isRefetching,
stale, recovered, enabled, params, dataParams, errorParams, start, refetch, refresh, setData, updateData, reset, cancel }`. `isInitialLoading` is a
run with no real data yet (skeleton); `isRefetching` — a run over existing data (spinner).
Use `recovered` to indicate that `fallback` supplied the displayed data.

Both `useUnit(query)` and `useQuery(query)` expose `dataParams` for the displayed result
and `errorParams` for the current error. Use `params` to repeat the latest request.

In `useUnit` and `useQuery`, `inFlight` counts outstanding calls and `fetching` tracks
effect execution. Read them as values in React, refs in Vue and accessors in Solid.
While a barrier is locked, `pending` can be `true` with `fetching` still `false`.

Both helpers bind [`setData` and `updateData`](/api/queries#scoped-writes)
to the component's scope. For a query with `initialData: ''`, use
`updateData((prev) => prev.trim())` to edit the string in that scope.

## useQuery helpers

Thin helpers that add derived booleans (`isInitial / isPending / isDone / isFail`):

```tsx
// React — effector-refetch/react
import { useQuery } from 'effector-refetch/react';
const { data, isPending, isFail, error, start } = useQuery(userQuery);
useEffect(() => start(id), [id]); // queries never auto-start
```

```vue
<!-- Vue — effector-refetch/vue (returns refs) -->
<script setup lang="ts">
import { useQuery } from 'effector-refetch/vue';
const { data, isPending, isDone, start } = useQuery(userQuery);
</script>
```

```tsx
// Solid — effector-refetch/solid (returns accessors — call them)
import { useQuery } from 'effector-refetch/solid';

function UserCard(props: { id: number }) {
  const { data, isPending, isFail, start } = useQuery(userQuery);
  start(props.id); // queries never auto-start
  return <div>{isPending() ? 'Loading…' : data()?.name}</div>;
}
```

React works with `<Provider value={scope}>`, Vue with the `EffectorScopePlugin`, Solid with
effector-solid's `<Provider>` — all for SSR / `fork`. Bindings require the matching optional
peers (`react`+`effector-react` / `vue`+`effector-vue` / `solid-js`+`effector-solid`).

### Keep one runtime per application

Create the query and import the provider and binding from the same set of packages.
In a single application, use `import` throughout or `require` throughout. A single
installed version of Effector can still load twice if the bundler resolves both entry points.

If `useQuery` or React `useSuspenseQuery` throws `Use one Effector runtime`, check the
imports of the model and the component. Also check that they resolve to the same
version of `effector-refetch`. Older queries lack the runtime marker.
A hook bound through a different Effector instance can read the correct data
and then write to global state. The bindings
reject that combination before dispatch. Direct `useUnit` calls bypass this check.

The [automatic refresh helpers](/recipes/auto-refetch) perform the same check
before installing listeners or running trigger setup. It compares the helper
with the live query. Keep the scope, source stores and trigger events in the same
runtime too. The check cannot identify their origin.

If a hook sees the initial state instead of the provider's data, check for duplicate
framework and adapter modules too. Two copies of `effector-react` or `effector-solid`
can create separate contexts. An invisible provider looks like ordinary global usage
to the hook.

The server and client can use different module formats. Create a named query in
each build, pass [serialized state](/recipes/ssr-and-testing) as JSON and restore it in a client fork.
Keep live queries and scopes in the application that created them.

## Refetch on mount

`useQuery` (all three frameworks) takes an options object — `refetchOnMount` refetches the query
**with its last params** when the component subscribes:

```ts
useQuery(userQuery, { refetchOnMount: true }); // refetch only if data is stale
useQuery(userQuery, { refetchOnMount: 'always' }); // refresh even fresh data
```

A disabled query or one that has never run stays idle. With `true`, the binding checks
the current scope's `$stale` flag and cache deadline at mount. Either a stale flag or
an expired deadline triggers a refetch. This also applies to data restored from SSR.

For example, with `staleAfter: 30_000`, mounting 30 seconds after the data was cached
refetches it even if `$stale` is still false. No timer runs while the component is mounted.
`'always'` skips the freshness check.

Both modes share a pending request for this query in the current scope, including a
request started manually. If two components mount together, the first can start a
refresh and the second observes it. Unmounting either component leaves the request
running. After success or failure, the next mount checks again. Other scopes are
independent. Explicit `start` and `refetch` calls still follow the query's cache and
concurrency settings.

In React, Vue and Solid, a mount refresh runs in the component's scope.
Once that scope settles, unbound events go to the root again, even if the
refresh failed. A long-running effect can delay this step. Mounts that skip
the refresh add no wait.

## Suspense (React)

`useSuspenseQuery(userQuery, id)` returns the data for that `id`. React shows the
nearest `<Suspense>` fallback on the first load and sends failures to the
nearest Error Boundary.

Once a component displays a successful result, refreshing the same key in the same
scope keeps that result visible. Success replaces it, cancellation leaves it in place,
and a terminal failure reaches the Error Boundary. For a query-wide refresh indicator,
read `useUnit(userQuery.$isRefetching)`. A new key without data, a reset or a locked
barrier can show the fallback again.

On the first read, if a refresh for the same key is already running, the hook
waits even if the key was preloaded. If several requests overlap, the first
one to finish for that key can show data or reach the Error Boundary. The hook
leaves the other requests running. A manual `startAsync` still receives its
own response.

To retry after an error, call `userQuery.refresh(id)` in the same scope before
resetting the Error Boundary. The remounted reader waits for the retry or
shows its result if it has already finished. An older request for the same
ID can still be running. Resetting the boundary alone can show the same
error again.

With `TAKE_EVERY`, mounted readers apply results for their own key in completion
order. If the second refresh of user 1 finishes first, its result appears while
the first refresh is still pending. If the first refresh later succeeds, its
result replaces the second. Cancelling it keeps the displayed result. Neither
refresh changes what a sibling shows for user 2.

Within one scope, two components with `id={1}` share one load. A component with
`id={2}` can load in parallel, even under `TAKE_LATEST`. If the ID changes during
loading, a late response for the old ID cannot supply the new view. The key
includes both the hook argument and the output of `mapParams`. Use JSON-compatible
values. Object property order does not matter.

If one component reads users 1 and 2, React may wait for user 2 before
displaying either result. While it waits, a successful refresh of user 1
replaces the first result for the next render. If the refresh fails, that
render sends the error to the Error Boundary. The hook keeps results for
an uncommitted render for up to 30 seconds.
Another component can display user 1 and unmount while the first component
waits for user 2, even if it mounted during that wait. The first component
still reuses user 1. While a read of the same query is waiting in this scope,
a temporary mount neither cancels nor restarts the 30-second timer.

Suppose two independent components load users 1 and 2. User 1 appears first.
If its component unmounts while user 2 is loading, the hook releases the unused
result when React displays user 2. If both components stay on screen, each
keeps its result until it unmounts. The query can still provide user 2
immediately on a new mount. Without a cache, reopening user 1 starts a fresh
request in either case.

The same cleanup applies if user 2 fails. Its Error Boundary displays the
failure, and user 1 stays visible if still mounted. Reopening user 1 without
a cache starts a fresh request. If another reader is still waiting, the hook
keeps the results needed for its retry.

If user 1 was preloaded and user 2 is already loading when both components
mount, the first reader shows user 1 immediately. Only the second reader waits.
The query's public status can still be `pending`. Suspense checks the last
settled key, including after hydration. A matching failure goes to that reader's
Error Boundary. A request already running for the same key is still shared.

If `source` changes while the first read is suspended, React checks the key again.
For example, changing the locale from `en` to `ru` can start loading `ru/7` while
`en/7` is still pending. If `mapParams` returns the same key, the readers keep
sharing the original request. A manual caller still receives its own result.

The hook checks the barrier and `query.$enabled` again just before an automatic
start. If a layout effect locks the barrier or disables the query after render,
the hook waits without emitting `started` or `finished.skip`. On resume it checks
the current key. For example, if the locale changed while locked, a response
for `ru/7` cannot fill the earlier `en/7` entry.

When `query.$enabled` is `false`, the hook can display a matching result
without starting a request. If `en/7` was preloaded and the reader is waiting for `ru/7`, switching
back to `en` lets the component mount with the saved result. A locked
barrier delays the key check until unlock. After `reset`, the reader waits for
the query to be enabled again.

```tsx
import { Suspense } from 'react';
import { useSuspenseQuery } from 'effector-refetch/react';

function UserName({ id }: { id: number }) {
  const user = useSuspenseQuery(userQuery, id); // suspends until ready
  return <span>{user.name}</span>;
}

function Page({ id }: { id: number }) {
  return (
    <ErrorBoundary fallback={<p>Failed to load</p>}>
      <Suspense fallback={<Spinner />}>
        <UserName id={id} />
      </Suspense>
    </ErrorBoundary>
  );
}
```

The hook schedules a start in a microtask after render or joins a matching run
already in progress. After `query.cancel()`, React can retry the read even if the
old transport never settles. `query.reset()` clears all keys for that query in the
current scope. It immediately removes the old Suspense observer and cancels
the 30-second timers, even for renders React abandoned. Other scopes keep
their results. A component still waiting can load the keys again. Both
`query.$data` and `useQuery` still expose a single shared value.

Without a Provider, a suspended read waits for changes in the root. Resetting
the query, changing `source`, enabling the query or unlocking its barrier in
another fork won't trigger a retry in the root.

Under a Provider, automatic loads and reads that join manual requests share
one wait for the scope to settle. Once the scope settles,
unbound events reach the root again, including after a failed load. Other
pending effects can delay this step. Use `scopeBind` for external callbacks
that must target a particular scope.

Use this hook for **client-side Suspense**. It reuses hydrated data only for
matching params. With `paramsSerialize: 'ignore'` or a `mapParams` that uses
`source`, the snapshot lacks the inputs needed to verify the key, so the hook
loads again. Streaming SSR is unsupported.
