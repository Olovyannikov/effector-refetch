# effector-refetch

## 0.28.0

### Minor Changes

- f1ec889: Locked barriers now delay parameter mapping and cache reads, including prefetch. Queries read the current source in the calling scope after unlock and reuse the mapped input for retries. To keep cached data available offline, opt in with `createNetworkBarrier({ allowOfflineCache: true })`. Network calls still wait for reconnect.
- ad8f8a4: Confirmed edits through `setData`, `updateData`, `setQueryData` and `update` now invalidate the displayed record's raw cache entry. The next start for that key can fetch again. Successful optimistic edits invalidate only the key captured on acceptance. Use tag invalidation or a purge event when a mutation affects multiple filters. Pending edits and rollbacks leave the cache intact.
- 20e79d4: Queries and mutations backed by typed effects now include `ValidationError` for contracts and validators and `MappingError` for parameter and result mappers. This also applies to factory methods. Narrow these errors before reading domain-specific fields in `mapError` or on public failures. Retry filters and query fallbacks can receive validation errors. The underlying effect keeps its declared error type.
- 1192fe1: Choose a success reader with `response.format` on `createJsonQuery` and `createJsonMutation`, or pass `{ format }` as the second argument to `createJsonRequestFx`. The new `text`, `blob` and `arrayBuffer` formats infer their result types, including `null` for HTTP 204 and 205. The default remains `json`. Request encoding, HTTP error handling and protection against replaying successful writes are unchanged.
- ba7124c: Add `read` and `write` policies to `createQueryFactory` for regular and JSON operations. For example, use `read.concurrency: 'TAKE_LATEST'` for searches and `write.concurrency: 'QUEUE'` for saves. Individual operations override their policy, which overrides flat factory defaults. Configure retries explicitly on each mutation.
- 68d4204: Add `resetOn` to `createQueryFactory`. An event, store update or effect call can trigger the existing scoped group reset. Pass a list to handle multiple session changes or use `logoutFx.done` to reset only on success. Reset cancels reads, restores their initial state and clears their caches. Mutations are unaffected.
- d5d5917: Use `createQueryFactory().reset` on logout or account changes to cancel the factory's queries, restore their initial state and purge their cache namespaces in the calling scope. This includes prefetched and manually seeded entries. Mutations keep their state.

  Purging a query now releases its waiting prefetches even when a barrier stays locked.

- 3ed6f05: Fallback results now emit `finished.recovered` and `inspect.recovered` with the mapped result, public params and `originalError` before `mapError`. Each recovered `settled` outcome also carries this error. The logger omits the raw cause.

  **Migration** — Subscribe to `finished.recovered` for fallback results and handle the new `recovered` status in `finished.finally`. Recovery no longer fires `finished.done`, `finished.success` or downstream success triggers. Multi-source connections wait for a real result from every source.

  The query still resolves `startAsync` and reports `$status` as `done`. Use `$recovered` or `recovered` on query state and bindings to identify substitute data, including after hydration.

- 9e82eb3: Await an infinite query with `startAsync`, `fetchNextAsync`, `fetchPreviousAsync`, `refetchAllAsync` or `prefetchAsync`, also available through `useUnit(feed)`. Each effect returns the pages committed by that call. Skipped optional loads resolve with `null`. Failures reject with the public error and discarded calls reject with `AbortError`.
- 034e79e: Infinite queries now expose `cancel()` directly and through `useUnit(feed)`. It stops page loads, prefetch and window reloads in the current scope while keeping the selected params, loaded pages and cursors. Use `reset()` to clear the feed as well.
- 8bee6bc: Infinite queries can now fetch the next and previous pages concurrently. Repeated cursors in flight or already retained in the window are skipped. Use the directional loading and error stores to drive each control independently. If a `maxPages` eviction removes the boundary of an outstanding request, its late result is ignored to keep the window contiguous.
- 4cbabc9: Use `feed.selectItems(page => page.items)` to derive a flat item store from an infinite query. Pass `{ dedupeBy: item => item.id }` to keep the first occurrence of each key in the current window. Pages, cursors and async results stay unchanged.
- 5108d60: Infinite queries now default to `refetchPageParams: 'fresh'`. `refetchAll()` and tag invalidation follow fresh cursors from the first retained page and replace pages and params together. A missing cursor drops the obsolete tail. Set `refetchPageParams: 'stored'` on `createInfiniteQuery` to preserve the previous behavior for fixed offsets.
- 939d67b: Opt into per-filter infinite query windows with `cache: { maxEntries: 5 }`. Returning to a retained filter restores its pages and cursors together. `maxPages` still limits each window. Entries are local to the Effector scope, stay out of SSR snapshots and are cleared by `reset()`. Use `refetchAll()` to refresh the selected window.
- 1bfe21f: Explicit and factory invalidation now clear all cached keys by default, including other filters and prefetched entries. Only queries that have run revalidate immediately. Pending optimistic edits survive ordinary invalidation.

  **Migration** — Use `keys: 'current'` to limit eviction to the displayed key. Set `revalidate: false` to evict entries and mark visible data stale without starting a request. Both options work with `invalidate`, `factory.invalidate` and `invalidateTag({ tags, ... })`. Existing tag strings and arrays still work. Subscribers to `invalidateTag` should also handle the new object payload.

- 213781f: Isolate automatic caches per query and fork. Supplied adapters now use namespaced keys and query-level purges. Use a unique stable query name for persistence or SSR transfer. To share entries and invalidation deliberately, use the same adapter and `cache.namespace` on compatible queries.

  Existing persistent keys are ignored. Start with a new storage prefix, retire old snapshots and let queries refill the cache. Custom persistent adapters should provide `purgePrefix` or `dump` to clear entries from previous sessions.

- 740a91e: Add `createJsonQuery` and `createJsonMutation` to query factories. JSON reads share query defaults, invalidation, cancellation and reset. JSON mutations inherit only the barrier, concurrency and debug options. Configure retries explicitly on each mutation.

  Standalone JSON queries and mutations now accept `barrier` and `debug`. JSON queries also accept `refetchInterval` and `structuralSharing`.

- c1a8610: JSON queries and mutations now include `ValidationError` for contracts and validators and `MappingError` for `mapData` in their TypeScript error types. This includes factory methods. Narrow with `isRequestError(error)` before reading `kind` or `status`, including inside `mapError`. The underlying effect keeps `RequestError`. Retry and fallback behavior is unchanged.
- 72e23e0: Support `handler` with `mapParams` and optional `source` in the types for `createQuery` and `factory.createQuery`. The handler and cache key receive mapped inputs while callers use the public input. Export `CreateQueryMappedHandlerConfig` for reusable configurations.
- d445b60: Exceptions in `mapParams` and `mapData` now reach `mapError` as a `MappingError` with a typed `stage`. Use `isMappingError(error)` to narrow the failure. If you compared the raw exception by identity, compare with `error.cause` instead. SSR restores the stage and message and omits the cause.

  An unusable stale preview now counts as a cache miss. The refresh reports one outcome even with silent revalidation enabled. Prefetch skips invalid parameters, while explicit cache operations reject with the classified error.

- ed9932d: Queries and mutations expose `$inFlight` for the number of outstanding accepted calls and `$fetching` for active effect execution. Queued and deduplicated calls each count once. Retries reuse their reservation. `$pending` stays true while `$inFlight` is positive, including barrier waits and retry delays. Prefetch and discarded attempts are excluded.

  The fields are also available through query state, `useUnit` and the React, Vue and Solid query helpers. Add `inFlight: 0` and `fetching: false` to hand-written initial `QueryState` fixtures.

- 5349b3e: Extract operation types with `RawResultOf`, `DataOf`, `PageOf`, `PageParamOf` and `ItemOf`. `ParamsOf` and `ResultOf` now support infinite queries. For a feed, `RawResultOf` gives one page and `ResultOf` gives the page array returned by `startAsync`.
- 91def22: Infer standalone operator callbacks from the operation. With `mapParams`, cache keys receive effect params and concurrency keys receive public params. Mutations now accept `applyBarrier`, `concurrency`, `retry`, `timeout` and `debounce` in TypeScript.

  Keep each query's data type through `mapParams`, `combineQueries`, bindings and updates. Supply the raw effect result to `fallback` before `mapData`. For a non-nullable query, use `reset()` to restore initial data instead of writing `null`. If you annotate a query with mapped params, use `typeof query` or specify the effect params as the sixth `Query` type argument.

- 0079bcb: Use `optimisticUpdate({ applyOn: 'execute', ... })` to show an edit when the mutation's first effect attempt starts. Queued and blocked writes keep their original record and edit order. Cancelling before execution leaves no edit, even with `rollbackOnFailure: false`. Retries reuse the same edit. The default `'accept'` keeps immediate feedback.
- d3c56a2: Share optimistic edits per query, key and fork. Parallel mutations now settle by run identity in start order, including calls with identical params. Resetting the target detaches pending edits. Successful writes clear the target query's cache namespace.

  Use the optional `isApplied` predicate to recognize an insert already present in a refreshed snapshot. Keep callbacks pure because edits can be replayed. `commit` receives the mapped mutation result. SSR transfers the confirmed snapshot without pending edits.

