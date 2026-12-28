# Pagination

## createInfiniteQuery

Cursor/offset pagination that accumulates pages. By default, `start` loads the first page
(resetting), `fetchNext` appends the next — driven by `getNextPageParam`.

```ts
import { createInfiniteQuery } from 'effector-refetch';

const feed = createInfiniteQuery({
  effect: fetchPageFx, // Effect<{ params, pageParam }, Page>
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.nextCursor ?? null, // null/undefined = done
});

await feed.startAsync({ tag: 'cats' });
await feed.fetchNextAsync(); // appends; skips a busy direction or duplicate cursor
feed.refetchAll(); // refreshes the window using fresh cursors
```

Exposes `$pages` (= `$data`), `$pageParams`, `$hasNextPage`, `$hasPreviousPage`, `$status`,
`$pending`, `$error` (plus the per-direction `$initialError` / `$nextPageError` /
`$previousPageError`), `finished.{done,fail}`, and `useUnit(feed)` support. Triggers:
`start`, `fetchNext`, `fetchPrevious`, `refetchAll`, `prefetch`, `cancel`, `reset`. Loading flavors:
`$isInitialLoading` (no pages yet — skeleton), `$isFetchingNextPage` / `$isFetchingPreviousPage`
(which end is loading), `$isRefetching` (`refetchAll` reloading the window).

`getNextPageParam` receives `{ lastPage, allPages, lastPageParam, allPageParams }` and
returns the next page param, or `null`/`undefined` when there are no more pages.

A local edit changes the visible list. As long as the server list stays the same, the next
offset stays the same too. See [Offset pagination](/recipes/offset-pagination).

### Inferring the page type

You can define the effect inline or pass a previously declared effect. TypeScript
infers the page from its result and the cursor from `pageParam`. Here `lastPage.next`
is `number | null`, and `feed.start` takes a string.

```ts
import { createEffect } from 'effector';
import { createInfiniteQuery } from 'effector-refetch';

const feed = createInfiniteQuery({
  effect: createEffect(({ params, pageParam }: { params: string; pageParam: number }) => ({
    items: [params + pageParam],
    next: pageParam < 2 ? pageParam + 1 : null,
  })),
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
});

feed.start('cats');
```

### Reading items across pages

Call `selectItems` once when defining the model. The selector receives a page and
returns an array, which may be readonly. For pages that are arrays, use
`feed.selectItems(page => page)`.

```ts
const $all = feed.selectItems((page) => page.items);
const $unique = feed.selectItems((page) => page.items, {
  dedupeBy: (item) => item.id,
});
```

For pages with IDs `[1, 2]` and `[2, 3]`, `$all` contains IDs `[1, 2, 2, 3]`
and `$unique` contains `[1, 2, 3]`. Read either store with `useUnit($unique)` or
`useUnit($all)`. The key returned by `dedupeBy` must be a string, number or symbol.

The first occurrence in current page order wins, even within a page. If `maxPages`
evicts that page, the remaining copy becomes visible. Each store follows the
visible `$pages`, including optimistic edits and rollbacks. With `accumulate: false`
only the last retained page contributes. The projection leaves cursors, async
results and SSR snapshots unchanged.

### Page and item types {#item-types}

`ItemOf<typeof feed>` extracts one element when each page is an array or has an
`items` array. For other shapes it returns `never`. Pass the store from `selectItems`
to get the type of the items you actually display.

```ts
import type { InfiniteQuery, ItemOf, PageOf, PageParamOf } from 'effector-refetch';

type Post = { id: string };
declare const posts: InfiniteQuery<string, number, { rows: readonly Post[] }>;
const $posts = posts.selectItems((page) => page.rows);

type Page = PageOf<typeof posts>; // { rows: readonly Post[] }
type Offset = PageParamOf<typeof posts>; // number
type Item = ItemOf<typeof $posts>; // Post
```

### Waiting for a specific load

Use the async effects directly or get scope-bound functions from `useUnit(feed)`.
Each effect fires its matching event and resolves with the pages visible when that
call commits. Parallel loads at opposite ends each return their own snapshot.

