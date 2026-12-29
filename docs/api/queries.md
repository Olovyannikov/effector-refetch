# Queries

```ts
import { createQuery } from 'effector-refetch';

const query = createQuery({
  effect, // Effect<Params, Result, Error> (or `handler`)
  initialData,
  enabled, // Store<boolean>
  barrier, // Barrier
  mapData,
  mapError,
  contract,
  validate, // see HTTP & validation
  retry, // number | { times, delay?, filter?, suppressIntermediateErrors? }
  cache, // true | { adapter?, namespace?, staleAfter?, key?, purge?, swr?, dedupe? }
  concurrency, // 'TAKE_LATEST' (default) | 'TAKE_FIRST' | 'TAKE_EVERY' | 'QUEUE'
  name, // devtools label
});
```

Use `query.effect` for fork overrides and [`query.inspect`](/api/introspection)
to observe attempts and cache reads.

## Options

- **`effect`** — your `Effect<Params, Result, Error>`. `handler: async params => …` is sugar.
- **`concurrency`** — each accepted run reserves its lane before reading the cache and keeps it through retry delays.
  - `TAKE_LATEST` (default) — a new run supersedes the previous one. Late cache reads cannot update data or start a request.
  - `TAKE_FIRST` — ignore new runs while one is in flight.
  - `TAKE_EVERY` — every run applies (last result wins `$data`).
  - `QUEUE` — the next run waits for the previous run to succeed or exhaust its retries, even before reading the cache.
  - Object form `{ strategy?, key?: (params) => string }` adds **concurrency lanes**: runs
    whose params map to the same key compete with each other, different lanes are
    independent (refreshing one row doesn't cancel its neighbours). `cancel`/`reset` still
    affect all lanes; `$data` stays single — lanes partition cancellation, not data.
- **`retry`** — `number` or `{ times, delay?, filter?, suppressIntermediateErrors? }`. Each retry is a real effect call. Helpers: `linearDelay`, `exponentialDelay`.
- **`cache`** — `true` or a config (see [caching](#caching)).
- **`enabled`** — `Store<boolean>` gate; while `false`, `start`/`refresh` are skipped.
- **`barrier`** — a [barrier](/recipes/auth-barrier) pauses the run before parameter mapping, cache lookup and effect execution. When it unlocks, any run still current resumes automatically. For an existing query, use [`applyBarrier(query, barrier)`](/api/operators#applybarrier).
- **`refetchInterval`** — delay in ms after each call settles (`number` or `Store<number>`). Positive values up to `2_147_483_647` enable polling. Other values pause it. See [Auto-refetch & polling](/recipes/auto-refetch).
- **`timeout`** — per-attempt deadline in ms (`number` or `Store<number>`, 0 = off): if a run exceeds it, the in-flight request is aborted and the run **fails** (retryable, so it composes with `retry`). Distinct from `refetchInterval` (how _often_ to poll) — `timeout` is how _long_ one attempt may take.
- **`debounce`** — wait N ms before a run executes (`number` or `Store<number>`, 0 = off); a newer run in the same lane started during the wait supersedes it before the network — true search-as-you-type debounce under TAKE_LATEST.
- **`fallback`** — supply a value or `({ error, params }) => value` after retries run out. [Recovery](./operators#fallback) emits `finished.recovered` and leaves the cache unchanged.
- **`structuralSharing`** — preserve referential identity of unchanged parts of the result (fewer re-renders).
- **`placeholderData`** — a value or `(prev) => …` shown while there's no real data; `$isPlaceholderData` is `true` until the first real result. Unlike `initialData`, it's not treated as cached.
- **`initialData`** sets the starting `$data` value. The store keeps the result type after `mapData`, even with `mapParams`. If the result itself includes `null`, it stays nullable. `setData`, `updateData`, `getQueryData`, `setQueryData`, `update` and `optimisticUpdate` use the store's data type.
- **`mapData` / `mapError`** — change the public result and error types. The original effect keeps its own types. See [error handling](/recipes/error-handling).
- **`source` / `mapParams`** — map public params (+ `source` store values, read fork-correctly) into the effect's params before every run (see [Params mapping](#params-mapping-source-mapparams)).
- **`tags`** — [`invalidateTag`](/api/mutations#invalidatetag) matches queries by tag. By default it clears all cached keys and revalidates the last input.

### Waiting and executing

`$inFlight` counts outstanding accepted calls. `$pending` is `$inFlight > 0`.
`$fetching` tells you whether at least one active run is executing its effect.
For example, two overlapping reads of the same cache key can share a single response.

| Activity in this scope                                | `$inFlight` | `$pending` | `$fetching` |
| ----------------------------------------------------- | ----------: | ---------- | ----------- |
| Idle or only prefetching                              |           0 | `false`    | `false`     |
| One call waiting on a barrier, cache read or debounce |           1 | `true`     | `false`     |
| Two callers sharing one executing effect              |           2 | `true`     | `true`      |
| Both waiting for the next retry                       |           2 | `true`     | `false`     |
| Both received the result                              |           0 | `false`    | `false`     |

Each `QUEUE` entry counts as soon as it joins the queue. Retries reuse the same
reservation. Calls rejected by `enabled` or `TAKE_FIRST` do not count.
Cancellation, reset and supersession immediately remove the affected calls from
these stores even if the transport keeps running. Hydration starts with idle stores.

Use `$isInitialLoading` for a skeleton on the first load and `$isRefetching` for a
spinner over existing data. Both include waiting time. A placeholder still counts
as a first load. See the [loading flags demo](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/loading-flags.ts).

Status flags (farfetched-compatible, derived from `$status`, on queries **and** mutations):
`$succeeded` (`'done'`), `$failed` (`'fail'`), `$finished` (settled either way).

`query.prefetch(params)` warms the cache for `params` **without** touching `$data`/`$status`
(no-op without a cache, skips when already fresh) — e.g. prefetch the next page on hover.

Prefetch checks `contract` and `validate` before caching the response. A failed check
leaves the query state unchanged. Reads from a custom adapter or `$queryCache` also
run these checks. Invalid entries trigger a new fetch and never appear in `$data`,
even with stale-while-revalidate enabled.

::: tip keepPreviousData by default
`$data` isn't cleared on a new `start` — it keeps the previous result until the new one
arrives. So when params change, the old data stays visible while the new fetch runs
(TanStack's `keepPreviousData`), out of the box. Use `reset()` to clear explicitly.
:::

Share these across many queries with a [factory](/recipes/defaults).

::: tip Exceptions in callbacks
If `mapParams` or `mapData` throws, the run fails with a [`MappingError`](/recipes/error-handling#mapping-errors).
A throwing `mapError` or `fallback` preserves the original failure. A throwing `validate`
produces a `ValidationError`. A throwing lane `key` selects the single lane.
The `connectQuery` and `invalidate` predicates treat exceptions as `false`.
:::

## Errors from typed effects {#effect-errors}

An operation can fail with `TimeoutError` even if its effect only declares
a domain error `E`. This applies to queries, mutations, infinite queries and
factory methods. The operation includes this possibility from the start because
`timeout(query, ms)` can change an existing query and `$queryDefaults.timeout`
can vary by scope. This type does not enable a deadline.

`TimeoutError` is the subset of `RequestError` with `kind` and `reason` both
equal to `'timeout'`. A request deadline can reach `retry.filter` and a query's
`fallback`. A server barrier timeout goes straight to `mapError` without
dispatching or retrying the blocked request.

Queries and mutations can also fail during processing.

| Option                                            | Additional failure | Where it can appear                                                                 |
| ------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------- |
| `contract` or `validate`                          | `ValidationError`  | `retry.filter`, query `fallback`, `finished.recovered.originalError` and `mapError` |
| Query `mapParams` or either operation's `mapData` | `MappingError`     | `mapError`. The operation skips retries and fallback for this failure.              |

The effect itself keeps `E`. Without `mapError`, `$error`, `finished.fail` and
`ErrorOf` include the applicable failures. A mapper can replace them with a
public error. Returning `undefined` or throwing preserves the original failure.
Async callers can also receive `AbortError` on cancellation.

For example, if `E` is `{ code: string }` and a query validates the response,
check `isTimeoutError(error)` and `isValidationError(error)` before reading `error.code`. If `E` is `unknown`,
the union stays `unknown`. An annotation such as `CreateQueryConfig<P, R, E>`
allows both stages. Let TypeScript infer the options to keep the narrowest type.

## Operation types {#operation-types}

Import the helpers as types from `effector-refetch`. Use `typeof user` to derive
the input and output types directly from the query definition.

```ts
import { createEffect } from 'effector';
import { createQuery, type ParamsOf, type RawResultOf, type ResultOf, type DataOf } from 'effector-refetch';

const user = createQuery({
  effect: createEffect((id: number) => ({ id, name: 'Ada' })),
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
});

type Input = ParamsOf<typeof user>; // string
type Response = RawResultOf<typeof user>; // { id: number; name: string }
type Name = ResultOf<typeof user>; // string
type DisplayName = DataOf<typeof user>; // string | null
```

Inline and separately declared effects give callbacks the same types.
Here `mapData` receives the user object in `result` and the original string key
in `params`. This also works with `factory.createQuery`.

| Helper           | What it extracts                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `ParamsOf<Q>`    | Public input to `start`, before `mapParams`                                                |
| `RawResultOf<Q>` | Effect result before contract parsing and `mapData`, or one page of a feed                 |
| `ResultOf<Q>`    | Successful `startAsync` value, including the full page array for a feed                    |
| `DataOf<Q>`      | Exact `$data` value, including the tuple from `combineQueries`                             |
| `ErrorOf<Q>`     | Public `finished.fail` error after `mapError`. Discards do not add `AbortError`            |
| `PageOf<Q>`      | One page of an infinite query                                                              |
| `PageParamOf<Q>` | Cursor or offset of one page                                                               |
| `ItemOf<Q>`      | Element of an array or an `items` array in a result or page, or of a projected array store |

Adding `initialData: ''` to the example changes `DisplayName` to `string`. If a
successful result can itself be `null`, that possibility remains. For custom
page shapes, use [the projected item store](/api/pagination#item-types).

### The shared `Operation` interface {#operation}

Use `Operation<Params, Result, Error, Data>` in helpers that accept a `Query`,
`Mutation` or `InfiniteQuery`. TypeScript infers the public input, the successful
`startAsync` value, the error after `mapError` and the exact `$data` type.

```ts
import { fork, scopeBind, type Scope } from 'effector';
import { createQuery, createMutation, createInfiniteQuery, type Operation } from 'effector-refetch';

function bindOperation<P, R, E, D>(scope: Scope, op: Operation<P, R, E, D>) {
  return {
    run: scopeBind(op.startAsync, { scope }),
    cancel: scopeBind(op.cancel, { scope }),
    getData: () => scope.getState(op.$data),
  };
}

const scope = fork();
const user = createQuery({ handler: (id: number) => ({ id }), initialData: { id: 0 } });
const save = createMutation({ handler: (name: string) => name.trim() });
const feed = createInfiniteQuery({
  handler: ({ pageParam }: { params: string; pageParam: number }) => ({ id: pageParam }),
  initialPageParam: 1,
  getNextPageParam: () => null,
});

const current = bindOperation(scope, user).getData(); // { id: number }
const saved = bindOperation(scope, save).run(' Ada '); // Promise<string>
const pages = bindOperation(scope, feed).run('news'); // Promise<{ id: number }[]>
```

The interface exposes `start`, `startAsync`, `cancel`, `reset`, `$params`, `$data`,
`$error`, `$status` and `$pending`. It also works with `useUnit`. When you annotate
it manually, `Error` defaults to `unknown` and `Data` defaults to `Result | null`.
Cancellation rejects `startAsync` with an `AbortError` and leaves it out of `$error`.

The shared `finished.done` payload exposes `params`. The `finished.fail` payload
exposes `params` and `error`. For a feed, `finished.done` reports one page while
`startAsync` resolves with the full page array. Keep the concrete operation type
when you need `cache`, `mutate` or `fetchNext`.

## The whole state as one object: `$state`

`$state` is a **discriminated union** — matching on `status` narrows the other fields,
so no more `data?.` after you've checked the status:

```ts
const state = useUnit(query.$state); // or scope.getState(query.$state)

if (state.status === 'done') {
  state.data; // Data — non-null, no cast
  state.error; // null — statically
}
if (state.status === 'fail') {
  state.error; // Error — non-null
  state.data; // Data | null — stale data may still be around
}
```

Every `$state` variant includes `pending`, `inFlight`, `fetching`, `stale`, `isInitialLoading`, `isRefetching`,
`isPlaceholderData`, `recovered`, `enabled` and three parameter fields.

### Request, data and error params

| Store          | Field in `$state` | Value                                 |
| -------------- | ----------------- | ------------------------------------- |
| `$params`      | `params`          | Latest requested input for replay     |
| `$dataParams`  | `dataParams`      | Input that produced the current data  |
| `$errorParams` | `errorParams`     | Input that produced the visible error |

If `start(1)` succeeds and `start(2)` fails, `dataParams` is `1` while `errorParams`
and `params` are both `2`. If both requests run concurrently and the response for
ID 1 arrives last, `dataParams` is `1` and `params` still holds `2`.

All three fields use the public input before `mapParams`. Initial data and placeholders
have no request input, so `dataParams` stays `null` until the first accepted result,
including a cache hit or fallback. With no visible error, `errorParams` is `null`.
It also tracks intermediate errors surfaced by `suppressIntermediateErrors: false`.
For a query without arguments all three fields are `null`.

## Editing data in a scope {#scoped-writes}

`query.setData` replaces the confirmed value. `query.updateData` takes a pure
function of the previous value. Both events use the type of `$data` after
`mapData`. If `initialData` rules out `null`, neither event accepts a null value.

```ts
import { allSettled, fork, scopeBind } from 'effector';
import { createQuery } from 'effector-refetch';

const counter = createQuery({ handler: async () => 0, initialData: 0 });
const scope = fork();
await allSettled(counter.setData, { scope, params: 10 });
const edit = scopeBind(counter.updateData, { scope });
edit((prev) => prev + 1);

scope.getState(counter.$data); // 11
counter.$data.getState(); // 0
```

The updater reads the confirmed value in this scope before optimistic edits.
Pending edits are applied again on top of the new value. If a mutation rolls
back, your local edit survives.

Writes preserve `$dataParams` and `$status` without starting a request. Both events,
`setQueryData` and `update` evict **only the displayed record's raw response**. The value
after `mapData` can have a different shape, so the library keeps it out of raw storage.
The next `start` for that key fetches again unless another request has filled the cache.

For example, if A stays visible after B fails to load, an edit evicts A. The key reflects
the original `mapParams`, `source` and `cache.key`. A later source change does not relabel A.
With `cache.serialize: true` the automatic cache transfers this key in the snapshot.
If the key is unknown, edits stay local. This includes edits before the first result,
after `reset` or after restoring only query data and a separate adapter snapshot.

Use either event as a `sample` target. In components, use
[`useUnit(query)` or `useQuery(query)`](/api/bindings). For function-valued data,
pass the function directly to `setData`. The `setQueryData` helper treats a function
as an updater.

## Imperative start: `startAsync`

The effect `query.startAsync(params)` resolves with the mapped result. Each call receives
its own result or error, even when two writes have identical params and finish in reverse
order. Callers that [share a cached read](#sharing-reads) receive the same mapped outcome.

Use `useUnit(query.startAsync)` in a component to bind the call to its scope. In tests and SSR,
check the `status` returned by `allSettled(query.startAsync, { scope, params })` before using
`value`. A `fail` result carries the rejection.

### Handling discarded calls {#async-abort}

When a call is discarded, `startAsync` and `mutation.mutateAsync` reject with an
`AbortError`. Use `isAbortError` to read the typed `reason` without parsing the message.

```ts
import { isAbortError } from 'effector-refetch';

async function loadUser(id: number) {
  try {
    return await userQuery.startAsync(id);
  } catch (error) {
    if (isAbortError(error) && error.reason === 'superseded') return;
    throw error;
  }
}
```

| `error.reason`    | Cause                                           | `settled.status` |
| ----------------- | ----------------------------------------------- | ---------------- |
| `cancelled`       | `cancel` or `reset`                             | `aborted`        |
| `superseded`      | A newer call replaced this one in the same lane | `aborted`        |
| `take-first-busy` | `TAKE_FIRST` kept the active call               | `aborted`        |
| `disabled`        | The enabled check blocked the call              | `skipped`        |

For an operation with failure type `E`, the async effect's `failData` carries
`E | AbortError`. The operation keeps discards out of `$error` and `finished.fail`.
A timeout is an ordinary failure. Check it with `isTimeoutError`.

`cancel` and `reset` reject calls waiting on a locked barrier without unlocking it.
Other operations and forks keep waiting. `allSettled` still waits for any other effects in the scope.

## Lifecycle events

### Tracking individual calls {#run-lifecycle}

`started` emits `{ runId, params }` before parameter mapping and the enabled check.
`settled` emits the same ID and public params exactly once, with a `status` that
determines which other fields are available. The package exports both event payload
types as `RunStarted<Params>` and `RunSettled<Params, Mapped, Error, RawError>`.

| `status`    | Additional field          | When                                                          |
| ----------- | ------------------------- | ------------------------------------------------------------- |
| `done`      | `result`                  | The effect succeeded or the cache supplied a fresh result     |
| `recovered` | `result`, `originalError` | `fallback` supplied a result after failure                    |
| `fail`      | `error`                   | The call failed, including errors in `mapParams` or `mapData` |
| `skipped`   | `reason: 'disabled'`      | The enabled check blocked the call                            |
| `aborted`   | `reason`                  | `cancelled`, `superseded` or `take-first-busy`                |

```ts
query.started.watch(({ runId, params }) => console.log('start', runId, params));
query.settled.watch((outcome) => {
  if (outcome.status === 'fail') console.error(outcome.runId, outcome.error);
});
```

IDs are numeric and local to one operation in one Effector scope. `reset` keeps
the counter. Each `start`, `startAsync`, `refresh` or `refetch` gets its own ID.
Retries keep it. `prefetch` emits neither event.

For example, two callers sharing one request through `cache.dedupe` receive two
`settled` events with the same mapped result and their own original params.
`finished.finally` fires once per execution. A successful fallback emits one
`finished.recovered` event and sets the `finished.finally` status to `recovered`.
Each caller receives the same `originalError` from before `mapError`.

### Execution events

```ts
query.finished.done; //    { params, result } — a run succeeded
query.finished.recovered; // { params, result, originalError }
query.finished.fail; //    { params, error }  — a run failed
query.finished.finally; // { params, status: 'done' | 'recovered' | 'fail' }
query.aborted; //          { params, reason } — cancel / reset / TAKE_LATEST supersede / skip
```

For **farfetched compatibility**, `finished` also exposes:

```ts
query.finished.success; // alias of finished.done   (same event)
query.finished.failure; // alias of finished.fail   (same event)
query.finished.skip; //    { params } — the `enabled` gate blocked a run
```

`finished.skip` fires only on the `enabled`-gate skip (the query didn't execute). The broader
`aborted` event still fires for **every** discarded run — skip, `cancel`, `reset`, and a
`TAKE_LATEST` supersede — so it stays a superset of `skip`. (Unlike farfetched, `finished.finally`
fires on `done`/`recovered`/`fail` only, not on skip — observe skips via `finished.skip` / `aborted`.)

At the transport level, the handler's `signal.reason` is a native `DOMException` named
`AbortError`. Its message is `cancelled`, `superseded` or `timeout`. The `isAbortError` guard
recognizes the library's [async discard error](#async-abort) only.

`aborted` carries a typed `reason` telling **why** the run was discarded:
`'cancelled'` (explicit `cancel`/`reset`), `'superseded'` (a newer run in the same lane
replaced it), `'take-first-busy'` (TAKE_FIRST dropped it while its lane was busy),
`'disabled'` (the `enabled` gate was off).

## Cancelling: `cancel` / `reset`

```ts
query.cancel(); // abort what's in flight, keep the data
query.reset(); //  abort what's in flight, clear back to `initial`
```

Both are plain `EventCallable<void>` — in a component they go through `useUnit`, in tests and
SSR through `allSettled(query.cancel, { scope })`. Mutations expose the same pair.

`cancel` aborts **every** in-flight run of the query in the current scope, across all
concurrency lanes — lanes partition supersede, not cancellation. For each discarded run:

- the handler's `signal` aborts for real, with an `AbortError` whose message is `'cancelled'`;
- `aborted` fires with `{ params, reason: 'cancelled' }`;
- `settled` emits `{ status: 'aborted', reason: 'cancelled', runId, params }` for each caller.
  `finished.done`, `finished.recovered`, `finished.fail` and `finished.finally` stay silent.

What it leaves behind:

- **`$data` survives.** Cancelling a refetch keeps the previous result on screen; `reset` is
  what clears it.
- **`$status` falls back to the last _settled_ status, not to `done`.** Cancel a refetch that
  followed a failure and the status stays `fail`; cancel the very first run and it goes back
  to `initial`.
- **In-flight optimistic layers roll back**, so a cancelled mutation's patch doesn't stick.
- On a settled query `cancel` preserves the status and stops [polling](/recipes/auto-refetch)
  in this scope. Changing the interval or toggling `enabled` alone cannot restart it.
  The next accepted call can resume polling after it settles.

`cancel` keeps `$params` for replay and restores the last settled data and error
with their respective inputs. `reset` returns the query to its initial state and
clears all three parameter stores.

::: tip The signal lives in the handler, not in the params
A run's `AbortSignal` arrives as the handler's **second argument** —
`createRequestFx(async (params, { signal }) => …)` — through a synchronous side channel, never
inside the params. Params are serialized state (`$params` ships through `serialize(scope)`),
so putting a signal in them breaks SSR. To cancel from the _outside_ — a router abort, a page
being left — bridge that signal with `attachToAbortSignal`: see
[Cancelling requests](/recipes/cancellation).
:::

## Operators

`concurrency` / `retry` / `cache` are also standalone, composable operators — the inline
options are sugar over them. Apply them directly, even after creation:

```ts
import { createQuery, concurrency, retry, cache, timeout } from 'effector-refetch';

const search = createQuery({ effect: searchFx });
concurrency(search, { strategy: 'TAKE_LATEST' });
retry(search, { times: 3, delay: exponentialDelay(200) });
cache(search, { staleAfter: 30_000, purge: loggedOut });
timeout(search, 5000); // abort + fail a run that takes over 5s
```

## Caching

`cache: { adapter?, namespace?, serialize?, staleAfter?, key?, purge?, swr?, dedupe? }`

- **`serialize: true`** — include all automatic cache entries in the [SSR snapshot](/recipes/ssr-and-testing#cache-transfer). Off by default. Requires a unique, stable query `name`. Cannot be combined with `cache.adapter`.
- **`swr: true`** — serve a stale entry immediately, revalidate in the background (`$stale` flips `true` → `false`).
- **`dedupe`** — [Overlapping cached reads](#sharing-reads) share one execution by default. Use `false` to opt out.
- Adapters: `inMemoryCache({ maxAge?, maxEntries?, onHit?, onMiss?, onExpired?, onEvicted? })` (LRU GC + events), `localStorageCache({ version?, maxAge? })` / `sessionStorageCache(...)` (bump `version` to invalidate old data), `voidCache`.
- **`$queryCache`** — scope-level adapter override: `fork({ values: [[$queryCache, inMemoryCache()]] })` gives every query in that scope an isolated cache (multi-tenant SSR). See the [SSR recipe](/recipes/ssr-and-testing#isolating-the-cache-per-request-querycache).

`cache: true` and `cache(query)` keep entries in a private Effector store per query and fork.
Writes copy the entry map. For many distinct keys, consider `inMemoryCache({ maxEntries: 100 })`
to bound memory and write costs. Passing the same adapter to multiple forks shares its storage.
On the server, use a separate adapter per request.

On a shared adapter each query uses its unique `name` and the mapped key. A query without a name
gets a runtime-only identity. Set the same `cache.namespace` on two compatible queries to share
entries and purges explicitly. They must use the same adapter, key semantics and response shape.

```ts
const adapter = inMemoryCache();
const cache = { adapter, namespace: 'products-v1' };
const list = createQuery({ name: 'catalog', effect: listFx, cache });
const preview = createQuery({ name: 'preview', effect: previewFx, cache });
```

A query's `purge` event clears its namespace. [Invalidation](/api/mutations#invalidate) does the same by default. Calling `adapter.purge()`
directly still clears the entire adapter. Custom persistent adapters should implement
`purgePrefix(prefix)` or `dump()`. Without either, the library can remove only keys it has
read, written or restored via `hydrate` on that adapter instance.

### Sharing in-flight reads {#sharing-reads}

With caching enabled, overlapping `start` and `startAsync` calls on the same query share
one cache lookup, effect execution and retry sequence when their mapped cache key, lane
and scope match. This also applies while waiting at a barrier. A purge or an edit to
that key prevents new callers from joining an older run.

| `cache.dedupe` | Ordinary starts                  | Forced `refresh` or `refetch`                 |
| -------------- | -------------------------------- | --------------------------------------------- |
| Omitted        | Share with other ordinary starts | Follow the concurrency strategy independently |
| `false`        | Independent                      | Independent                                   |
| `true`         | Share with compatible runs       | Can join a run already committed to fetching  |

A forced refresh always bypasses a pending cache lookup. With the default settings,
a refetch after a mutation can supersede an earlier read under `TAKE_LATEST`.
`QUEUE` always reserves a slot for each call. Prefetch, uncached queries and mutations
stay separate.

Each caller has its own `runId`, `started` and `settled` events and counts towards
`$inFlight`. The first caller supplies the params for validation and mapping.
All joined callers receive that mapped result or error. Cancelling the query cancels
all joined callers. If `mapParams` drops a field that changes `mapData`, disable sharing
to compute each caller's result independently.

```ts
const profile = createQuery({
  effect: profileFx,
  cache: { dedupe: false },
  concurrency: 'TAKE_EVERY',
});
```

### Accessing a single cache entry {#cache-entry}

Use `query.cache` to inspect, seed or remove a record even when the screen shows another one.
All three effects accept public query params. The query applies `mapParams` with the current
scope's source and uses the same key, namespace and adapter as `start`.

```ts
import { fork, scopeBind } from 'effector';
import { createQuery } from 'effector-refetch';

const profile = createQuery({
  handler: (id: number) => ({ id, name: 'Ada' }),
  mapData: ({ result }) => result.name,
  cache: { staleAfter: 30_000 },
});

const scope = fork();
const write = scopeBind(profile.cache.write, { scope });
const read = scopeBind(profile.cache.read, { scope });
const remove = scopeBind(profile.cache.remove, { scope });

await write({ params: 7, value: { id: 7, name: 'Grace' } });
const entry = await read(7);
if (entry?.fresh) console.log(entry.value.name); // Grace
await remove(7);
```

- `read(params)` returns `null` on a miss, including invalid external data. A hit includes the raw
  `value` before `mapData`, the original `storedAt` timestamp in milliseconds and `fresh` according to
  `staleAfter`. A cached null returns an object with `value: null`. Reading stale data never starts a fetch.
- `write({ params, value })` runs the contract in the calling scope. If the contract has a
  `parse` function, `validate` receives the parsed result and the cache stores the original
  `value` with a new timestamp. Invalid writes reject with `ValidationError` and preserve
  the old entry. Purging the cache in that scope during parsing rejects the pending write.
- `remove(params)` evicts just that key. Earlier responses cannot undo a write or removal.

These effects leave `$data` and the query lifecycle untouched. Adapter errors reject the calling effect.
When caching is disabled or a barrier blocks cache access, `read` returns `null` and both changes reject
immediately. A read interrupted by a purge or a barrier lock also returns `null`.
The cache tracks edited keys until the namespace is purged.

### Clearing the cache on logout

To reset every query in a factory and purge its caches together, use
[`factory.reset`](/recipes/groups-and-cache#group-reset).

`cache.purge` clears entries and prevents earlier responses, including `prefetch` and
`fillOnAbort`, from filling the cache again. It also cancels that query’s prefetches waiting
at a barrier, even if the barrier stays locked. Connect the same event to `reset` to cancel
active runs and restore the initial on-screen data as well.

```ts
import { allSettled, createEvent, fork, sample } from 'effector';
import { createQuery } from 'effector-refetch';

const loggedOut = createEvent();
const profile = createQuery({
  name: 'profile',
  handler: (id: number) => ({ id }),
  cache: { purge: loggedOut },
});
sample({ clock: loggedOut, target: profile.reset });

const scope = fork();
await allSettled(profile.start, { scope, params: 1 });
await allSettled(loggedOut, { scope });
```

With an async adapter, cleanup waits for writes already in progress. Later reads and writes in the
same namespace on that adapter wait for cleanup. `allSettled` waits for every removal, even if
one fails. In that case, reads bypass the namespace until the next successful purge. Return a
promise from each async adapter method that settles when the operation completes and rejects
on failure.

This ordering covers query-managed operations in one library instance. Coordinate direct adapter
calls, `hydrate` and writers in other tabs separately.

### Cache key migration

When upgrading from 0.27.x, give persisted queries unique, stable names on both server and client.
The new format ignores old keys. Discard old SSR snapshots and switch web storage to a new prefix
such as `localStorageCache({ prefix: 'catalog-v2:' })`. Let the first request refill the cache.
Remove the old prefix only after older clients stop using it. Treat adapter keys as opaque and
pass snapshots through `dehydrate` and `hydrate` unchanged.

## Params mapping (`source` / `mapParams`)

The `attach({ source, mapParams })` idiom as an inline option — bake static params or
app-wide state (a user id, a token) into every run, so callers pass only what varies.
A [plain `attach` works too](/api/http#composing-with-attach) (abort-awareness included);
the inline option additionally keys the **cache** by the mapped params and saves you a
separate effect declaration:

```ts
const $userId = createStore('user-123');

const postsQuery = createQuery({
  effect: getPostsFx, // Effect<{ search: string; userId: string; limit: number }, Post[]>
  source: { userId: $userId }, // a Store or an object of Stores, read fork-correctly
  mapParams: (search: string, { userId }) => ({ search, userId, limit: 20 }),
  cache: true,
});

postsQuery.start('effector'); // the effect receives { search, userId, limit }
```

- The query's **public surface** (`start` / `$params` / `finished.*` / `mapData` ctx) keeps the
  public params (`'effector'`); the effect sees the mapped ones.
- The **cache key** (and `cache.key`) is computed from the **mapped** params — a `source`
  change is a different key, so another user can never be served the previous user's entry.
- Each new run, including `refetch`, polling and `keepFresh`, reads `source` after the barrier
  opens. Retries reuse the mapped input from the first attempt.
- `mapParams` must be **pure** — it runs inside a sample `fn`.

Both `createQuery` and `factory.createQuery` accept a synchronous or asynchronous
`handler` with `mapParams`. Put `mapParams` before `handler` so TypeScript can infer
the handler input. Omit `source` when the mapping only needs the public input.

```ts
import { createStore } from 'effector';
import { createQuery } from 'effector-refetch';

const $offset = createStore(2);
const row = createQuery({
  source: $offset,
  mapParams: (key: string, offset) => Number(key) + offset,
  handler: (id) => ({ id }),
  cache: { key: (id) => id.toFixed() },
  mapData: ({ params, result }) => ({ key: params, id: result.id }),
});

row.start('7');
```

Here `handler` and `cache.key` receive the number `9`. The query keeps `'7'` in
`$params` and passes it to `mapData` as `params`. For a separate config object,
use `CreateQueryMappedHandlerConfig` with a handler or `CreateQueryMappedConfig` with an effect.

## Params across SSR: `paramsSerialize`

Automatic refreshes distinguish an explicit `null` from an omitted argument.
This applies to polling, `keepFresh`, focus, reconnect and `refetchOnMount`.
The public stores `$params`, `$dataParams` and `$errorParams` show `null` for both
inputs. Snapshots preserve the distinction separately for the data and the
last error. Older snapshots that lack this information replay a missing input
as `undefined`. With `paramsSerialize: 'ignore'`, neither input is transferred.

`serialize(scope)` saves the inputs for the data and the last settled error.
Hydration restores `$params` from the last settled result or failure. Pending
inputs and intermediate retry errors stay on the server. `paramsSerialize` applies
to both sets of inputs. Discard persisted SSR snapshots on upgrade because the
failure snapshot format changed. Without a codec, JSON can change parameter types.

```ts
// server
query.start({ from: new Date('2026-01-02T03:04:05Z') });
// hydrated client
client.getState(query.$params); // { from: "2026-01-02T03:04:05.000Z" }  ← a string
```

Nothing warns. The types still promise a `Date`, so the first `params.from.getTime()`
downstream throws, and a `cache.key` built from it produces a **different key** on each side
of the boundary — so the entries the server warmed are missed and everything refetches.

Give such params a codec:

```ts
const query = createQuery({
  effect: fetchReportFx,
  paramsSerialize: {
    write: (p) => ({ from: p.from.toISOString() }),
    read: (j) => ({ from: new Date(j.from) }),
  },
});
```

`read` may declare the exact shape `write` produced — no `Json` casting. The callbacks never
see the empty store: `null` is handled for you. The same option exists on `createMutation` and
`createInfiniteQuery` (where it covers the public params; page params ride in `$infinite` and
must be JSON-shaped).

Anything class-shaped needs this — `Temporal.*`, `BigInt`, `Map` / `Set`, `URL`, a domain value
object.

```ts
paramsSerialize: 'ignore'; // keep params out of the payload entirely
```

That is farfetched's behaviour (its `$lastParams` is never serialized). The cost is that a
hydrated client no longer knows what to refetch with, so `refetchOnMount` / `invalidate` /
`keepFresh` have nothing to replay until the query runs again.

## Sourced (reactive) config

The `concurrency`, `retry.times`, `cache.staleAfter`, `timeout`, `debounce` and `enabled` options
accept stores. Each fork sees its own values. [Standalone operators](/api/operators#settings-in-a-fork)
use the same scope. Set `enabled` when creating the query.

```ts
const $retries = createStore(0);
createQuery({ effect: fx, retry: { times: $retries, delay: exponentialDelay(200) } });
```

## connectQuery

Only `finished.done` starts a connection. With multiple sources, each must have
`$status` equal to `done` and `$recovered` equal to `false`. A sibling completing
later cannot forward substitute data, even after hydration.

```ts
connectQuery({ source, fn, target, filter? });           // single source
connectQuery({ source: { a, b }, fn, target, filter? }); // multiple (waits for all done)
```

`fn` receives `{ result, params }` per source and returns `{ params }` for the target.

For multiple sources, `filter` and `fn` receive each source's `$data` paired with
its `$dataParams`. Results keep their own inputs even when requests finish out of order.
