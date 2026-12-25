# Operators

Use `concurrency`, `retry`, `timeout`, `debounce` and `applyBarrier` on queries and mutations.
Use `cache`, `fallback` and `keepFresh` on queries only.
Each operator returns the original object, so `applyBarrier(saveMutation, auth)` still exposes `.mutate(payload)`.

```ts
import {
  concurrency,
  retry,
  cache,
  timeout,
  debounce,
  fallback,
  keepFresh,
  applyBarrier,
  createQuery,
  setQueryData,
} from 'effector-refetch';
```

## Migrating from internal setters

If your code called `query.__.setRetry(...)` or another configuration setter, switch to the public API below.
The setters were removed from queries and mutations. Configure each operation during setup, before creating forks.

| Previous method on `__`     | Public replacement                                                |
| --------------------------- | ----------------------------------------------------------------- |
| `setStrategy`, `setLaneKey` | `concurrency(op, { strategy, key })`                              |
| `setRetry`                  | `retry(op, { times, delay, filter, suppressIntermediateErrors })` |
| `setTimeout`, `setDebounce` | `timeout(op, ms)`, `debounce(op, ms)`                             |
| `setBarrier`                | `applyBarrier(op, barrier)` or `applyBarrier(op, null)` to detach |
| `setCache`                  | `cache(query, options)` or `cache(query, false)` to disable       |
| `setFallback`               | `fallback(query, value)` or `fallback(query, null)` to detach     |
| `setValidate`               | Pass `validate` or `contract` to `createQuery`                    |

## Settings in a fork

Standalone operators and inline options read stores in the current scope.
The example makes three attempts in the configured fork and one in a fork with no overrides.

```ts
import { allSettled, createEffect, createStore, fork } from 'effector';
import { createQuery, retry } from 'effector-refetch';

const $times = createStore(0);
const load = createQuery({
  effect: createEffect(async (): Promise<string> => {
    throw new Error('Offline');
  }),
});
retry(load, { times: $times });

const scope = fork({ values: [[$times, 2]] });
await allSettled(load.start, { scope });
```

The engine reads `concurrency.strategy` and `timeout` when it admits a run, `debounce`
before execution, `retry.times` on each failure and `cache.staleAfter` when checking
freshness. Changing a store alone does not start a request or reschedule an existing timer.

Earlier versions captured numeric settings at setup for standalone operators.
To keep a fixed value, pass a number such as `timeout(load, 5000)`.

## `concurrency`

How overlapping runs behave: `TAKE_LATEST` (default), `TAKE_FIRST`, `TAKE_EVERY`, `QUEUE`.

```ts
concurrency(searchQuery, { strategy: 'TAKE_LATEST' }); // new run aborts the previous
concurrency(saveMutation, { strategy: 'QUEUE' }); // writes run strictly one after another
```

`QUEUE` serializes runs: the next starts only after the previous settles, failures don't
break the chain, and `cancel`/`reset` flush the waiting runs (they abort as `'cancelled'`).
Combined with a lane `key` the serialization is per lane.

Add a **lane key** to make runs compete only with runs of the same key — refreshing one
table row no longer cancels its neighbours:

```ts
concurrency(rowQuery, { strategy: 'TAKE_LATEST', key: ({ rowId }) => String(rowId) });
```

Supersede (`TAKE_LATEST`) and busy-drop (`TAKE_FIRST`) apply **within a lane**; `cancel` /
`reset` still affect every lane. `$data` stays single per query — lanes partition
cancellation, not data (the last lane to settle wins the store; keep per-key _data_ in a
cached query keyed by params instead).

Try it live — three pokedex slots over the real PokeAPI, each slot is a lane:

<LanesDemo>
<template #code>

```ts
import { createQuery, createRequestFx } from 'effector-refetch';

const fetchPokemonFx = createRequestFx(async ({ slot, id }: { slot: number; id: number }, { signal }) => {
  const res = await fetch(`https://pokeapi.co/api/v2/pokemon/${id}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return { slot, id, name: data.name, sprite: data.sprites.front_default };
});