- 8830e4a: Queries and mutations expose `$dataParams` and `$errorParams` for the public inputs that produced the displayed data and error. Use `$params` for replay. Multi-source `connectQuery` now pairs each result with its own input even when requests finish out of order.

  Add `dataParams` and `errorParams` to hand-written `QueryState` fixtures, using `null` for an initial state. Discard persisted SSR snapshots on upgrade. Failure snapshots now store error params separately from the input for retained data. The `paramsSerialize` codec or `'ignore'` setting applies to both.

- d1567c8: Contracts can now transform responses. Use `createContract({ parse })` with a synchronous value or a promise. The parser receives the raw response and `{ signal }`. Validation, mapping and the visible result use the decoded value. The original effect, cache and fallback input stay in the raw response type.

  The Zod, Standard Schema, runtypes, io-ts, superstruct and typed-contracts adapters now use their decoded outputs. Zod and Standard Schema support asynchronous validation. If you already perform the same conversion in `mapData`, remove it or use a legacy `isData` contract to retain the original value. Parser failures surface as `ValidationError`. Returning `undefined` fails validation, so use `null` for an empty result.

- b5e94e5: Remove internal configuration setters from query and mutation objects and types. Use the public operators or inline options to configure each operation. Existing data write events and the compatibility aliases for effect and inspect remain available.
- 681866e: Queries and mutations expose `effect` and `inspect` directly. Use `operation.effect` for fork overrides and `operation.inspect` for execution events. The deprecated `__.effect` and `__.inspect` aliases still point to the same objects. `attachQueryLogger` now accepts mutations as well as queries.
- 82ccd5f: `mapError` can now return a distinct public error type on queries, mutations, JSON helpers and infinite queries. Stores, failure events, inspection and async calls expose the mapped value. The original effect, retry filters and fallback callbacks keep the raw error. Discarded calls still reject with `AbortError`.

  Exceptions from `mapParams` and `mapData` now pass through the mapper. `inspect.retry` also receives the mapped error, even when intermediate store updates are suppressed. Keep the mapper pure and handle unexpected failures. Throwing or returning `undefined` preserves the original error.

- e214597: Use `query.cache.read`, `query.cache.write` and `query.cache.remove` to access a single cached response by public query params in the calling scope. These effects work with raw results before `mapData` and leave the displayed data unchanged. Reads return `null` on a miss or `{ value, storedAt, fresh }` on a hit.
- 618cebe: `createRequestFx` now types failures as `unknown` when `normalizeErrors` is `false` or may be disabled at runtime. Narrow failures with `isRequestError` before reading `kind` or `status`. Omitting the option or passing literal `true` keeps the `RequestError` type. Runtime normalization and cancellation are unchanged.
- d17c0b6: Use `RequestError.kind` to distinguish HTTP status errors, rejected fetches, timeouts, JSON parsing, body reads and other request failures. `isHttpError(error, 404)` now narrows the status to `404`. Original exceptions are available locally as `cause` when present. SSR preserves the classification and omits the cause and response data.

  A raw string thrown by a handler, such as `'timeout'`, is now classified as a request failure. The timeout guard still recognizes `new RequestError(message, { reason: 'timeout' })`.

- cbb6b81: Retries remain opt-in. A retry count now covers HTTP 408, 429, 500, 502, 503 and 504, network failures, timeouts and ordinary effect errors. Use a custom `filter` to opt into other HTTP statuses or read validation failures. JSON decoding failures and validation failures after a confirmed JSON write stay terminal.

  Mutations no longer inherit retry counts from `createQueryFactory` or `$queryDefaults`. Set `retry` on each mutation that is safe to repeat or call `retry(mutation, options)`.

  HTTP helpers expose `RequestError.retryAfterMs`. An eligible retry waits for the longer of the configured delay and the server's Retry-After value.

- 0cba08e: Queries and mutations now expose `started` and `settled` events with a numeric `runId` and the original public params. Each call gets one terminal status of `done`, `fail`, `skipped`, `aborted` or `recovered`. Retries keep the same ID. Deduplicated calls share an outcome and keep separate IDs. Existing `finished.*` and `aborted` payloads stay unchanged.

  Every start from the same clock is now processed separately. If a single Effector target list includes both `mutation.start` and its alias `mutation.mutate`, remove one to avoid submitting two writes.

- 772ea09: Standalone operators now read retry counts, timeouts, debounce delays and cache freshness from the active scope. Pass a number to keep a fixed setting. The standalone concurrency strategy also accepts a store.

  The latest setting replaces earlier inline or standalone stores. Replacing a cache detaches its old purge event. Include the event again in the replacement config to keep clearing that cache.

- 26e6a4b: Use `query.setData` to replace confirmed data and `query.updateData` to transform it in the current Effector scope. Both events are available through `useUnit(query)` and the React, Vue and Solid `useQuery` helpers. They preserve pending optimistic edits and leave cached responses untouched. Existing `setQueryData` calls still work. The old `query.__.setData` and `query.__.updateData` aliases are deprecated.

  TypeScript now checks writes against the exact data type. If you annotate a query with non-null `initialData`, prefer `typeof query` or pass the exact data type as the fifth `Query` parameter. A nullable annotation would allow unsafe writes.

- af7aa1c: Set `fork({ values: [[$queryServer, true]] })` for each SSR request to suppress polling and limit barrier waits to five seconds. Pass `{ barrierTimeout: ms }` instead of `true` for a custom limit. Background poll timers no longer hold `allSettled` open. Calling `cancel` or `reset` clears the timer.

  Hydration restores settled status, params and errors and checks cache expiry. Error snapshots omit stacks, bodies, causes and custom fields outside the public allowlist. Keep messages safe to display. Discard persisted snapshots from older versions on upgrade. Transfer cache entries separately if the client calls `start` again.

- 8a94a79: With caching enabled, overlapping `start` and `startAsync` calls now share one execution by default for the same mapped cache key, lane and scope. Each caller keeps its own lifecycle events and receives the first caller's mapped outcome. Set `cache: { dedupe: false }` to retain independent admission, especially if `mapData` depends on public parameters omitted from the key.

  `QUEUE` keeps each call separate. Forced `refresh` and `refetch` calls still follow the concurrency strategy independently unless you explicitly set `dedupe: true`. Uncached queries, mutations and prefetch are unchanged.

- 03e63af: Export the `Operation<Params, Result, Error, Data>` interface for helpers that accept queries, mutations and infinite queries. It preserves public inputs, async results, mapped failures, the exact data store type and common `useUnit` fields. Existing runtime units stay unchanged.
- 3005db5: Use a unique, stable `name` for each query, mutation and infinite query that hydrates across bundles or browser reloads. Named store keys are unchanged. Unnamed operations now restore only into forks of the same definition in the same library instance. This prevents creation order or a shared effect SID from assigning data to another operation. Discard old persisted snapshots that used implicit IDs.
- 3e09630: Automatic query caches now keep their entries in a private Effector store per query and fork. Set `cache: { serialize: true }` on a named query to transfer all keys, raw results and timestamps through `serialize(scope)`, including prefetched entries. This stays off by default. Explicit adapters and `$queryCache` overrides still use `dehydrate` and `hydrate`.
- db9eb4a: Isolate React `useSuspenseQuery` reads by scope, query and parameters. Siblings with different keys can now run concurrently, even under the default `TAKE_LATEST` policy. A cancelled read can retry without waiting for the old transport.

  If components should share a request, pass equivalent JSON-compatible public and mapped params. Automatic starts now run in a microtask. Use `query.$data` or `useQuery` for the query's single shared view. Hydrated reads load again when the snapshot omits params or a dynamic source supplies mapped params.

- aa81b41: Discarded `startAsync` and `mutateAsync` calls now reject with `AbortError`. Use `isAbortError(error)` to read `error.reason` without parsing the message. Async effect failure types now reflect the operation's declared error type plus `AbortError`. Timeouts remain request failures.
- 1610c38: Typed queries, mutations and infinite queries now account for deadline failures even when a timeout is configured after construction. The new `TimeoutError` type describes the `RequestError` narrowed by `isTimeoutError`. Use the guard before reading domain-specific fields, including in `mapError`, retry filters and query fallbacks. The underlying effect's error type, retry policy and default timeouts are unchanged.

### Patch Changes