```ts
const initial = await feed.startAsync({ tag: 'cats' }); // Page[], including cache hits
const updated = await feed.fetchNextAsync(); // Page[] | null
if (updated !== null) console.log(updated.length);
```

`fetchNextAsync()`, `fetchPreviousAsync()`, `refetchAllAsync()` and `prefetchAsync(params)`
resolve with `null` when skipped, for example if the direction is busy, the cursor
is missing or the feed is already warm. `refetchAllAsync()` waits for the entire
replacement window.

A failure rejects with the public error after retries and `mapError`.
`prefetchAsync` reports the error to the caller while keeping the feed's error and
status unchanged. Use `isAbortError(error)` to identify a discarded call.
The reason is `cancelled` on cancel or reset, `take-first-busy` for a dropped start,
or `superseded` when a new start is accepted or a late page has lost its boundary.

### Caching windows by filter

By default, `start` loads the first page again. Enable caching to restore pages
and cursors together when the user returns to a filter, without a network request.

```ts
const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.nextCursor,
  maxPages: 2,
  cache: { maxEntries: 3 },
});
```

Suppose filter A retains pages `[1, 2]` after `maxPages` evicts page `0`.
Switch to B and back. Calling `feed.start(A)` restores `[1, 2]` and pagination
continues from the boundaries of that window.

- `maxPages` limits pages **per filter**.
- `cache.maxEntries` limits **filters**, including the selected one. Adding a fourth
  window evicts the least recently used one. Use a positive safe integer. Invalid
  limits disable caching.

The key comes from the public start params via `stableStringify`. Use JSON-safe
filters. Object property order does not affect the key. Each feed has its own cache
within each scope. SSR transfers only the selected window.

Entries have no time-based expiry. Use `refetchAll()` to refresh the selected window
from the server. Successful prefetches populate the same cache. `cancel()` keeps
entries and `reset()` clears them all. Call `reset()` on account changes. A locked
barrier also gates cache reads. A network barrier with `allowOfflineCache: true`
allows retained windows to load offline.

Restoring a window does not replay per-page `finished.done` events. With
`accumulate: false`, the single retained page is delivered as `initial` with its
actual `pageParam`. Optimistic edits stay separate from cached pages. A confirmed
edit evicts the affected filter’s entry.

### Refreshing pages with `refetchAll`

The default is `refetchPageParams: 'fresh'`. The feed starts with the first retained
param, even when `maxPages` has evicted the initial page. After each response,
`getNextPageParam` sees only the pages and params fetched during this refresh.
The feed requests at most as many pages as the window held when the refresh began.

For example, suppose `$pageParams` holds `[0, 1, 2]`. If the first page now points to
`42` and that page returns `null` or `undefined` for its next cursor, the feed requests
`[0, 42]` and drops the obsolete tail. The old pages stay visible until the refresh
succeeds. The feed then replaces `$pages` and `$pageParams` together. A failed request
or cancellation leaves the whole window intact.

**Migrating from the previous behavior.** If your API needs the same offsets on every
refresh, set `refetchPageParams: 'stored'` on `createInfiniteQuery`. The example above
would request `[0, 1, 2]` again. The same policy applies to tag invalidation. In both
modes, `fetchNext` uses the cursor from the refreshed window.

### Changing filters and resetting the feed

When the feed accepts `start(B)`, it sets `$params` to B and switches away from the
previous window. Only the selected request can update pages, errors and loading flags or emit
`finished.done` and `finished.fail`. This also applies when switching back to the
original filter in a sequence such as A → B → A.

| `concurrency`           | What happens when `start(B)` arrives during a page load for A    |
| ----------------------- | ---------------------------------------------------------------- |
| `TAKE_LATEST` (default) | Cancel A and start B.                                            |
| `TAKE_FIRST`            | Drop B and keep A’s params and pages.                            |
| `TAKE_EVERY`            | Let both requests finish. Only B can update the feed.            |
| `QUEUE`                 | Select B immediately and wait for A to settle before fetching B. |

An accepted start interrupts `prefetch` and `refetchAll`.

### Cancelling a load

Call `feed.cancel()` to stop loading in the current scope. You can also get `cancel`
from `useUnit(feed)`. The feed immediately clears loading flags, keeps pages and cursors,
and restores the last settled status and errors. For example, cancelling `refetchAll`
on its second page leaves the entire original window visible. You can retry immediately.

