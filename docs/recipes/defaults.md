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
to reads. An `undefined` field on an operation or in `read` or `write`
keeps the inherited setting. For example, `barrier: undefined` still waits on the
factory barrier. Explicit `false` and `0` override inherited values.
The `cache` and `retry` objects are replaced as a whole.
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

Set a shared interval and override it for one query. After each call finishes,
`stats` waits 30 seconds and `todos` waits five seconds. Use `refetchInterval: 0`
to turn off polling for an individual query.

```ts
import { createQueryFactory } from 'effector-refetch';

const { createQuery } = createQueryFactory({ refetchInterval: 30_000 });
const stats = createQuery({ effect: fetchStatsFx });
const todos = createQuery({ effect: fetchTodosFx, refetchInterval: 5_000 });
```

For a polling query with scoped logging, see
[`examples/polling.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/polling.ts).

## Invalidate a group

`factory.invalidate()` clears every member query’s cache and refreshes those that
have run. Use a predicate to narrow the group and the [invalidation options](/api/mutations#invalidate)
to control eviction and revalidation.

```ts
import { createQueryFactory } from 'effector-refetch';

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

## Run-time defaults: `$queryDefaults`

The factory supplies options when an operation is created. At run time, the query
reads missing settings from `$queryDefaults` in the current scope. Use `allSettled`
to patch an existing fork.

```ts
import { allSettled, fork } from 'effector';
import { $queryDefaults, setQueryDefaults } from 'effector-refetch';

const scope = fork({ values: [[$queryDefaults, { timeout: 5_000, retry: 2 }]] });
await allSettled(setQueryDefaults, { scope, params: { timeout: 0, retry: undefined } });
```

This fork now has no deadline and still allows two retries. Omitted fields and
`undefined` preserve the previous values. Other forks keep their own settings.

Explicit query options, including factory settings and operators, take precedence
over the store. A setting missing from both falls back to the built-in value.

| Field         | Built-in query default        |
| ------------- | ----------------------------- |
| `concurrency` | `TAKE_LATEST`                 |
| `retry`       | 0 retries                     |
| `staleAfter`  | `Infinity` for cached queries |
| `timeout`     | 0, no deadline                |

Retries use the [default filter](/api/operators#retry). Mutations default to
`TAKE_EVERY` and ignore `concurrency` and `retry` in `$queryDefaults`.
For per-scope headers, see the [shared request factory](/recipes/shared-factory).