- ea07dfa: Accept Apollo Client 4 directly in `apolloHandler`. If a query resolves without data, propagate the Apollo error or reject with a descriptive error. Partial results with defined data still pass through.
- 12a646b: React, Vue and Solid `useQuery` and React `useSuspenseQuery` now reject a live query created with a different Effector runtime. This prevents a scoped refresh from writing to global state. Load the query, provider and hook through the same module system in each app. Server and client can still exchange serialized snapshots across ESM and CommonJS.
- cd7b57a: Prevent cancelled or reset writes from running when a barrier opens. Late completions cannot release a newer queue or overwrite its result.
- deca97e: Keep polling stopped after `query.cancel()` even when the interval or enabled state changes in the same event or later. A new accepted call can resume polling after it settles. Cancellation remains local to the current scope.
- 7b91475: React `useSuspenseQuery` now rechecks a disabled query's key when its `source` changes before the first commit. Returning to a preloaded key displays its result without a new request. A locked barrier still delays the check until unlock.
- eba1681: Return `null` for HTTP 204 and 205 in JSON effects, queries and mutations. Include `null` in the response type and contract for endpoints that can return these statuses. Malformed JSON and body read failures now stop retries and preserve the original exception in `RequestError.cause`. A failed contract or validator no longer repeats a successful JSON write.
- 6dead97: Restore `$initialError`, `$nextPageError` and `$previousPageError` independently when hydrating an infinite query. Each uses the same public error fields as `$error`. A successful load at the opposite end of the feed no longer makes a retry prompt disappear during hydration.
- a18313c: Infer the page, filter and failure types in `createInfiniteQuery` callbacks when `createEffect` is written inline. Cursor callbacks now receive the same types as with a separately declared effect.
- 009f584: Keep infinite query pages, errors, loading flags and SSR snapshots aligned with the last accepted filter. A dropped `TAKE_FIRST` start preserves the current window. Reset immediately clears pending work, including queued pages, retries and barrier waits. A new selection interrupts `prefetch` and `refetchAll`. Both background paths now honor the configured per-attempt timeout.
- 1040a7b: Preserve inherited factory options when an operation passes `undefined`. This keeps regular and JSON queries and mutations behind their configured barrier. Scoped `setQueryDefaults` patches also keep existing values for `undefined` fields. Explicit zero and false values still override defaults.
- b4adafe: Infer callback inputs from inline `createEffect` calls in `createQuery`, `createMutation` and both `createQueryFactory` methods. TypeScript now checks `mapData`, `validate` and `mapError` against the same types as with a separately declared effect.
- 798ec63: Fix `attachQueryLogger` durations for overlapping executions with identical params, including across forks. Each timer starts at the latest attempt of its own execution. A cache hit no longer inherits the time of a cancelled request.
- f6e58c9: React, Vue and Solid now check the cache deadline when a component mounts with `refetchOnMount: true`. Data that expires after a successful read or hydration refreshes with the last query parameters in the component's scope.
- 4c4081f: In React, Vue and Solid, unbound events now reach the root again after a `refetchOnMount` refresh succeeds or fails and the component's scope settles. Skipped refreshes add no wait. Accepted refreshes share one wait per busy scope with polling, browser listeners and React Suspense.
- 822ec64: Preserve explicit `null` query inputs during automatic refreshes, invalidation and hydration. This keeps `null` and `undefined` cache keys separate, including React Suspense reads. The public parameter stores still show `null` for both inputs.
- b7353ea: Keep `createNetworkBarrier()` open during server rendering, including on Node.js versions that expose a partial `navigator`. In browsers, only an explicit `navigator.onLine === false` starts the barrier locked.
- 123a73e: Preserve query order across asynchronous cache reads and retries. Late cache results can no longer replace newer data under `TAKE_LATEST`. `TAKE_FIRST` stays busy during backoff and `QUEUE` finishes all attempts before starting the next request. Cancellation clears retry timers, and `$pending` stays true until the last active run settles or is cancelled.
- d47e5ed: Prevent late query, prefetch and superseded results from repopulating a purged cache. Query-driven purges wait for earlier adapter writes. Later reads and writes in the same namespace wait for cleanup. If removal fails, reads bypass that namespace until a successful purge. Pair the purge event with `query.reset` on logout to clear visible state and cancel active runs.
- c4a7d46: Pause polling when `refetchInterval` exceeds 2,147,483,647 ms, including `Infinity`. These delays could overflow into a one-millisecond refresh loop. Setting a supported interval in the store resumes polling with the latest params.
- 468fbf0: Respect `restartOnUpdate: false` when a router such as `@effector/router` emits `opened` again during navigation within the same route. The next open after `closed` starts the query even with `resetOnClose: false`.
- 260bea9: Fix React 18 rendering of `EffectorQueryDevtools` by using the application's JSX runtime in both ESM and CommonJS builds.
- cc057b6: Keep the original request failure and readable HTTP status when a client exception has throwing getters. An inaccessible response body no longer triggers a retry for an otherwise terminal 404. Missing, unreadable or non-string messages fall back to `Request failed`. Disabling normalization still passes through the original rejection.
- aac9282: `keepFresh`, `refetchOnWindowFocus` and `refetchOnReconnect` now reject a live query from a different Effector runtime before setting up triggers or browser listeners. Use the same Effector instance for the query and its refresh helpers. Server and client builds can still exchange serialized snapshots.
- 6b6550e: Scoped focus, reconnect, network barrier and abort listeners now share one wait for the scope to settle. Repeated events no longer accumulate callbacks while another request waits at a barrier. Each event still fires immediately and refreshes follow the query's concurrency policy.
- 07e7ad3: Fix `query.cache.write` hanging on Effector 23.0.0 when a contract uses synchronous or asynchronous `parse`. Writes finish in the calling scope, validate the parsed result and store the original response.
- f04d2cf: After a fork finishes an asynchronous polling refresh and settles, unrelated unbound events now reach the root again. Polling timers stay independent per fork and share one pending wait with browser and abort listeners while the fork is busy.
- 692e46f: Settle each `startAsync` and `mutateAsync` call with its own outcome, including concurrent writes with identical params. Explicitly deduplicated calls share the same execution. Cancelling or resetting a query releases its barrier waiters without unlocking the barrier.
- f8e3cc4: Overlapping `refetchOnWindowFocus` or `refetchOnReconnect` subscriptions now trigger one refresh per browser event for each query and scope. Each cleanup function releases only its own subscription. Removing the last listener leaves active requests running.
- 6904665: React, Vue and Solid `useQuery` now share a pending request when several components mount with `refetchOnMount` in the same scope. Both `true` and `'always'` leave manual requests running. A later mount can refresh again after success or failure.
- e981f9c: React `useSuspenseQuery` keeps a mounted key's successful value visible during a background refresh in the same scope. Cancellation preserves the previous result. A terminal refresh failure still reaches the nearest Error Boundary. For a refresh indicator, use the query's `$isRefetching` store.
- 5884fdc: React's `useSuspenseQuery` now recognizes a same-key retry after an Error Boundary remounts the reader, even if an older request is still in flight. The reader waits for the retry or uses its latest settled result.
- 1bd2648: React's `useSuspenseQuery` now wakes on the first matching completion when requests overlap before the initial render commits. A slower request can finish independently, and manual `startAsync` callers still receive their own results.
- c4b2660: React `useSuspenseQuery` now retries a suspended first read when its `source` changes. A different mapped key can load before the earlier request finishes. An unchanged key reuses the pending request, and manual callers still receive their own results.
- 2a00544: Mounted React Suspense readers now display accepted refresh results for their own key in completion order under `TAKE_EVERY`. A slower request can stay pending while a faster response updates the view. Cancelling the remaining request keeps the latest result visible.
- f0b346f: React's `useSuspenseQuery` now releases the previous observer and cancels retained result timers immediately on `query.reset()` in the affected scope. Repeated resets no longer accumulate subscriptions while React waits for another resource.
- 0e32016: React's `useSuspenseQuery` now keeps a retained result up to date while another key delays the first render. A matching refresh can replace the result or send an error to the Error Boundary. Reads that join a manual request share the same wait for scope settlement as automatic loads.
- e0f815a: After an automatic React `useSuspenseQuery` load succeeds or fails and the Provider's scope settles, unrelated unbound events now reach the root again. Concurrent reads share one wait with browser listeners and polling in the same scope.
- 5bdfc2d: React's `useSuspenseQuery` now releases saved results when independent readers finish loading at different times, even if the first component unmounts before the second one finishes. Returning to an earlier key no longer displays stale data from the render retry window.
- 08ecc70: React's `useSuspenseQuery` preserves a shared result when one component unmounts while another is still waiting for a second key. The remaining component can display the latest result or report a refresh error without starting a duplicate request.
- 786205f: React's `useSuspenseQuery` now releases earlier results when the last pending reader reaches an Error Boundary. Reopening a different key without a cache loads fresh data while mounted readers keep their results.
- 95fa9d5: React `useSuspenseQuery` now reuses the last matching success or failure when another key is loading at mount. This avoids a duplicate request and an unnecessary fallback for preloaded or hydrated data. The query's public pending state is unchanged.
- f14c6cb: React's `useSuspenseQuery` now rechecks the barrier and `$enabled` before an automatic start. If a layout effect blocks the request after render, the hook waits and checks the current key again on resume. This prevents a response from being reused for an earlier source value.
- 2b53dc3: React's `useSuspenseQuery` preserves the original 30-second retention window when another component mounts and unmounts while a reader waits for a second key. The waiting reader can reuse the saved result or report a refresh error without an extra request.
- f343096: Validate prefetched responses before caching them. Treat invalid entries from supplied or restored caches as misses, including during stale-while-revalidate.
- aa66f35: Settle queries and mutations when a validator or contract throws a value whose message cannot be read or formatted. The resulting `ValidationError` retains the original cause and rejected input. Queued runs can proceed and joined callers receive the same failure.

## 0.27.0

### Minor Changes

- 24b3616: Support `createBarrier({ active: true })` for an initial lock and `active: $store` for reactive barriers. Query prefetch now waits for the barrier before calling the effect.

## 0.26.3

### Patch Changes

- 63598cd: No runtime changes. A release cut to exercise the publish path end-to-end after switching npm authentication to trusted publishing (OIDC), so a broken release pipeline surfaces now rather than at the next real release. Carries the release-automation docs and the clearer `npm whoami` diagnostic in `release.yml`.

## 0.26.2

