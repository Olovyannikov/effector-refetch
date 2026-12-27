# Migration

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

```ts
import { createBarrier, applyBarrier, timeout as limit } from 'effector-refetch';
import { query, $unauthorized } from './model';

const auth = createBarrier({ active: $unauthorized });
applyBarrier(query, auth);
limit(query, 5000);
```

The store blocks requests while `$unauthorized` is true. Keep `active` as written.
When the duration comes from a variable, the codemod keeps `limit(query, after)`
at the call site to preserve initialization order.

Review spreads and options passed through a variable. Check
`TODO(effector-refetch-codemod)` comments for unsupported imports, extra fields, `update(q, { by })` and
`keepFresh({ automatically })`. Convert time strings like `'5min'` to milliseconds.
Review the diff, format and typecheck the result.

### Upgrading from 0.27.x {#engine-access}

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
