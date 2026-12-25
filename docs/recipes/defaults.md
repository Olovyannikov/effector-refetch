# Shared defaults (query factory)

Use `createQueryFactory` to apply settings when creating operations. Use
`$queryDefaults` for settings that can change in each scope at run time.

## Separate read and write policies {#factory-policies}

Set `read` and `write` to give queries and mutations different behavior in one
factory. For example, each new search supersedes the previous search while edits
are saved in order.

```ts
import { createBarrier, createQueryFactory } from 'effector-refetch';

type Todo = { id: number; title: string };
const api = createQueryFactory({
  barrier: createBarrier(),
  retry: 2,
  read: { concurrency: 'TAKE_LATEST', cache: { staleAfter: 30_000 } },
  write: { concurrency: 'QUEUE' },
});

const search = api.createJsonQuery<string, Todo[]>({
  request: { url: '/api/todos', query: (text) => ({ q: text }) },
  retry: 0,
});
const save = api.createJsonMutation<Todo, Todo>({
  request: { method: 'PUT', url: ({ id }) => '/api/todos/' + id, body: (todo) => todo },
});
```

Both operations share the barrier. Search results stay fresh for 30 seconds and
`retry: 0` disables retries for this query. The `save` mutation has its own queue.
Other queries can retry twice. Enable retries explicitly on each mutation only
when the write is safe to repeat.

The first applicable value wins in the following order.

1. Options on the individual operation.
2. `read` for `createQuery` and `createJsonQuery`, or `write` for `createMutation` and `createJsonMutation`.
3. Top-level factory defaults.

Existing flat options keep working. For example, top-level `concurrency` applies
to reads and writes. Move `TAKE_LATEST` to `read.concurrency` to limit cancellation
to reads. Inside `read` and `write`, `undefined` keeps the shared setting while
`false` and `0` override it. The `cache` and `retry` objects are replaced as a whole.
Include `purge` in a replacement `cache` object to keep clearing that cache on logout.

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

| Where to set it                            | Options                                                             |
| ------------------------------------------ | ------------------------------------------------------------------- |
| Top level, `read` or `write`               | `concurrency`, `debug`, `barrier`                                   |
| Top level or `read`, applies to reads only | `retry`, `cache`, `refetchInterval`, `structuralSharing`, `enabled` |
| Top level only                             | `resetOn`                                                           |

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