If `start(B)` already selected a new filter, cancelling leaves `$params` at B with an
empty list and `initial` status. Use `feed.reset()` to also clear pages, params and errors.

Both events stop page loads, prefetch, window reloads, queued starts, retries and barrier
waits. An effect that ignores `AbortSignal` may still finish. Its result cannot update
the feed or trigger `finished.done` or `finished.fail`. SSR transfers only the selected
feed’s state.

### Warming a feed that isn't on screen: `prefetch`

A collapsed sidebar or the next tab can be loaded ahead of time. `start` is the wrong tool for
that — if it fails, a list the user never opened renders as broken. `prefetch` is the
background flavour:

```ts
feed.prefetch(params); // restores a window or loads the first page quietly
```

- **Success** fills the window exactly as `start` would: `$pages`, the cursors, `$params`
  (so `fetchNext` continues from there) and `$status: 'done'`.
- **Failure** touches nothing — no `$error`, no `fail` status. The next real `start` is still
  a cold first load.
- It is a **no-op** once the feed has pages, or while a real run is in flight.
- A `start` arriving mid-flight wins: it runs its own first load, and the prefetched page is
  discarded rather than overwriting the fresh one.
- `$isPrefetching` reports it, deliberately **outside** `$pending` — a feed being warmed in
  the background must not read as loading (`$isInitialLoading` stays `false`).

