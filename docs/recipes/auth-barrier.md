# Authentication and barriers

A locked barrier pauses a query before it maps parameters, reads the cache or calls the effect.
This includes `prefetch`. A fresh cache hit waits for sign-in too. Requests already sent to
the server continue.

## Wait for sign-in

Pass an existing authorization store to `active`. When its value is `true`, the barrier
blocks even the first request. Each fork uses its own store value.

```ts
import { createEvent, createStore } from 'effector';
import { createBarrier, createQuery } from 'effector-refetch';

const authorized = createEvent();
const loggedOut = createEvent();
const $unauthorized = createStore(true)
  .on(authorized, () => false)
  .reset(loggedOut);

const auth = createBarrier({ active: $unauthorized });
const profile = createQuery({ effect: getProfileFx, barrier: auth });
```

If you call `profile.start()` before sign-in, `getProfileFx` waits for `authorized`.
After `loggedOut`, new requests wait again. Keep the sign-in request outside this barrier
so it can complete. To skip starts while signed out without replaying them later, pass
an `$authorized` store to [`enabled`](/api/queries#options).

Without a separate store, set the initial lock and control it with events.

```ts
import { sample } from 'effector';
import { createBarrier } from 'effector-refetch';

const auth = createBarrier({ active: true });
sample({ clock: authorized, target: auth.unlock });
sample({ clock: loggedOut, target: auth.lock });
```

### Cache entries for different accounts

Keep the public input separate from the account ID. For example, a click on post 7 can
arrive before the app knows which account is active.

```ts
import { createBarrier, createQuery } from 'effector-refetch';

const session = createBarrier({ active: $accountId.map((id) => id === null) });
const post = createQuery({
  effect: loadPostFx,
  barrier: session,
  source: $accountId,
  mapParams: (postId: number, accountId) => ({ accountId, postId }),
  cache: true,
});

post.start(7);
```

On sign-in the query reads `$accountId` in the same fork. The mapped pair becomes both
the default cache key and the effect input. A retry waits for the barrier again and
reuses that pair. If you supply `cache.key`, include the account ID in the key.

If the barrier locks during an asynchronous cache read, the query discards that read
and checks the cache again after it opens. Locking alone leaves existing `$data` visible.
On logout, call `post.reset` to clear the view and cancel pending runs. Purge any stored
entries that should be removed from the device.

## Refresh the token on 401

```ts
import { sample } from 'effector';
import { createBarrier, createQueryFactory } from 'effector-refetch';

// the barrier runs the refresh when it locks, and unlocks when refresh settles
const authBarrier = createBarrier({ perform: refreshTokenFx });

// every query/mutation built here waits on the barrier
const { createQuery, createMutation } = createQueryFactory({ barrier: authBarrier });

const profile = createQuery({
  effect: getProfileFx, // throws { status: 401 } when the token is stale
  retry: { times: 1, filter: ({ error }) => error.status === 401 },
});

// on a 401, lock the barrier — this kicks off refreshTokenFx
sample({
  clock: getProfileFx.failData,
  filter: (error) => error.status === 401,
  target: authBarrier.lock,
});
```

What happens on a stale token:

1. `getProfileFx` fails with `401` → the barrier **locks** and `refreshTokenFx` runs.
2. The `retry` schedules a re-run — but it **waits at the barrier**.
3. Other queries started meanwhile also queue.
4. `refreshTokenFx` settles → the barrier **unlocks** → the retry (and the queue) run with the fresh token.

## Try it live

Expire the token, then press **Fetch ×3**: one `401` locks the barrier, the refresh runs
**once**, and every retried request resumes and succeeds when it unlocks:

<AuthBarrierDemo>
<template #code>

```ts
import { createEffect, sample } from 'effector';
import { createBarrier, createQuery, createRequestFx } from 'effector-refetch';

let token = 'valid';

// simulated protected API: 401 while the token is expired
const fetchDataFx = createRequestFx(async (id: number) => {
  await sleep(500);
  if (token !== 'valid') throw Object.assign(new Error('Unauthorized'), { status: 401 });
  return { id, secret: `data-${id}` };
});

// the refresh: runs ONCE per lock, the barrier re-opens when it settles
const refreshTokenFx = createEffect(async () => {
  await sleep(1200);
  token = 'valid';
});

const authBarrier = createBarrier({ perform: refreshTokenFx });

const dataQuery = createQuery({
  effect: fetchDataFx,
  barrier: authBarrier, // every run — including retries — waits while it's locked
  retry: 1, //             the 401 attempt is replayed after the refresh
  concurrency: 'TAKE_EVERY',
});

// a 401 locks the barrier → refreshTokenFx kicks off, retries queue up
sample({
  clock: fetchDataFx.failData,
  filter: (error) => error.status === 401,
  target: authBarrier.lock,
});

dataQuery.start(1); // with an expired token: 401 → lock → refresh → retry succeeds
```

</template>
</AuthBarrierDemo>

## API

```ts
import { createBarrier } from 'effector-refetch';

const barrier = createBarrier();
barrier.lock();
barrier.unlock();
barrier.$locked; // Store<boolean>
```

- The barrier starts open by default. `active: true` locks it until the first `unlock()`.
- With `active: $store`, the barrier stays locked while the store is true or a manual lock
  is in effect. `unlock()` clears only the manual lock.
- `perform` runs once when `lock()` engages the manual lock. Success and failure both clear
  that lock. Initialization and store changes never trigger the effect.

Gate a single query without a factory — via the config option, or the `applyBarrier` operator
on an already-created query/mutation (pass `null` to detach):

```ts
import { applyBarrier, createQuery } from 'effector-refetch';

const q = createQuery({ effect: fx, barrier: authBarrier });
// or, after creation:
applyBarrier(existingQuery, authBarrier);
```

## Lock it from the failure, not from `finished.fail`

`finished.fail` only fires for the **final** failure — after the retries are exhausted. A
lock driven by it arrives too late: the retry has already gone out with the stale token.
Drive the lock from the raw effect instead (`fx.failData`), which fires on the very first
`401`:

```ts
import { sample } from 'effector';

// ✅ fires on the first 401, before the retry is scheduled
sample({ clock: getProfileFx.failData, filter: (e) => e.status === 401, target: authBarrier.lock });

// ❌ only after every retry has already failed
sample({
  clock: profile.finished.fail,
  filter: ({ error }) => error.status === 401,
  target: authBarrier.lock,
});
```

If the HTTP layer handles the `401`, call `scopeBind` inside the effect handler
**before the first `await`**. Invoke the bound function when the response arrives.
This locks the same scope that started the request. Call `createProtectedRequestFx(authBarrier)`
and use the returned effect in your query.

<<< @/../examples/scoped-request.ts

## Infinite queries

`createInfiniteQuery` takes `barrier` and `retry`, so paginated feeds get the same flow:
`start`, `fetchNext` and `fetchPrevious` wait while the barrier is locked, and a retried
page fetch waits too — that is what replays the `401` page after the refresh.

```ts
import { createInfiniteQuery } from 'effector-refetch';

const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
  barrier: authBarrier,
  retry: { times: 1, filter: ({ error }) => error.status === 401 },
});
```

Each attempt in `refetchAll` waits for the barrier to open. If a page returns 401
midway through the window, that page retries after the token refresh. If the retry
budget runs out or `retry.filter` rejects the error, the previous pages stay visible.
The error appears in `$error` and `$status` becomes `'fail'`. Changing filters or
calling `reset` releases the obsolete reload from the barrier.

Load a page or two, expire the token, then load the next one — the `401` locks the barrier,
the refresh runs once, and the page retry resumes when it opens:

<InfiniteAuthBarrierDemo>
<template #code>

```ts
import { createEffect, scopeBind } from 'effector';
import { createBarrier, createInfiniteQuery } from 'effector-refetch';

// the refresh runs ONCE per lock; the barrier re-opens when it settles
const refreshTokenFx = createEffect(async () => {
  await sleep(1200);
  token = 'valid';
});
const authBarrier = createBarrier({ perform: refreshTokenFx });

const fetchPageFx = createEffect(async ({ pageParam }: { params: void; pageParam: number }) => {
  const lock = scopeBind(authBarrier.lock, { safe: true });
  await sleep(450);
  if (token !== 'valid') {
    lock();
    throw new HttpError(401);
  }
  return { items: postsFor(pageParam), next: pageParam < 4 ? pageParam + 1 : null };
});

const feed = createInfiniteQuery<void, number, PostsPage, HttpError>({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage, lastPageParam }) => (lastPage.next ? lastPageParam + 1 : null),
  barrier: authBarrier, // page fetches wait while the token is being refreshed
  retry: { times: 1, filter: ({ error }) => error.status === 401 }, // …and the 401 page is replayed
});
```

</template>
</InfiniteAuthBarrierDemo>

A runnable version of the same flow (fake API, no network) lives in
[`examples/infinite-auth-barrier.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/infinite-auth-barrier.ts):
`npx tsx examples/infinite-auth-barrier.ts`.

## Scope and SSR

The barrier is fork-safe: both the lock flag and the queue of waiting runs live in stores,
so concurrent scopes — SSR requests, tests — block and release independently. Locking one
scope leaves the others running.

::: warning Locking after await
Calling `scopeBind` after `await` is too late to capture the original scope. With
`safe: true` the event then runs in the global state. Bind the event before waiting
or use `sample` with `fx.failData`.
:::