### Patch Changes

- 5a7686d: Release automation: the publish now tags `v<version>`.

  `scripts/release.mjs` publishes with `pnpm publish`, which never created git tags — so no version in this repository's history had one. It now creates and pushes an annotated `v<version>` after a successful publish, and the step is self-healing: a version that is published but untagged gets its tag on the next run.

  A failed tag push warns instead of failing the job — the package is on npm either way, and a red release job over a missing tag reads as "the release broke".

## 0.26.1

### Patch Changes

- 1912d9c: Fix refetch triggers for queries without params and SSR serialize noise.
  - `keepFresh`, `refetchOnWindowFocus` / `refetchOnReconnect` and `refetchOnMount` (React, Vue, Solid) now treat a query as "has run" by `status !== 'initial'` instead of `params != null`. Effector never stores `undefined`, so a query started without params (void) kept `$params === null` and was never refetched (e.g. on a locale change).
  - `invalidateTag`, `invalidate({ on, refetch })` and `factory.invalidate` now replay `params ?? undefined` instead of the raw stored value. For a void query the stored value is `null`, which is a **different cache key** from the `undefined` a plain `start()` passes (`"null"` vs `""`) — so the invalidation wrote its fresh result into a second entry and the next `start` served the stale pre-invalidation one.
  - The internal polling token `$pollId` is `serialize: 'ignore'`, so `serialize(scope)` no longer logs "store should have sid" after a query `reset`.

## 0.26.0

### Minor Changes

- b8b8961: External cancellation: `attachToAbortSignal` and `factory.cancel`.

  A query owns the `AbortSignal` it hands its own handler, but nothing let an **outside** signal — a router's / framework's `AbortController` — reach it. The intuitive workaround, putting the signal into the query params, breaks SSR serialization (`$params` is serialized state).
  - `attachToAbortSignal({ signal, target, scope })` fires `target` (one event or an array, typically `query.cancel`) when the signal aborts, in the given scope. It returns `{ aborted, dispose }`: `aborted` tells you the signal was **already** aborted at attach time — such a signal never emits `abort` again and there is no run to cancel yet, so the only thing that helps is not starting the work. Guard on it in a loader, or a request whose client is already gone is served in full.
  - `factory.cancel` aborts the in-flight runs of every query a factory created. No predicate, unlike `invalidate`: cancelling an idle query is already a no-op, and narrowing is just `someQuery.cancel()`.

  Docs: the SSR-loader bridge in the cancellation recipe, and a "Cancel a group of queries" section next to the group invalidation one.

- 371911d: `paramsSerialize` — a codec for `$params` across the SSR boundary.

  `$params` is serialized state (a hydrated client replays it for `refetchOnMount` / `invalidate` / `keepFresh` / tag refetches), so anything not JSON-shaped degraded silently: a `Date` came back a `string` with the types still promising a `Date`, and a `cache.key` built from it produced a different key on each side of the boundary — so the entries the server warmed were missed and everything refetched.

  ```ts
  createQuery({
    effect,
    paramsSerialize: {
      write: (p) => ({ from: p.from.toISOString() }),
      read: (j) => ({ from: new Date(j.from) }),
    },
  });
  ```

  It passes straight through to effector's own per-store `serialize`, so `'ignore'` works too (farfetched's behaviour — at the cost of a hydrated client no longer knowing what to refetch with). `read` may declare the exact shape `write` produced, and the callbacks never see the empty store. Available on `createQuery`, `createMutation` and `createInfiniteQuery` (public params; page params still ride in `$infinite` and must be JSON-shaped).

  Also declares `paramsSerialize` on `CreateMutationConfig`, which the engine already honoured.

### Patch Changes

- e6fbc45: Fix: a failing cache **read** no longer swallows the run.

  `lookupFx` performs the cache read, and every downstream branch was clocked on its `doneData` — nothing was wired to its failure. So a rejecting `adapter.get()` (IndexedDB or a remote cache having a bad moment) or a throwing `cache.key` made the run vanish: no network call, no lifecycle event, `$status` left as it was, and `$data` still showing the **previous** params' result — stale data presented as fresh.

  A failed read is now treated as a **miss** and falls through to the network, in the main path and in `prefetch`: a cache is an optimization, never the source of truth, so a flaky one should degrade to "slower", not to "the query stops working".

  The failure is no longer silent either — `query.__.inspect.cacheError` (`{ params, error }`) reports it, and `attachQueryLogger` emits it as `cache-error`.

## 0.25.0

### Minor Changes

- 3daf56d: `createInfiniteQuery`: per-direction errors, so a failed `fetchNext` no longer looks like a failed feed.
  - New stores `$initialError` / `$nextPageError` / `$previousPageError` (also on `@@unitShape`). Each holds the last failure of that direction, clears when that direction is retried and on `start` / `reset`, and never clears another direction's error. A failed `refetchAll` touches none of them.
  - `finished.fail` now carries `direction: 'initial' | 'next' | 'previous' | 'refetchAll'`.
  - `$error` / `$status` keep their current aggregate meaning — additive, nothing breaks.

- 3daf56d: `createInfiniteQuery`: consume pages as a stream, with an opt-out of accumulation.
  - `finished.done` now carries `pageParam` and `direction: 'initial' | 'next' | 'previous'`, so a normalizing consumer knows whether to replace, append or prepend without diffing `$pages`.
  - New `accumulate: false` option: the query keeps only the last page (enough to drive the cursors) and every page arrives through `finished.done` — for feeds whose pages belong in an external normalized store. With it, cursor callbacks see that page alone, `maxPages` is moot, and `refetchAll` reloads just the current page.

  Both additive; `accumulate` defaults to `true` and the window behaves exactly as before.

- 3daf56d: `createInfiniteQuery`: `prefetch(params)` — warm a feed that is not on screen yet.

  `start` was the only way to load a collapsed sidebar or the next tab ahead of time, and a failure there rendered a list the user never opened as broken. `prefetch` loads the first page in the background: on success the window is filled exactly as `start` would fill it (pages, cursors, `$params`, `$status: 'done'`); on failure nothing is touched, so the next real `start` is still a cold first load.

  It is a no-op once the feed has pages or while a real run is in flight, a `start` arriving mid-flight wins (the prefetched page is discarded), and a locked barrier holds it. Reported by the new `$isPrefetching`, deliberately outside `$pending` so a background warm-up never reads as loading.

## 0.24.0

### Minor Changes

- 82ad4af: The OpenAPI plugin can now generate infinite queries. Opt in with `infinite` and every paginated
  operation gets a `createInfiniteQuery` twin next to its plain query, with the cursor wired into
  the SDK call's query params. Operations are picked by the spec's own pagination flag (hey-api
  marks `page` / `offset` / `cursor` / …), overridable via `match` and `pageParam`.

  The one thing a spec cannot describe — where the next cursor lives in the response — stays
  yours: `getNextPageParam` (and the optional `getPreviousPageParam`) is a `{ module, name }` the
  generated file imports, and every option except `match` / `suffix` also takes a function, so one
  config can serve several pagination styles. First-page values default by cursor name (`page` →
  `1`, `offset` / `start` → `0`, otherwise `null`); a `null` cursor makes the page param nullable
  and the first request goes out without the parameter at all.

## 0.23.0

### Minor Changes

- e7871ce: `refetchAll` now retries the pages of the window reload. It runs its own sequential loop
  outside the page query, so the graph retry never reached it: a 401 mid-window locked the
  barrier and refreshed the token, but nothing replayed the page and the whole reload failed
  with an already-renewed token. The loop now runs the attempts itself, using the same `retry`
  config the page fetches use (times / delay / filter) and waiting on the `barrier` before every
  attempt, so the replay picks up the fresh token. `retry.times` is read through the effect's
  source, so a `Store<number>` stays fork-correct.

  This supersedes the "`refetchAll` … is not retried" note from the previous release.

## 0.22.0

### Minor Changes

- 3de40f3: `createInfiniteQuery` now accepts `retry` and `timeout`, forwarded to the page fetch — so
  `start` / `fetchNext` / `fetchPrevious` can replay a failed page, and a retried attempt waits at
  the `barrier` (the 401 → refresh → retry flow now works for paginated feeds). `refetchAll` still
  runs outside the page query and is not retried, but it re-checks the barrier before **every**
  page instead of only once, so a refresh starting mid-window holds the remaining pages.

  `createBarrier` is fork-isolated: the lock flag and the queue of waiting runs both live in
  stores, so concurrent scopes (SSR requests, tests) block and release independently instead of
  sharing one no-scope lock. `barrier.__.wait()` is deprecated in favour of the new
  `barrier.__.waitFx` effect. Locking from outside effector's call stack (an HTTP layer that saw a 401) now needs `scopeBind(barrier.lock, { safe: true })`, and `createNetworkBarrier` takes an
  optional `{ scope }` so its `online`/`offline` listeners lock the right scope.

## 0.21.0

### Minor Changes

- 6feb6db: Add `barrier` option to `createInfiniteQuery` — gates `start`, `fetchNext`, `fetchPrevious`, and `refetchAll` on a barrier (e.g. token refresh).

## 0.20.0

### Minor Changes

