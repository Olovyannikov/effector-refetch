# Shared defaults (query factory)

effector-refetch has no global `QueryClient`. Two mechanisms cover shared policy:
a **factory** (creation-time, explicit) and **`$queryDefaults`** (run-time, per-scope).
Bake shared policy into a factory with `createQueryFactory` — per-call options always
override the defaults.

```ts
import { createQueryFactory } from 'effector-refetch';

const { createQuery, createMutation } = createQueryFactory({
  retry: 2,
  cache: { staleAfter: 30_000 },
  concurrency: 'TAKE_LATEST',
});

const todos = createQuery({ effect: fetchTodosFx }); // retry 2 + cache by default
const search = createQuery({ effect: searchFx, retry: 0 }); // override: no retry
```

## JSON queries and mutations {#json-factory}

Use `factory.createJsonQuery` and `factory.createJsonMutation` with the same options
as the [standalone JSON constructors](/api/http#createjsonquery). Per-operation options
override factory defaults.

```ts
import { createEvent, createStore } from 'effector';
import { createBarrier, createQueryFactory } from 'effector-refetch';

type Todo = { id: number; title: string };
const authorized = createEvent();
const $unauthorized = createStore(true).on(authorized, () => false);
const api = createQueryFactory({
  barrier: createBarrier({ active: $unauthorized }),
  cache: { staleAfter: 30_000 },
  retry: 2,
});

const todos = api.createJsonQuery<void, Todo[]>({
  request: { url: '/api/todos' },
});
const addTodo = api.createJsonMutation<string, Todo>({
  request: { url: '/api/todos', body: (title) => ({ title }) },
});
```

Both operations wait while `$unauthorized` is true. Firing `authorized` opens the
barrier in the current scope. The `todos` query uses the cache and allows up to two
retries. The `addTodo` mutation sends one POST. Set `retry` on the mutation itself
only when the write is safe to repeat.

The `api.queries` registry contains regular and JSON reads. The `api.invalidate`,
`api.cancel` and `api.reset` events act on that group in the current scope.
For example, calling `api.cancel()` before login cancels the waiting list request.
The mutation still waits for login. Call `addTodo.cancel()` to cancel the write too.

## Make every query poll

The motivating case — one place to give all queries a polling interval:

```ts
const { createQuery } = createQueryFactory({ refetchInterval: 30_000 });

const stats = createQuery({ effect: fetchStatsFx }); // polls every 30s
const feed = createQuery({ effect: fetchFeedFx, refetchInterval: 5_000 }); // override to 5s
```

See the runnable [`examples/polling.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/polling.ts).

## Invalidate a group

`factory.invalidate()` clears every member query’s cache and refreshes those that
have run. Use a predicate to narrow the group and the [invalidation options](/api/mutations#invalidate)
to control eviction and revalidation.

```ts
const factory = createQueryFactory({ cache: true });
const list = factory.createQuery({ effect: fetchTodosFx });
factory.invalidate({ predicate: (query) => query === list, keys: 'current', revalidate: false });
```

## What a factory carries

Query defaults: `retry`, `cache`, `concurrency`, `refetchInterval`, `structuralSharing`,
`enabled`, `debug` and `barrier`. Mutations inherit only `concurrency`, `debug` and `barrier`.
Configure retries on each mutation explicitly. This also applies to `$queryDefaults.retry`.

Set [`resetOn`](/recipes/groups-and-cache#group-reset) on the factory itself.
For example, `createQueryFactory({ resetOn: loggedOut })` resets regular and JSON
queries on logout. Mutations keep their state.

Need different policies per area (e.g. `shared/api` vs `internal/api`)? Just create
multiple factories.

::: tip Why not a global client?
effector is decentralized — a god-object `QueryClient` fights that model. A factory gives
you the same "defaults in one place" ergonomics while every query stays a plain, testable
effector unit.
:::

## Run-time defaults: `$queryDefaults`

The factory works at **creation time**. `$queryDefaults` is a plain store read at
**run time**, so tests and SSR can change behavior per scope without rebuilding
queries — fork-correct by construction:

```ts
import { $queryDefaults, setQueryDefaults } from 'effector-refetch';
import { fork } from 'effector';

// per-scope: tests / SSR
const scope = fork({ values: [[$queryDefaults, { timeout: 5_000, retry: 2 }]] });

// or patch the running app (merge semantics)
setQueryDefaults({ retry: 1 });
```

Supported keys: `concurrency`, `retry` (count; delay 0, intermediate errors
suppressed), `staleAfter` (for cached queries), `timeout`.

Precedence (highest first):

1. the query's own config — inline option, `Store` option, standalone operator,
   **including factory defaults** (a factory sets options explicitly at creation);
2. `$queryDefaults`;
3. built-ins (`TAKE_LATEST`, no retry, `staleAfter: Infinity`, no timeout).

An explicit value always opts out of the store — e.g. `timeout: 0` disables the
deadline even when `$queryDefaults.timeout` is set. Mutations pin
`concurrency: 'TAKE_EVERY'` at creation, so `$queryDefaults.concurrency` never
affects them.

The classic use: give every query a retry budget and a deadline in tests without
touching application code — one `fork` value instead of N query edits.
