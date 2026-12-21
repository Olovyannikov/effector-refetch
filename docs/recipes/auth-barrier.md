# Authentication and barriers

A locked barrier makes a query wait before calling its effect. When the barrier opens,
runs that are still current resume automatically. Requests already in flight continue.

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

const auth = createBarrier({ active: true });
sample({ clock: authorized, target: auth.unlock });
sample({ clock: loggedOut, target: auth.lock });
```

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
// ✅ fires on the first 401, before the retry is scheduled
sample({ clock: getProfileFx.failData, filter: (e) => e.status === 401, target: authBarrier.lock });

// ❌ only after every retry has already failed
sample({
  clock: profile.finished.fail,
  filter: ({ error }) => error.status === 401,
  target: authBarrier.lock,
});
```

An HTTP layer works just as well — lock where you see the `401`, before rethrowing. Because
that code runs outside effector's call stack, bind it to the scope:

```ts
import { scopeBind } from 'effector';

async function request(url: string) {
  const response = await fetch(url);
  if (response.status === 401) {
    scopeBind(authBarrier.lock, { safe: true })();
    throw Object.assign(new Error('Unauthorized'), { status: 401 });
  }
  return response.json();
}
```

## Infinite queries

`createInfiniteQuery` takes `barrier` and `retry`, so paginated feeds get the same flow:
`start`, `fetchNext` and `fetchPrevious` wait while the barrier is locked, and a retried
page fetch waits too — that is what replays the `401` page after the refresh.

```ts
const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.next,
  barrier: authBarrier,
  retry: { times: 1, filter: ({ error }) => error.status === 401 },
});
```

`refetchAll` reloads the window straight through the effect, outside the page query, so its
attempts are run by the reload loop itself — with the same `retry` config, and waiting on the
barrier before every attempt. A 401 in the middle of the window therefore behaves like
anywhere else: the refresh runs, the page is replayed, the reload finishes. Only when a page
is out of attempts (or `retry.filter` rejects the error) does the reload fail, leaving the
previous window on screen and the error in `$error` / `$status`.

Load a page or two, expire the token, then load the next one — the `401` locks the barrier,
the refresh runs once, and the page retry resumes when it opens:

<InfiniteAuthBarrierDemo>
<template #code>

```ts
import { createEffect } from 'effector';
import { createBarrier, createInfiniteQuery } from 'effector-refetch';

// the refresh runs ONCE per lock; the barrier re-opens when it settles
const refreshTokenFx = createEffect(async () => {
  await sleep(1200);
  token = 'valid';
});
const authBarrier = createBarrier({ perform: refreshTokenFx });

const fetchPageFx = createEffect(async ({ pageParam }: { params: void; pageParam: number }) => {
  await sleep(450);
  if (token !== 'valid') {
    authBarrier.lock(); // lock where the 401 is observed (an HTTP layer would do this)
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

::: warning Locking from outside effector
A `lock()` called from an HTTP layer, an SDK callback or anything else outside effector's
call stack lands on the **scope-less** app, and scoped queries never see it. Wrap it in
`scopeBind(barrier.lock, { safe: true })` (as above), or drive the lock declaratively with
`sample`.
:::