const pokedexQuery = createQuery({
  effect: fetchPokemonFx,
  // one lane per slot: refreshing slot 2 never aborts slot 1's request
  concurrency: { strategy: 'TAKE_LATEST', key: ({ slot }) => String(slot) },
});

pokedexQuery.aborted.watch(({ params, reason }) => {
  // reason: 'superseded' | 'cancelled' | 'take-first-busy' | 'disabled'
  console.log(`slot ${params.slot} dropped: ${reason}`);
});

pokedexQuery.start({ slot: 1, id: 25 }); // pikachu
pokedexQuery.start({ slot: 2, id: 1 }); //  bulbasaur — doesn't touch slot 1
pokedexQuery.start({ slot: 2, id: 4 }); //  charmander — supersedes ONLY bulbasaur
```

</template>
</LanesDemo>

Runnable script version: [`examples/concurrency-lanes.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/concurrency-lanes.ts).

## `retry`

Retries are off by default. `retry(query, 3)` allows up to three additional effect calls.
Set `retry` explicitly on each mutation that is safe to repeat. Factory defaults and
`$queryDefaults.retry` apply only to queries.

With a retry count, the library retries network failures, timeouts, ordinary effect errors
and `RequestError` statuses 408, 429, 500, 502, 503 and 504. A custom `filter` replaces
this rule. It can allow other HTTP statuses or retry a read after a `ValidationError`.
JSON decoding errors, body read failures on successful responses and validation failures
after a successful JSON write end the run even with a custom filter.

```ts
import { exponentialDelay } from 'effector-refetch';

retry(userQuery, { times: 3, delay: exponentialDelay(200) });
```

When the server sends [`Retry-After`](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)
in seconds or as an HTTP date, the longer of `delay` and `error.retryAfterMs` wins.
For example, `delay: 500` and `Retry-After: 2` give a two-second wait. The header alone
never enables retries. Invalid values are ignored. Delays over 2,147,483,647 ms end
the run with the original error. During the wait, `cancel` stops the retry and
`QUEUE` preserves order. By default, `suppressIntermediateErrors` keeps intermediate
failures out of `$error`.

## `cache`

`cache(query)` (in-memory) or a config (`adapter` / `namespace` / `staleAfter` / `key` / `swr` / `dedupe` /
`purge` / `fillOnAbort`).