- bc1fa44: Farfetched-compatible status flags on queries **and** mutations: `$succeeded`
  (`$status === 'done'`), `$failed` (`'fail'`), `$finished` (settled either way). Derived from
  `$status`, so they transfer through SSR serialize automatically. Closes another migration gap —
  `mutation.$succeeded` now works as-is.

## 0.19.2

### Patch Changes

- c94e8e9: Hotfix for 0.19.1, which shipped with **empty type declarations** (every `dist/*.d.ts` was a
  bare `export { }` — `Module '"effector-refetch"' has no exported member 'createQuery'`): the
  d.ts rollup silently produces empty stubs on TypeScript 6, which had just become the build
  toolchain. The declarations pipeline is pinned back to TypeScript 5.9 (the fast native TS 7
  typecheck is unaffected), and the build now fails loudly if the rolled-up declarations are
  empty or missing key exports, so this class of release can't ship again.

## 0.19.1

### Patch Changes

- b2fca99: Fixed `Mapped` inference in the `initialData` overloads: a bare `initialData: null` (or a
  narrower cast) on a nullable-result effect collapsed the store type (`$data: Store<null>`, and a
  `!data` guard then narrowed the value to `never`). The overloads are now split by `mapData`
  presence — without `mapData` the initial value types against `Result`, with it against the
  mapped type — so inference always gets the right candidates. Wrong initial value types are
  still rejected.

## 0.19.0

### Minor Changes

- e9e5a22: `superstructContract` and `typedContract` — the last two named farfetched validation adapters
  are now matched (structural, dependency-free, like the rest): a superstruct `Struct` or a
  typed-contracts validator becomes a `Contract` with per-path error messages. The codemod also
  rewrites `@farfetched/superstruct` / `@farfetched/typed-contracts` imports automatically.
- 14d6e65: `createQuery({ initialData })` / `createJsonQuery({ initialData })` now type `$data` as
  **non-null** (`Store<Data>` instead of `Store<Data | null>`) — with initial data the store can
  never hold `null`, so downstream code needs no `?.` or guards. Matches farfetched's typing and
  removes a whole class of errors when migrating. The `Data` type parameter is threaded through
  `useQuery` in the React / Vue / Solid bindings and `@@unitShape`, and defaults to
  `Mapped | null`, so all existing code compiles unchanged.

## 0.18.0

### Minor Changes

- f553957: SSR store-layer transfer works without the effector babel/SWC plugin: public query stores
  (`$data` / `$status` / `$error` / `$params` / `$stale` / `$lastSettled`, infinite queries'
  `$infinite` / `$params`, `$queryDefaults`) now carry explicit stable sids (`er/<name>/$data`),
  so `serialize(scope)` → `fork({ values })` restores state on the client with no loading flash —
  bundler plugins never process a prebuilt `node_modules` dist, so this previously silently
  transferred nothing. Internal machinery stores are marked `serialize: 'ignore'` (no more
  "store should have sid" console noise). Give queries a stable `name` when server and client
  bundles may initialize modules in a different order — sids follow the same namespace as cache
  entries.

## 0.17.0

### Minor Changes

- c2c14b4: `createJsonQuery` / `createJsonMutation` accept inline `mapData` and `validate` (same semantics
  as `createQuery`'s: `mapData` reshapes the validated response before `$data` — with a new
  `Mapped` type parameter — and `validate` composes after the contract). This also closes the main
  structural gap when migrating farfetched's `response: { mapData, validate }` configs; the
  codemod now performs that migration mechanically.
- 01bae77: New `effector-refetch/openapi` subpath: a `@hey-api/openapi-ts` (0.82.x) plugin that generates a
  fully typed `createQuery` for every GET operation and `createMutation` for every other method —
  wired through `createRequestFx` (real AbortSignal forwarded to the SDK call, `throwOnError: true`
  so `$error` sees real errors) with stable `name: '<operationId>'` for cache namespaces and
  devtools. Compatible with apicraft, which pins the same hey-api line.

  ```ts
  // openapi-ts.config.ts
  import { defineConfig } from '@hey-api/openapi-ts';
  import { defineConfig as effectorRefetch } from 'effector-refetch/openapi';

  export default defineConfig({
    input: './openapi.json',
    output: './src/api',
    plugins: ['@hey-api/client-fetch', effectorRefetch()],
  });
  ```

## 0.16.0

### Minor Changes

- b3a1eac: Two cache options from the reatom comparison:
  - `cache: { fillOnAbort: true }` — a superseded in-flight run is allowed to
    finish so its (almost-ready) response still lands in the cache; only its
    connection to `$data`/status is severed. Explicit `cancel`/`reset` aborts
    for real. Validation still gates the write.
  - `cache: { swr: { silent: true } }` — a failed background SWR revalidation
    keeps serving the stale entry silently: `$error`/`$status` stay untouched
    ("stale is better than an error banner"), while `finished.fail` still fires
    so observers and `startAsync` learn the truth.

- 0cd16b6: Inline `debounce` and `fallback` options (also standalone operators).
  - `debounce: 300` waits before executing a run; a newer run in the same lane
    started during the wait supersedes it BEFORE it hits the network — a true
    debounce for search-as-you-type under TAKE_LATEST. `Store<number>` is
    reactive and fork-correct; `0` disables.
  - `fallback: value | ({ error, params }) => value` recovers a FINAL failure
    (after retries) into data: `$data` gets the value, `$status` becomes 'done',
    `finished.done` fires. The value is not written to the cache, and
    aborts/skips are exempt.

- e669654: Interop adapters for incremental migration: `effector-refetch/tanstack` and
  `effector-refetch/apollo`.
  - `withTanstackCache(getClient, handler, { queryKey, staleTime })` routes a
    handler through a TanStack `QueryClient.fetchQuery`, so its cache, dedupe and
    devtools apply while the query keeps the effector-refetch surface.
  - `apolloHandler(getClient, { document, variables, fetchPolicy })` builds a
    handler backed by `client.query`, gaining Apollo's normalized cache; the
    run's AbortSignal travels through `context.fetchOptions.signal`.

  Both are dependency-free (structural client types), read the client lazily for
  per-fork wiring, and compose with `createRequestFx` so cancellation reaches the
  wire.

- aaf9224: Concurrency lanes and typed abort reasons.
  - `concurrency` accepts an object form `{ strategy?, key?: (params) => string }`:
    runs whose params map to the same key compete with each other — TAKE_LATEST
    supersede and TAKE_FIRST busy-drop apply within a lane, different lanes are
    independent (refreshing one table row no longer cancels its neighbours).
    `cancel`/`reset` still affect every lane. `$data` stays single per query —
    lanes partition cancellation, not data. The standalone `concurrency()`
    operator takes the same `key`.
  - The `aborted` event payload now carries a typed `reason`:
    `'cancelled' | 'superseded' | 'take-first-busy' | 'disabled'` (new
    `AbortReason` export), so subscribers can tell an explicit cancel from a
    supersede without guessing.

- fa331f1: `$queryDefaults` — run-time, per-scope query defaults.

  A plain store read at dispatch time, so tests and SSR override behavior without
  rebuilding queries: `fork({ values: [[$queryDefaults, { timeout: 5_000, retry: 2 }]] })`,
  or patch the running app with `setQueryDefaults({ retry: 1 })` (merge semantics).

  Supported keys: `concurrency`, `retry`, `staleAfter`, `timeout`. Precedence, highest
  first: the query's own config (inline / Store / operators / factory), then
  `$queryDefaults`, then built-ins. An explicit value (e.g. `timeout: 0`) always opts
  out of the store. Mutations keep their pinned `TAKE_EVERY` default.

- 3b64890: `QUEUE` concurrency strategy — serialized runs.

  `concurrency: 'QUEUE'` executes runs strictly one after another: the next
  starts only when the previous settles, failures don't break the chain, and
  settles arrive in start order. Combined with a lane `key`, serialization is
  per lane. `cancel`/`reset` flush the waiting runs — they abort with reason
  `'cancelled'` (so `startAsync` rejects instead of hanging). The classic use
  case: mutations whose writes must not interleave —
  `createMutation({ effect: saveFx, concurrency: 'QUEUE' })`.

- dc5b095: `attachToRoute` now works with @effector/router and re-starts on param changes.
  - The route shape is generalized: any object with `opened` / `updated` / `closed`
    fits — both atomic-router's `RouteInstance` and @effector/router's `Route`
    satisfy it structurally, payload extras (`query`, `replace`) ride into
    `mapParams` untouched.
  - New: `restartOnUpdate` (default `true`) — when the open route receives new
    params (`/users/1` -> `/users/2`), the query re-starts. Previously param
    changes were silently ignored; set `restartOnUpdate: false` for the old
    behavior.
  - @effector/router's "opened fires on every open() call" semantics are handled:
    only a closed -> open transition starts via `opened`, param changes go via
    `updated` — no double requests.

- c6c520c: `startAsync` / `mutateAsync` — imperative promise-returning start, plus a
  `finished.fail` retry fix.
  - `query.startAsync` is a real `Effect<Params, Data>`: `await
userQuery.startAsync(1)` resolves with the run's mapped data and rejects on
    failure or discard (the `AbortReason` rides in the error). `useUnit(query.startAsync)`
    gives a scope-bound promise-returning function for submit handlers;
    `allSettled(query.startAsync, { scope, params })` returns the data in tests.
    Mutations expose the `mutateAsync` alias. Scope-correct by construction:
    calls register unique tokens in a per-scope store and settles are matched in
    the graph.
  - Fixed: with retries, `finished.fail` double-fired on the second-to-last
    attempt with the intermediate error — the retry/final/stale decision is now
    computed atomically against one snapshot.