A locked [barrier](#barrier) holds the prefetch like any other fetch. `retry` does not apply:
a background warm-up that fails is simply dropped.

### Pages as a stream (`finished.done`, `accumulate`)

Every loaded page is announced with its cursor and which end it came from:

```ts
feed.finished.done; // { params, page, pageParam, direction: 'initial' | 'next' | 'previous' }
```

`direction` is what a normalizing consumer needs: `'initial'` means **replace** (a first load
or a restart), `'next'` **append**, `'previous'` **prepend** — no diffing `$pages` to work it
out.

When the pages live in your own store — an entity map shared by several views, where the feed
is just "which ids, in what order" — holding them twice is waste. `accumulate: false` turns
that off:

```ts
const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 1,
  getNextPageParam: ({ lastPage }) => lastPage.next,
  accumulate: false,
});

sample({ clock: feed.finished.done, target: pagesReceived }); // your normalizer
```

The cursors keep working exactly as before — `fetchNext` walks the whole feed and
`$hasNextPage` stays honest — but `$pages` holds only the last page. Consequences worth
knowing:

- Cursor callbacks see that one page: `lastPage` is it, `allPages` is `[it]`. A
  `getNextPageParam` that counts across all pages (`allPages.flat().length`) needs the cursor
  to come from the page body instead.
- `maxPages` is moot (the window is one page).
- `refetchAll` reloads just the current page.

### Which end failed: per-direction errors

`$error` is the aggregate — it goes non-null whatever failed, which is too coarse for a feed:
a failed `fetchNext` should leave the list on screen with an inline "couldn't load more ·
retry" row, not blow up the page. Each direction therefore has its own error store:

```ts
feed.$initialError; //      the first load failed — there are no pages, show a full-screen error
feed.$nextPageError; //     fetchNext failed — keep the list, offer an inline retry
feed.$previousPageError; // fetchPrevious failed
```

Retrying `fetchNext` or `fetchPrevious` hides that direction’s error. Cancellation
restores it and success clears it. An accepted `start` or a `reset` clears all three.
A failure in one direction leaves the others untouched. A failed `refetchAll` only
updates `$error` and `$status`.

SSR restores the last settled error in each direction. For example, if `fetchNext`
fails and `fetchPrevious` then succeeds, the client gets `$status` equal to `'done'`
and `$error` equal to `null`. It can still show the retry button for `$nextPageError`.
Use the same unique `name` for the feed on the server and client.

Retrying needs no extra bookkeeping: a failed `fetchNext` leaves `nextPageParam` where it was,
so calling `feed.fetchNext()` again re-requests the same page.

```ts
feed.finished.fail; // { params, error, direction: 'initial' | 'next' | 'previous' | 'refetchAll' }
```

::: tip Feed status
`$status` stays `'pending'` while either direction is loading. Once both settle, it
reflects the last result. Success in one direction leaves the other direction’s
error intact. Use `$nextPageError` and `$previousPageError` for separate retry buttons.
:::

### Bidirectional + windowing

Add `getPreviousPageParam` to enable `fetchPrevious` (prepends), and `maxPages` to cap the
window (drops from the opposite end):

```ts
const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 10, // start in the middle
  getNextPageParam: ({ lastPage }) => lastPage.next ?? null,
  getPreviousPageParam: ({ firstPage }) => firstPage.prev ?? null,
  maxPages: 3,
});

feed.fetchPrevious(); // prepend; gated by $hasPreviousPage
```

Check `$hasPreviousPage` and `$hasNextPage` separately. For distinct cursors,
`fetchNext()` and `fetchPrevious()` can run together under every `concurrency` strategy.
Both `$isFetchingNextPage` and `$isFetchingPreviousPage` can be true. The shared
`$pending` stays true until both loads finish. The feed skips `refetchAll()` during a page load.

Each direction accepts one request at a time, including barrier waits and retries.
If both directions request the same cursor, the first request wins. Equivalent JSON
objects count as the same cursor regardless of key order. A cursor already in the
window ends that direction while the page is retained. Failed requests can be retried.

With `maxPages: 2`, a window of `[5, 6]` can request `4` and `7` together. If `7`
arrives first, the window becomes `[6, 7]`. Page `5` was evicted, so a late success or
failure for `4` cannot change the feed or emit a `finished` event. The next
`fetchPrevious()` requests `5`. With `accumulate: false`, each successful page emits
`finished.done` and the feed keeps the last page to finish.

## `combineQueries` — parallel queries

Aggregate several independent queries into combined stores (the effector-flavored `useQueries`):

```ts
import { combineQueries } from 'effector-refetch';

const { $data, $pending, $isSuccess, $isError, $statuses, $errors } = combineQueries([userQuery, postsQuery]);
// $data: [User | null, Post[] | null]   $pending: any in flight   $isSuccess: all done
```

Each tuple element keeps its own `$data` type. With `initialData: []` on `postsQuery`,
the second element is `Post[]` and the first stays `User | null`.

Start the queries as usual; `combineQueries` just reads their combined state.

::: tip
The page effect is an `Effect<{ params, pageParam }, Page>` — a regular
`createEffect`/`handler` or an abort-aware `createRequestFx` effect (the AbortSignal
reaches it through a synchronous side channel, so page fetches stay cancellable).
:::

### `retry` and `timeout`

The [operation error](/api/queries#effect-errors) includes `TimeoutError`
even when the deadline comes from a scoped default. Use `isTimeoutError` in
`mapError` or before reading domain fields on a direction error.

Page fetches take the same `retry` and `timeout` options as `createQuery` — they apply to
`start`, `fetchNext`, `fetchPrevious` and to every page of a `refetchAll`:

```ts
const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next ?? null,
  retry: { times: 2, delay: exponentialDelay(300) },
  timeout: 5_000, // per attempt
});
```

Each page in `refetchAll` gets its own retry budget. Each attempt waits for the barrier
and has its own `timeout`. The current window remains visible until every page succeeds.
A failure preserves the previous window. The timeout also applies to the single
`prefetch` attempt.

### Barrier

Pass a `barrier` (from `createBarrier`) to gate all fetches — `start`, `fetchNext`,
`fetchPrevious`, and `refetchAll` wait while the barrier is locked (e.g. during a
token refresh). `refetchAll` re-checks it before **every** page, so a refresh that starts
mid-window holds the remaining pages:

```ts
import { createBarrier, createInfiniteQuery } from 'effector-refetch';

const authBarrier = createBarrier({ perform: refreshTokenFx });

const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next ?? null,
  barrier: authBarrier,
  // a retried page fetch waits at the barrier too — this is what replays a 401 page
  retry: { times: 1, filter: ({ error }) => error.status === 401 },
});
```

See the [auth & barrier recipe](/recipes/auth-barrier) for the full 401 flow.

Built on `createQuery`, so the page fetch inherits concurrency and cancellation.