By default, `cache(query)` also [shares overlapping reads](/api/queries#sharing-reads).
Use `cache(query, { dedupe: false })` for independent starts.

```ts
cache(productsQuery, { staleAfter: 30_000, swr: true, purge: loggedOut });
cache(feedQuery, { swr: { silent: true }, fillOnAbort: true });
```

- **`swr: { silent: true }`** — a failed background revalidation keeps serving the stale
  entry silently: `$error`/`$status` stay untouched, `finished.fail` still fires for
  observers (and `startAsync` still rejects).
- **`fillOnAbort: true`** — a SUPERSEDED in-flight run is allowed to finish so its
  response still lands in the cache; only its connection to `$data`/status is severed.
  Explicit `cancel`/`reset` aborts for real.

## `timeout`

Per-attempt deadline (ms): aborts the in-flight request and **fails** the run (retryable) if it
exceeds it. `0` disables it. Distinct from `refetchInterval` (poll cadence).

```ts
timeout(reportQuery, 5000); // give up a single attempt after 5s
```

## `debounce`

Wait N ms before a run executes; a newer run in the same lane started during the wait
supersedes it **before it hits the network** — a true debounce for search-as-you-type
under `TAKE_LATEST`. `0` disables.

```ts
debounce(searchQuery, 300); // or createQuery({ debounce: 300 })
```

## `fallback`

When the last attempt fails, `fallback` can supply data. The query stores the
mapped result in `$data`, clears `$error` and resolves `startAsync`. The status
is `done` and `$succeeded` is true. Use `$recovered` to identify substitute data.
A result from the effect or cache clears this flag, as does `reset`.

**Migration.** To handle substitute data, subscribe to `finished.recovered`.
Its payload includes `params`, `result` and `originalError` before `mapError`.
Recovery skips `finished.done`, `finished.success` and `finished.fail`.
It leaves the cache unchanged and does not trigger `connectQuery`, `update` or
invalidation on success. Aborted and skipped calls bypass `fallback`.
Pass `null` to detach it.

```ts
fallback(productsQuery, []); // empty list instead of an error screen
fallback(profileQuery, ({ error, params }) => cachedProfileOr(params, error));
```

TypeScript infers the callback arguments from the query. With `mapParams`, the lane key and
`fallback` receive the public params. The cache key receives the effect params.
The fallback value goes through `mapData`. If you previously supplied the mapped data,
return the original effect response shape instead.

```ts
// loadUserFx: Effect<number, { name: string }, Error>
const profile = createQuery({
  effect: loadUserFx,
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
  initialData: 'Guest',
});
cache(profile, { key: (id) => id.toFixed() });
fallback(profile, ({ params }) => ({ name: params.toUpperCase() }));
setQueryData(profile, (name) => name.trim());
```

Here `setQueryData` accepts a string or an updater returning a string. To restore the initial
value, call `profile.reset()`. For explicit annotations, the sixth type parameter of `Query`
describes the effect params. In this example you can use `typeof profile`.

## `keepFresh`

Refetch the query with its **last params** whenever a `source` store changes **or** a `@@trigger`
fires — dependency-based freshness (filters, locale, viewer, a write succeeding, a websocket ping).
No-op until it has run and while disabled.

```ts
keepFresh(productsQuery, { source: $filters }); // or source: [$filters, $locale]

// triggers: anything implementing the @@trigger protocol, or a plain effector Event
keepFresh(productsQuery, { triggers: [createProductMutation, tabFocused] });
```

`triggers` accepts our own queries/mutations (they implement `@@trigger` — `fired` = `finished.done`),
[withease](https://withease.effector.dev/) web-API triggers, farfetched-compatible triggers, or a
raw `Event`. Each trigger's `setup` is fired once when wired and stays active for the app's lifetime.

## `@@trigger` protocol

Every query and mutation **is** a [`@@trigger`](https://withease.effector.dev/protocols/trigger.html):
`query['@@trigger']()` returns `{ fired, setup, teardown }` where `fired` is `finished.done`. So a
query can drive **farfetched's** `keepFresh({ triggers })` (and vice-versa), or any protocol consumer:

```ts
import { keepFresh } from '@farfetched/core';

keepFresh(someFarfetchedQuery, { triggers: [ourQuery] }); // ourQuery succeeds → farfetched refetches
```

`isTrigger(x)` narrows to the protocol. Our units are always-on triggers: `setup`/`teardown` exist
for protocol compatibility but don't gate firing (the query runs on its own scoped lifecycle).

## `applyBarrier`

Gate an already-created query/mutation on a [barrier](/recipes/auth-barrier) (e.g. 401 → token
refresh → resume). Pass `null` to detach.

```ts
const auth = createBarrier({ perform: refreshTokenFx });
applyBarrier(userQuery, auth);
```

## Applying an operator more than once

The last value for a setting replaces the previous one, including an inline store.
For example, `retry(load, 0)` disables retries regardless of `$times` in the example above.
Replacing or disabling a cache detaches its old `purge` event from this query.
Pass the event again in the new config to retain that behavior.

The `strategy` and `key` fields of `concurrency` can change independently. Pass `key: null`
to remove the lane key. Pass `null` to detach `fallback` or `applyBarrier`.

Each call to `keepFresh`, `invalidate` or `update` adds an independent connection.
With two `keepFresh` sources, a change to either one refetches the query.

---

All of these equal the corresponding `createQuery({ … })` option — use whichever reads better.
Runnable: [`examples/operators.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/operators.ts).
