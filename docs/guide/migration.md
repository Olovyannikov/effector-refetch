# Migration

Already using the library? Start with [upgrading from 0.27.x](#engine-access).

## Codemod (automated)

A codemod handles the mechanical parts — rewriting imports and folding the standalone operators
into the inline `createQuery` config:

```bash
npx effector-refetch-codemod "src/**/*.{ts,tsx}"
npx effector-refetch-codemod "src/**/*.ts" --dry   # preview only
```

The codemod moves supported imports from `@farfetched/core` and its contract adapters
to `effector-refetch`. It can fold `retry`, `cache`, `concurrency` and numeric `timeout` calls
into local `createQuery`, `createMutation`, `createJsonQuery` and `createJsonMutation`
calls. Named import aliases survive while still in use.

The codemod in the repository moves literal settings and inline callbacks.
It leaves variable reads, property reads, spreads and function calls where they
run. In this example, moving `times` into `createQuery` would read it before
initialization. Both `retry` calls stay in order so the final budget is three.

```ts
import { createQuery, retry } from 'effector-refetch';

const query = createQuery({ handler: (id: number) => id });
const times = 2;
retry(query, { times });
retry(query, { times: 3 });
```

For JSON requests, it drops `params: declareParams<T>()` and moves `response.mapData`
and `response.validate` to the top level. It also converts unused
`chainRoute({ route, ...startChain(q) })` wiring to `attachToRoute({ route, query })`.

### Response formats and contracts {#response-contracts}

The repository codemod keeps [`response.format`](/api/http#response-formats) and
`response.contract` together on JSON queries and mutations. Existing `isData`
predicates still validate the decoded value. Use `parse` when the contract needs
to transform it. The example shows the result after moving `validate` and
`mapData` out of `response`.

```ts
import { createContract, createJsonQuery } from 'effector-refetch';

const contract = createContract<number>({ isData: (raw) => typeof raw === 'number' });
export const count = createJsonQuery({
  request: { url: '/count' },
  response: { format: 'json', contract },
  validate: ({ result }) => result > 0,
  mapData: ({ result }) => result.toFixed(),
});
```

Check the spelling of literal formats in TODOs. Supported values are `json`,
`text`, `blob` and `arrayBuffer`. Typecheck formats supplied by variables or
function calls. If the same callback appears at both levels, the codemod
keeps both definitions for you to reconcile.

### Barriers and timeouts

These fixes are available in the repository. Until the next codemod release, run
`node codemod/bin.mjs "src/**/*.ts" --dry` from the repository root with a glob
pointing to your files.

If `query` comes from another module, the operators stay at the call site.
Here is the output for `timeout as limit` and `applyBarrier`.

Save this as `migration-operators.ts` alongside the [unread count model](#recovery).

<<< @/../examples/migration-operators.ts

The store blocks requests while `$unauthorized` is true. Keep `active` as written.
When the duration comes from a variable, the codemod keeps `limit(query, after)`
at the call site to preserve initialization order.

Review spreads and options passed through a variable. Check
`TODO(effector-refetch-codemod)` comments for unsupported imports, extra fields, `update(q, { by })` and
`keepFresh({ automatically })`. Convert time strings like `'5min'` to milliseconds.
Review the diff, format and typecheck the result.

## Upgrading from 0.27.x {#engine-access}

The codemod helps with renamed methods. Review retries, fallback subscribers
and persisted state separately before deploying the new version.

### Replace internal setters

Run the repository CLI on the model files and their consumers together so it can resolve
imported operations. For queries and mutations, including JSON operations, it replaces
`__.effect` and `__.inspect` with `effect` and `inspect`. On regular queries it also moves
`__.setData` and `__.updateData` to the [public events](/api/queries#scoped-writes).
Event references keep their identity, including when used as a `sample` target.

The following example shows the output for `user.__.setTimeout(500)`, a literal
`user.__.setRetry(…)` with `suppress: false`, and a reference to `user.__.setData`.

```ts
import { createQuery } from 'effector-refetch';
import * as refetch from 'effector-refetch';

const user = createQuery({ handler: (id: number) => ({ id }) });
refetch.timeout(user, 500);
refetch.retry(user, {
  times: 2,
  delay: () => 0,
  filter: () => true,
  suppressIntermediateErrors: false,
});
export const write = user.setData;
```

The codemod also converts standalone `setDebounce`, `setStrategy`, `setLaneKey` and
`setBarrier` calls to public operators. It keeps each call in place. On queries,
`setCache(null)` becomes `cache(query, false)` and `setFallback(null)` becomes
`fallback(query, null)`.

Review the generated TODOs before removing the old calls. Rebuild custom cache and
fallback settings with the public operators. Move validation to the query's `validate`
option. Check retry settings stored in variables, extracted setters and uses of their
return values. Old setters returned `void`, while operators return the operation.
Search for remaining `.__` accesses in wrappers, dynamic lookups and files outside the
glob. Infinite queries have a separate API. Typecheck writes to seeded queries because
the public events enforce the store's exact data type.

### Review retries and response handling

- **Reads.** A retry count covers transient failures. To retry a failed contract or
  `validate` check on a read, opt in with `retry.filter`. A custom filter replaces
  the default selection. Check your HTTP statuses and network errors too.
- **Writes.** Mutations no longer inherit retries from `createQueryFactory` or
  `$queryDefaults`. Set `retry` on each mutation that is safe to repeat.
  Use only one of `mutation.start` and `mutation.mutate` in the same list of
  targets. Each call now submits a separate operation.
- **JSON.** Include `null` in the response type and contract for HTTP 204 or 205.
  A body read or JSON decoding failure after a successful response stops retries.
  A failed validation after a successful JSON write also stops retries.
  Schema adapters now return decoded values. Remove any duplicate conversion
  in `mapData` or use an `isData` contract to keep the raw value.

### Handle fallback separately {#recovery}

An unread count of zero can mean either an empty inbox or an unavailable count.
Listen to `finished.done` for confirmed results and `finished.recovered` for
fallbacks. A fallback still resolves `startAsync` and sets `$status` to `'done'`.
It no longer fires `finished.success` or starts a dependent `connectQuery`.
Handle `'recovered'` in `finished.finally` too.
Supply the raw response to `fallback`. The query still applies the contract,
validation and `mapData` to that value.

Save this example as `migration-model.ts`. Import the [barrier setup](#barriers-and-timeouts)
once at startup so the first read waits for sign-in. If the server returns `-1`,
validation fails once despite `retry: 1`. The UI can show `0` with `$recovered`
set to `true`. The next valid count clears that flag.

<<< @/../examples/migration-model.ts

Replace `as ValidationError` casts with `isValidationError(error)` before
reading `validationErrors`. The example checks the original failure. If you
use `mapError`, apply the guard before converting it to your public error type.
Exceptions in `mapParams` and `mapData` now arrive as `MappingError`.
Use `isMappingError(error)` and inspect `stage` and `cause`.

For [operations backed by typed effects](/api/queries#effect-errors),
check `isTimeoutError(error)` before reading domain fields, even when the
constructor omits `timeout`. A scoped default can enable it later. If you type
`retry.filter` or `fallback` manually, allow `TimeoutError` and, for validated
responses, `ValidationError`. The effect's own error type stays the same.

```ts
import { createEffect } from 'effector';
import { createQuery, isTimeoutError, type ErrorOf } from 'effector-refetch';

type DomainError = { code: string };
const loadFx = createEffect<void, number, DomainError>(async () => 42);
const count = createQuery({
  effect: loadFx,
  mapError: ({ error }) => (isTimeoutError(error) ? 'expired' : error.code),
});

type DisplayError = ErrorOf<typeof count>; // string
```

Use `isRequestError(error)` to narrow the [JSON operation error](/api/http#json-operation-errors) before reading `kind` or `status`.

### Handle unnormalized failures {#raw-request-errors}

If you disable [error normalization](/api/http#error-normalization) or choose
the flag at runtime, the effect's failure type is now `unknown`. The same
applies to the input of `retry.filter`, `fallback` and `mapError`. This example
keeps the original exception on the effect and exposes a string on the query.

```ts
import { createQuery, createRequestFx, isRequestError } from 'effector-refetch';

const loadFx = createRequestFx(
  async (id: number, { signal }) => {
    const response = await fetch(`/profiles/${id}`, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  },
  { normalizeErrors: false },
);

const profile = createQuery({
  effect: loadFx,
  mapError: ({ error }) => {
    if (isRequestError(error)) return error.kind;
    return error instanceof Error ? error.message : 'Unknown failure';
  },
});
```

### Update state fixtures

If a test constructs a complete `QueryState`, add these fields to the initial
fixture. For later states, use `dataParams` and `errorParams` for the inputs
that produced the visible data and error. `params` is the input for replay.
A blocked call counts toward `inFlight` while `fetching` stays false.

```ts
import type { QueryState } from 'effector-refetch';

type State = QueryState<number, string, Error>;
const initialFields = {
  dataParams: null,
  errorParams: null,
  inFlight: 0,
  fetching: false,
  recovered: false,
} satisfies Pick<State, 'dataParams' | 'errorParams' | 'inFlight' | 'fetching' | 'recovered'>;
```

### Check cache, SSR and UI behavior

- Give each operation a stable, unique `name` for hydration across builds.
  Use the same name on the server and client. Retire old persisted snapshots
  and change the storage prefix when migrating persistent caches. To share
  entries across compatible queries, use the same adapter and `cache.namespace`.
- Set `$queryServer` to `true` in each server fork to suppress polling. To transfer
  automatic cache entries as well, opt in with `cache: { serialize: true }`.
- After `setData` or `updateData`, the next read can fetch the edited key again.
  Invalidate other affected keys explicitly.
- `refetchAll` follows fresh cursors by default and drops the remaining pages
  when a cursor disappears. For fixed offsets, set `refetchPageParams: 'stored'`
  to replay the previous page parameters.
- `useSuspenseQuery` schedules automatic starts in a microtask. In tests, wait
  for the request to start before resolving or cancelling it. Siblings with
  different parameters can load concurrently. A mounted reader keeps its successful
  result during a refresh of the same key. If you relied on the Suspense fallback
  to indicate background work, use `query.$isRefetching` for a query-wide indicator.

### Check existing call sites

- On queries and mutations, replace `__.effect` with `effect` and `__.inspect` with `inspect`.
  The deprecated aliases still reference the same objects.
- For regular queries, replace `query.__.setData` and `query.__.updateData` with
  [`query.setData` and `query.updateData`](/api/queries#scoped-writes).
  When `initialData` rules out `null`, use `typeof query` or the exact data type as
  the fifth `Query` parameter. A nullable annotation would allow unsafe writes.
- Locked barriers now delay `mapParams`, cache reads and `prefetch`. For an offline-first
  view, opt in with `createNetworkBarrier({ allowOfflineCache: true })`. For authentication,
  [include the account in your cache key](/recipes/auth-barrier#cache-entries-for-different-accounts).
- For `startAsync` and `mutateAsync`, replace message matching with
  [`isAbortError(error)` and `error.reason`](/api/queries#async-abort).
  If you annotate these effects explicitly, use `Effect<Params, Data, E | AbortError>`
  with the operation's error type `E`, or infer the type from the operation.
- Cached `start` and `startAsync` calls now [share overlapping reads](/api/queries#sharing-reads)
  by default. To preserve the previous behavior, replace `cache: true` with
  `cache: { dedupe: false }` or pass `{ dedupe: false }` to `cache(query, …)`.
  Existing explicit `true` and `false` settings keep their meaning.

## From farfetched

The mental model is close, so most code maps directly. The main shift: **bring your own
effect**, and inline options are available alongside operators.

| farfetched                             | effector-refetch                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `createQuery({ handler })`             | `createQuery({ effect })` (or `{ handler }`)                                                                                                |
| `createJsonQuery({ ... })`             | `createJsonQuery({ request, response })`                                                                                                    |
| `createJsonMutation({ ... })`          | `createJsonMutation({ request, response })`                                                                                                 |
| `retry(query, { times, delay })`       | `retry(query, …)` **or** inline `createQuery({ retry })`                                                                                    |
| `cache(query, { ... })`                | `cache(query, …)` **or** inline `createQuery({ cache })`                                                                                    |
| `concurrency(query, { strategy })`     | `concurrency(query, …)` **or** inline `createQuery({ concurrency })`                                                                        |
| `timeout(query, { after })`            | `timeout(query, ms)` **or** inline `createQuery({ timeout })`                                                                               |
| `keepFresh(query, { triggers })`       | `keepFresh(query, { source, triggers })`                                                                                                    |
| `connectQuery({ source, fn, target })` | identical                                                                                                                                   |
| `createMutation`                       | `createMutation` (+ `mutate` alias)                                                                                                         |
| `createBarrier` / `applyBarrier`       | `createBarrier` / `applyBarrier` (or inline `createQuery({ barrier })`)                                                                     |
| `@farfetched/atomic-router`            | `attachToRoute({ route, query })` (structural)                                                                                              |
| `@@trigger` consumers / producers      | every query/mutation implements `@@trigger`; `keepFresh` consumes it                                                                        |
| contracts                              | `zodContract` / `runtypesContract` / `ioTsContract` / `superstructContract` / `typedContract` / `standardSchemaContract` / `createContract` |
| `finished.{success,failure,skip}`      | same names (`success`/`failure` alias `done`/`fail`; `skip` on the `enabled` gate)                                                          |
| `$data / $error / $status / $pending`  | same names                                                                                                                                  |
| `$succeeded / $failed / $finished`     | same names (derived from `$status`)                                                                                                         |

Notable differences:

- The query wraps a **real effect** (`query.effect`), visible in devtools.
- Cancellation is real for `createRequestFx` effects (AbortSignal), not just discard.
- Both inline options and [operators](/api/operators#settings-in-a-fork) accept stores for `concurrency.strategy`, `retry.times`, `cache.staleAfter`, `timeout` and `debounce`. The `enabled` option also accepts a store. JSON queries and mutations accept stores for `url`, `query`, `body` and `headers`.
- `useUnit(query)` works directly in React and Vue via `@@unitShape`.

What's not here yet (vs farfetched): the full sourced surface on _every_ field (we source the
declarative-HTTP fields + a curated config set). See the
[roadmap](https://github.com/Olovyannikov/effector-refetch/blob/main/ROADMAP.md).

## Within 0.x

Pre-1.0 the API may still change between minor versions; breaking changes are called out
in the changelog. Notable so far:

- Web-storage cache adapters take an **options object** now: `localStorageCache({ version, maxAge })` (previously a prefix string).