- 50f014e: `$state` — the whole query state as one discriminated union (reatom-inspired).
  Matching on `status` narrows the other fields: `'done'` guarantees non-null
  `data`, `'fail'` guarantees `error`; the loading flags ride along in every
  variant. Available on the query and through `@@unitShape` (`useUnit(query).state`).

### Patch Changes

- 9f3b296: The abort reason now rides on the `AbortSignal` itself (reatom-inspired):
  handlers — and the errors their `fetch` throws — see `signal.reason` as an
  `AbortError` whose message is the reason: `'cancelled'` (cancel/reset),
  `'superseded'` (TAKE_LATEST), or `'timeout'` (the per-attempt deadline).
  `error.name` stays `'AbortError'`, so fetch/undici abort handling is
  unaffected — you just finally know WHY.
- a6f489e: Audit follow-ups (hardening + docs):
  - infinite query: `setData` patches rederive the cursors and trim `pageParams`
    (no more pages↔params desync); a failed `refetchAll` now reaches `$error` /
    `$status` (the window stays intact).
  - barrier: a shared `perform` effect settling from an unrelated call no longer
    unlocks a barrier that never started it.
  - React devtools panel attaches its logger scope-aware (`useProvidedScope`);
    Vue/Solid limitation documented. `refetchOnMount: 'always'` no longer
    double-fires under StrictMode.
  - web-storage cache evicts corrupt (unparseable) entries on read; factory group
    invalidation survives a throwing predicate.
  - docs: browser triggers' JSDoc corrected (`allSettled`, not `scopeBind`);
    polling-hangs-`allSettled` SSR warning in the auto-refetch recipe; the
    AbortSignal side-channel claim softened to synchronous composition;
    `keepFresh` external-trigger scope note; `attachToRoute` hydration note.

- 5fa4bf1: Throwing user callbacks no longer kill the propagation (they ran in pure graph
  positions, where a throw could strand `$status` at `pending`):
  - `mapParams` / `mapData` throws fail the run — `$status: 'fail'`,
    `finished.fail`, `startAsync` rejects;
  - `mapError` throws fall back to the raw error; `fallback` throws demote to the
    plain final failure with the original request error;
  - `validate` / contract throws become retryable validation failures;
  - a throwing lane `key` degrades to the single lane; throwing `connectQuery` /
    `invalidate` predicates count as `false` and don't disturb other subscribers;
  - `getNextPageParam` / `getPreviousPageParam` throws mean "no page in that
    direction" instead of a dead settle.

  Bonus: `mapData` / `mapError` now run ONCE per settle, so `$data` and
  `finished.done` carry the same object identity (they used to be two separate
  `mapData` calls).

- 2c63ca5: `cancel` now restores the last SETTLED status instead of guessing from
  `data != null`: cancelling a refetch that followed a failure (with stale data
  still on screen) stays `'fail'` — it used to flip to `'done'` and hide the
  failure. First-run cancels still settle to `'initial'`, post-success cancels
  to `'done'`.
- 37a5d89: `optimisticUpdate` no longer discards a real fetch that settles while
  optimistic layers are in flight: the layer queue re-bases onto the fresh data
  (pending layers re-applied on top), so both the settle fold and a rollback
  land on the server data instead of a stale snapshot. Also, throwing
  `update`/`commit`/`fn` callbacks in `update()`/`optimisticUpdate()` now skip
  the failing step instead of killing the propagation.
- 483b702: Retry budgets are now per-run, not per-query. The attempts counter rides in
  the run payload (like `runId`), so concurrent runs — lanes, TAKE_EVERY (the
  mutation default) — never share or reset each other's retry counts, and
  `delay(attempt)` receives each run's own attempt number. The debounce wait and
  the retry pause also got separate effects, so a debounce sleep completing no
  longer clears another run's retrying flag.
- 91381f0: `useSuspenseQuery` no longer hangs in the Suspense fallback when a suspended
  query is cancelled or reset with no data. The settle watcher now also treats
  `aborted`, `cancel`, and `reset` as settles (a cancelled NON-abortable effect's
  promise may never settle, so waiting for `finished.finally`/`aborted` alone was
  not enough); the retry render auto-restarts an `initial` query.
- c0e0f83: Scope-isolated cancellation and dedupe. In-flight `AbortController`s and dedupe
  keys used to live in a per-query closure shared by every scope, so under
  parallel `fork`s (SSR) one scope's `cancel` / TAKE_LATEST supersede could abort
  another scope's in-flight request, and `dedupe` could coalesce requests across
  scopes. The run registry now lives in a store: each scope lazily creates its
  own container, so cancellation and dedupe never cross scope boundaries.
- aaf9224: `createInfiniteQuery` with void params no longer throws "undefined is used to
  skip updates" on `start` — the `$params` store normalizes `undefined` to `null`,
  same as regular queries.

## 0.15.0

### Minor Changes

- a00697c: Loading flavors for `createInfiniteQuery`.
  - `$isInitialLoading` — a run is in flight with no pages accumulated yet (first load / after
    `start` — pages reset) — show a skeleton.
  - `$isFetchingNextPage` / `$isFetchingPreviousPage` — which end of the list is loading, so the
    UI can put the spinner on the right side.
  - `$isRefetching` — `refetchAll` is reloading the window over the visible pages.

  All derived from existing state; exposed on the query and through `@@unitShape` (`useUnit(feed)`).

- 051ac81: `$isInitialLoading` / `$isRefetching` — tell a first load from a background refetch.
  - `$isInitialLoading` — a run is in flight and there's no real data yet (a `placeholderData`
    value doesn't count, `initialData` does) — show a skeleton.
  - `$isRefetching` — a run is in flight over existing real data (refetch / polling / SWR
    revalidation) — keep the data visible, show a corner spinner.

  Exposed on the query, through `@@unitShape` (`useUnit(query)`) and in the React / Vue / Solid
  `useQuery` helpers.

- eeeb4eb: `optimisticUpdate` is now safe for parallel mutations (base + layer queue instead of a single
  rollback snapshot).
  - Each `start` snapshots the pre-mutation data as a shared base (once per in-flight burst) and
    stacks its own optimistic layer; a failure removes **only its own** layer and re-applies the
    remaining ones — previously a second in-flight mutation overwrote the single snapshot, and a
    failure could permanently lose the original data.
  - A success materializes its layer into the base; `commit` keeps its current semantics (it
    receives the data with this mutation's own optimistic layer applied).
  - New: an **aborted** run also rolls back its layer — an `enabled`-gate skip or a `TAKE_LATEST`
    supersede no longer leaves the optimistic value stuck forever.
  - `cancel` / `reset` roll back **all** in-flight layers (previously only until the first settle
    reset the internal flag).
  - Layers are matched to settles by their params (stable JSON, FIFO for identical params) and
    re-applied in start order; non-commuting `update` functions under out-of-order settles should
    reconcile via `commit` or `invalidate`.

- 29ab630: `$queryCache` — scope-isolated cache for multi-tenant SSR.
  - `fork({ values: [[$queryCache, inMemoryCache()]] })` gives every query in that scope an
    isolated cache adapter — concurrent SSR requests can no longer see each other's entries;
    `dehydrate(cache)` snapshots exactly one request's data. Default (`null`) keeps the previous
    behavior: each query uses its own configured adapter.
  - Inside a shared scope adapter, entries are namespaced per query (`name` ?? the effect's sid
    ?? a creation counter) — give queries stable `name`s for SSR hydration when module init
    order may differ between bundles.
  - A query's cache `purge` is scope-aware and removes only that query's namespaced entries
    from the scope adapter.
  - `$queryCache` is excluded from `serialize(scope)`.
  - Internal seam change: `query.__.purgeFx` is now an `EventCallable<void>` (was an `Effect`) —
    the `cache()` operator API is unchanged.

- bc1ab80: Tag invalidation and `refetchAll` for infinite queries.
  - **`tags: string[]`** on `createQuery` / `createInfiniteQuery` + a global
    **`invalidateTag(tag | tags[])`** event — cross-module invalidation with no query imports
    at the call site. A matching tag makes a tagged query purge its cache namespace (prefetch
    warm-ups and entries under other params don't survive) and refetch with its last params
    (only if it has run). Graph-wired per query — no registry; scope-correct via
    `allSettled(invalidateTag, { scope, params })`.
  - **`infiniteQuery.refetchAll()`** — re-fetch every accumulated page with its stored
    pageParam, keeping the window (unlike `start`, which resets to the first page). Sequential,
    atomic swap on completion, token-guarded: a `start`/`reset` during the refetch discards the
    stale result. `$pending` covers the refetch; a failure keeps the current window and surfaces
    through `finished.fail`. A tagged infinite query runs `refetchAll` on `invalidateTag`.

### Patch Changes

- 889e241: Scope-safety fixes in observability and bindings.
  - `attachQueryLogger`: durations are now tracked per params key instead of one shared slot —
    concurrent (`TAKE_EVERY` / multi-scope) runs no longer clobber each other's `durationMs`.
    New `scope` option restricts the log to one fork (without it the logger stays global).
  - `refetchOnWindowFocus` / `refetchOnReconnect`: the effector wiring is created once per
    (query, event) — subscribing on every component mount no longer grows the graph;
    unsubscribe removes only the DOM listener.
  - `useSuspenseQuery`: the cached suspense promise is dropped on settle. Previously, if the
    component unmounted before the query settled, a stale resolved promise stayed in the cache
    and the next pending cycle re-threw it — React retried the render in a hot loop.

## 0.14.0

### Minor Changes

- f95ecc2: `createRequestFx` effects are now regular `Effect<Params, Result>` units, and queries learned
  inline params mapping.
  - **`createRequestFx` / `createJsonRequestFx`: honest params.** The per-run `AbortSignal` now
    reaches the handler through a synchronous side channel instead of a `{ params, signal }`
    envelope. The effect is callable directly (`getUserFx({ id: 1 })`) and composable with a
    **plain `attach({ source, mapParams })`** — mapped params, injected stores and real
    cancellation all survive the wrapper (previously a plain `attach` crashed at runtime and
    dropped cancellation). Breaking for code that called the effect with the envelope shape
    manually — call it with plain params instead; `AbortableEffect<Params, Result>` is now
    `Effect<Params, Result> & { __abortable: true }`.
  - **`createQuery({ source, mapParams })`** — the `attach` idiom inline: public params
    (+ `source` store values, read fork-correctly per scope) are mapped into the effect's params
    before every run. The public surface (`start` / `$params` / `finished.*` / `mapData` ctx)
    keeps the public params; the effect — and the **cache key** — see the mapped ones, so a
    `source` change can never serve a stale entry. `refetch` / polling re-read the `source`;
    `retry` re-runs with the mapping frozen at start time.

## 0.13.0

### Minor Changes

- f638330: Export the `AbortableEffect` and `QueryEffect` types. `AbortableEffect` is what `createRequestFx`
  / `createJsonRequestFx` return; `QueryEffect` is the `effect` accepted by `createQuery` /
  `createMutation` / `createInfiniteQuery`. They were referenced in public signatures but not
  exported, so the types couldn't be named — now they can.
- 3f3f0e3: Hardening pass — scope/fork-correctness, behaviour fixes, perf and type-safety (no breaking changes).

  New / changed behaviour:
  - `optimisticUpdate` now rolls back to the pre-mutation value on `cancel` / `reset` while the
    mutation is in flight (previously only on failure). Gated so a no-op cancel/reset can't wipe data.
  - Polling (`refetchInterval`) resumes when `enabled` flips back to `true`, instead of only on the
    next settle.
  - `refetchOnWindowFocus` / `refetchOnReconnect` accept an optional `scope` so the refetch runs
    fork-correctly (via `allSettled`); without one, behaviour is unchanged.
  - `setQueryData`'s `(prev) => next` updater is applied inside the `$data` reducer (new
    `query.__.updateData` seam) — no `getState`, and scope-correct when run in a scope.
  - `useSuspenseQuery` observes the settle scope-correctly (`createWatch` + per-scope promise cache);
    client-side behaviour is unchanged.
  - `createInfiniteQuery` labels its own units under `name` / `debug` for the inspector.

  Fixes:
  - `invalidate` is a no-op when `on` or `refetch` is empty (parity with `keepFresh`).

  Performance:
  - A query gated by a barrier no longer performs a request that was superseded/cancelled while it
    was waiting on the barrier — it is dropped before hitting the network.
  - A response contract/schema is now evaluated once per result (was up to three times).

  Types:
  - `CreateMutationConfig` now declares `contract`, `validate`, and a sourced
    `concurrency` (`Store<ConcurrencyStrategy>`) — all already supported at runtime, now typed
    (this is what `createJsonMutation` and the factory pass). Internal `as never` config casts removed.

## 0.12.0

### Minor Changes

- ac508c1: Error guards for narrowing `$error` / `finished.fail`: `isRequestError`, `isHttpError(e, status?)`
  (matches a code or a predicate), `isTimeoutError`, and `isValidationError`. Typed `is`-predicates
  that replace `instanceof` + `.status` casts — the farfetched-style "error guards" utility.

  ```ts
  import { isHttpError, isTimeoutError } from 'effector-refetch';
  sample({
    clock: api.finished.fail,
    filter: ({ error }) => isHttpError(error, 401),
    target: authBarrier.lock,
  });
  ```

## 0.11.1

### Patch Changes

- 47a6dd1: Fix published TypeScript declarations for `node16`/`nodenext` and CommonJS consumers.
  `@arethetypeswrong/cli` flagged the previous single ESM-flavored `.d.ts` (served for both
  `import` and `require`) as "masquerading as ESM" under CJS, plus internal resolution errors from
  extensionless relative imports. The declarations are now rolled up per entry (no relative imports),
  ship a `.d.cts` for the `require` condition, and the `exports` map carries per-condition `types`.
  With `typesVersions` for subpaths, every entry resolves cleanly under node10 / node16 (CJS + ESM) /
  bundler. Added an `attw --pack` CI gate and an `engines: node >=18` field. No API or runtime change.

## 0.11.0

### Minor Changes

- 621e29a: farfetched-compatible `finished` events. Every query/mutation's `finished` now also exposes
  `success` (alias of `done`), `failure` (alias of `fail`), and `skip` (`{ params }`, fired when the
  `enabled` gate blocks a run). Existing `done`/`fail`/`finally` are unchanged, and the broader
  `aborted` event still fires for every discarded run (skip / cancel / reset / TAKE_LATEST supersede),
  so it stays a superset of `skip`. Lets code written against farfetched's
  `finished.success`/`finished.failure`/`finished.skip` work as-is.

## 0.10.0

### Minor Changes

- 183c26f: `attachToRoute({ route, query, mapParams?, resetOnClose? })` — router integration: start a query
  when a route opens (with its params) and reset it when the route closes. Structural (atomic-router
  isn't imported — any object with `opened`/`closed` works) and pure `sample`, so it's
  scope-correct for SSR. Documented in the Router recipe with an atomic-router example.
- ed78de3: `createJsonRequestFx(request)` — exposes the declarative request **effect** (url / query / body /
  headers, sourced `Store` fields, abort-aware, normalized `RequestError`) that powers
  `createJsonQuery`/`createJsonMutation`. Use it anywhere an effect is expected — `createQuery`,
  `createMutation`, `createInfiniteQuery`, `connectQuery` — instead of hand-writing `createRequestFx`.
  Also adds a consolidated **Operators** docs page + a runnable `examples/operators.ts`.
- 8e21728: `@@trigger` protocol. Every query and mutation now implements
  [`@@trigger`](https://withease.effector.dev/protocols/trigger.html) — `query['@@trigger']()`
  returns `{ fired, setup, teardown }` where `fired` is `finished.done` — so a unit can drive
  farfetched's `keepFresh({ triggers })` (and any protocol consumer). It's scoped/fork-correct:
  `fired` mirrors the unit's own (scoped) success, and `setup`/`teardown` are protocol placeholders
  that don't gate firing.

  `keepFresh` now accepts `triggers` in addition to `source`: `keepFresh(query, { triggers: [mutation, tabFocused] })`
  refetches whenever any `@@trigger` (our queries/mutations, withease web-API triggers,
  farfetched-compatible triggers) or a plain effector `Event` fires. `isTrigger` and the `Trigger`
  type are exported.

## 0.9.0

### Minor Changes

- 04fc66c: `applyBarrier(query, barrier)` operator — gate an already-created query/mutation on a barrier
  (the composable equivalent of the `barrier` config option); pass `null` to detach. Backed by a new
  `__.setBarrier` engine seam, so the barrier is now swappable at runtime.
- 2c1b3f9: Cache dehydrate/hydrate for SSR — `dehydrate(adapter)` snapshots a cache adapter into a
  JSON-serializable array, `hydrate(adapter, snapshot)` restores it (original `storedAt` preserved,
  so `staleAfter` ages from the server's fetch time). `CacheAdapter` gained an optional `dump()`
  (implemented by `inMemoryCache`); adapters that can't enumerate return `[]`. Pairs with effector's
  `serialize`/`fork({ values })` so the client starts warm — no refetch/flicker. New `examples/ssr.ts`
  and an expanded SSR recipe (cache transfer + client persistence via `localStorageCache` or
  `effector-storage`).
- af7479c: `createJsonMutation` — declarative HTTP for writes, the mirror of `createJsonQuery`. Same `request`
  shape (including sourced `Store`/`{ source, fn }` fields), defaults to `POST`, returns a `Mutation`
  (no cache/refresh/stale). The request-effect builder is now shared between the two.
- 2de9fd6: `keepFresh(query, { source })` operator — refetch a query with its last params whenever a `source`
  store (or array of stores) changes, keeping it fresh relative to external state (filters, locale,
  viewer). No-op until the query has run (`status !== 'initial'`) and while it's disabled.
  Dependency-based, complementing the time-based `refetchInterval`.
- 3de7356: `refetchOnMount` for the `useQuery` bindings (React, Vue, Solid) — `useQuery(query, { refetchOnMount: true | 'always' })`
  refetches the query with its last params when the component subscribes (`true` only if stale,
  `'always'` every mount). No-op until the query has run and is enabled. New shared `UseQueryOptions`
  type re-exported from each binding entry.
- b98a55b: `createJsonQuery` request fields can be **sourced from a `Store`** — `url` / `query` / `body` /
  `headers` now accept `(params) => T`, a `Store<T>`, or `{ source: Store, fn: (value, params) => T }`
  (in addition to the previous function form). Store-backed fields are wired through `attach`, so an
  auth token / base URL in state is read **fork-correctly** per scope (SSR-safe), with no global
  mutable client. The non-sourced path is unchanged.
- c047877: `timeout` — a per-attempt deadline. `createQuery({ timeout: 5000 })` (or the standalone
  `timeout(query, 5000)` operator, or a reactive `Store<number>` via the inline option) aborts the
  in-flight request and fails the run with a timeout `RequestError` if it exceeds the deadline. It's
  retryable, so it composes with `retry`, and it's distinct from `refetchInterval` (poll cadence).
  Implemented inside `runFx` via `Promise.race` + the run's AbortController, threaded fork-correctly
  through the run/retry payloads.
- 85d5e2e: More validation adapters: `runtypesContract` (runtypes) and `ioTsContract` (io-ts, reads the Either
  structurally — no fp-ts import), alongside the existing `zodContract` / `standardSchemaContract`.
  Like the others they're structural (the library isn't imported — you pass your validator). Any
  other library (superstruct, typed-contracts, hand-written guards) is a one-line `createContract`.

## 0.8.0

### Minor Changes

- 9e81a57: `update` / `optimisticUpdate` now accept an `InfiniteQuery` — patch a page item in place from a
  mutation (no refetch). For an infinite query the callbacks' `data` is the **array of pages**; map
  over the pages to patch the item. Patches flow through a new `infiniteQuery.__.setData` write seam
  (the panel's `$pages`/`$data` are derived, so they can't be a `sample` target directly). The
  `query` accepted by `update`/`optimisticUpdate` is now the structural `Patchable<QM>` type.

## 0.7.0

### Minor Changes

- f6a0ded: Solid devtools panel — `EffectorQueryDevtools` from `effector-refetch/devtools/solid`, at parity
  with the React and Vue panels (collapsible floating inspector with a query tab list and a
  per-query detail pane: status, params, data, error, live event log). Same props
  (`queries`, `initialIsOpen`, `position`); scope-aware via effector-solid's `<Provider>`. Built
  with `solid-js/h` (no JSX), tree-shaken out of the core bundle.

## 0.6.0

### Minor Changes

- bfa0914: Offline / network mode — `createNetworkBarrier()` (browser). A barrier that locks while the
  browser is offline and unlocks on reconnect: gate queries with it (the `barrier` option or a
  factory default) and their runs pause when the connection drops, then resume automatically when
  it returns. Exposes `$online: Store<boolean>` for UI and `stop()` to detach listeners; pairs with
  `refetchOnReconnect`.

### Patch Changes

- 8cbf62f: Ship a Claude Code Agent Skill (`skills/effector-refetch/SKILL.md`, now included in the published
  package). Copy it into a project's `.claude/skills/` so AI agents know the effect-first API and
  the fork-correct idioms (createQuery/createMutation, bindings, SSR via fork/allSettled, barriers,
  common mistakes). See `skills/README.md` for install.

## 0.5.0

### Minor Changes

- 2dc9292: Solid binding — `useQuery` from `effector-refetch/solid` (via `effector-solid`), at parity with
  the React/Vue bindings. Returns Solid accessors (`data()`, `status()`, `isPending()`, …) plus
  scope-bound triggers (`start`/`refresh`/`refetch`/`reset`/`cancel`); scope-aware via
  effector-solid's `<Provider>`. The binding contains no JSX, so it needs no extra build/test
  plugin. `effector-solid` + `solid-js` are optional peers.
- 15da7ee: React Suspense — `useSuspenseQuery` from `effector-refetch/react`. Returns the data directly
  (never null): auto-starts the query, suspends the nearest `<Suspense>` while loading, throws to
  the nearest Error Boundary on failure, and returns the data when done. Client-side (CSR): reads
  and triggers are scope-aware, the settle signal is observed globally.

## 0.4.0

### Minor Changes

- c341b96: Vue devtools panel — `EffectorQueryDevtools` from `effector-refetch/devtools/vue`, a
  TanStack-style floating inspector at parity with the React panel (live status, params, data,
  error, per-query event log; scope-aware via effector-vue's `EffectorScopePlugin`). Same props
  (`queries`, `initialIsOpen`, `position`). Built as render functions, tree-shaken out of the core
  bundle.

### Patch Changes

- 10d91a1: Fix: `cancel` on an already-settled query is now a no-op. Previously it always re-derived
  `$status` from `$data`, so cancelling after a failure (with stale data from an earlier success
  still present) flipped the status from `fail` back to `done`. Cancel now only settles the status
  while a request is actually in flight (`status === 'pending'`); a finished `done`/`fail` state is
  left untouched.
- d1d2fbb: Deep devtools labelling: `name` (or `debug: true`) now labels every internal seam in the
  effector inspector — `requested`, `proceed`, `toExec`, `lookupFx`, `toRun`, `rawDone`,
  `acceptedDone`, `scheduleRetry`, `failed`, `finalFail`, `$runId`, `$attempts`, the lifecycle
  events, and the poll/prefetch effects — not just the public entry points. Without a name the
  internal units stay anonymous, so production inspector output is unchanged.

## 0.3.0

### Minor Changes

- 62c6108: Automatic refetching (1.1): `refetchInterval` polling option on `createQuery`
  (number or reactive `Store<number>`, paused while disabled, stops on reset,
  fork-correct), plus opt-in browser operators `refetchOnWindowFocus` and
  `refetchOnReconnect`. New "Auto-refetch & polling" recipe, including composing
  with patronum (`interval` / `debounce` / `throttle`).
- 7f51c68: `createBarrier({ perform })` — a mutex to "pause the environment": gated queries (via the
  `barrier` option on `createQuery`/`createMutation` or a factory default) wait while it's
  locked, then resume. With `perform`, locking auto-runs an effect (e.g. token refresh) and
  unlocks when it settles. Enables the classic 401 → refresh → replay-queue flow.

  Also fixes a bug where `cancel` left `$status` stuck on `pending`: cancel now settles the
  status (`done` if there's data, else `initial`) and clears `$pending` immediately, even
  for non-abortable effects whose promise resolves later.

- 4bb0808: Add a `debug` option to `createQuery`/`createMutation` that labels the public and
  inspect units for the effector inspector even without a `name`. New "Inspector &
  logging" recipe covering `@effector/inspector` and `attachQueryLogger`.
- 3efd634: Add a visual devtools panel: `EffectorQueryDevtools` from `effector-refetch/devtools`
  (React). A floating, TanStack-style panel listing queries with live status, params,
  data, error and a per-query event log (built on the introspection stream). Tree-shaken
  out of the core bundle; render it only in development.
- f28e482: Shared defaults + data UX:
  - `createQueryFactory(defaults)` — bake shared policy (retry / cache / concurrency /
    refetchInterval / structuralSharing / enabled / debug) into `createQuery` and
    `createMutation`; per-call options override. The effector-flavored alternative to a
    global QueryClient (e.g. make every query poll in one place).
  - `structuralSharing: true` — preserve referential identity of unchanged parts of the
    result (fewer re-renders). `keepPreviousData` is the default and now documented.

- 50382fe: Cache & client surface (1.3):
  - Factory group invalidation: `createQueryFactory().invalidate(predicate?)` — a
    scope-correct event that refetches every query the factory created (that has run),
    optionally narrowed by a predicate. The effector-flavored `invalidateQueries`.
  - Imperative cache access: `getQueryData(query)` / `setQueryData(query, value | (prev) => next)`
    (backed by a new `query.__.setData` event).

- 2b1929e: Lists & parallelism (1.4):
  - Bidirectional infinite queries: `getPreviousPageParam` enables `fetchPrevious`
    (prepends) with `$hasPreviousPage`, and `maxPages` caps the window (dropping from the
    opposite end).
  - `combineQueries([...])` — aggregate independent queries into combined stores
    (`$data` tuple, `$pending`, `$statuses`, `$errors`, `$isError`, `$isSuccess`); the
    effector-flavored `useQueries`.

- cabaf3d: Data UX (1.2): `placeholderData` (value or `(prev) => …`) with a `$isPlaceholderData`
  store, and `query.prefetch(params)` to warm the cache without touching `$data`/`$status`
  (no-op without a cache, skips when fresh).

## 0.2.0

### Minor Changes

- 683fd0f: Initial public preview. Effect-first query layer for effector:
  - `createQuery` / `createMutation` with inline `retry` / `cache` / `concurrency`, also as standalone composable operators
  - `connectQuery`, `invalidate`, `update`, `optimisticUpdate`
  - reactive (sourced) config, fork-correct
  - real request cancellation via `createRequestFx` (AbortSignal)
  - validation contracts (`zodContract` / `standardSchemaContract`) + `createJsonQuery`
  - `createInfiniteQuery` (pagination)
  - caching: SWR, GC (maxAge/maxEntries), dedupe, persistence with versioning, cache events
  - React & Vue bindings (`useUnit` via `@@unitShape`, plus `useQuery` helpers)
  - introspection: lifecycle event stream + `attachQueryLogger`
