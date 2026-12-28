# Introspection

## The underlying effect

`query.effect` and `mutation.effect` are the exact Effector units supplied to the
operation. With `handler`, `createJsonQuery` or `createJsonMutation`, the property
exposes the effect created by the library.

Override the handler in a single fork to test the operation. Here `mapParams`
converts `'007'` to `7` for the effect. The `inspect.done` event carries the original
string and the result of `mapData`.

```ts
import { allSettled, createEffect, createWatch, fork } from 'effector';
import { createQuery } from 'effector-refetch';

const loadFx = createEffect(async (id: number) => ({ id, name: 'Ada' }));
const user = createQuery({
  effect: loadFx,
  mapParams: (key: string) => Number(key),
  mapData: ({ result }) => result.name,
});

const scope = fork({ handlers: [[user.effect, (id: number) => ({ id, name: 'user-' + id })]] });
const stop = createWatch({ unit: user.inspect.done, scope, fn: console.log });
await allSettled(user.start, { scope, params: '007' });
// { params: '007', result: 'user-7' }
stop();
```

Calling `effect` directly bypasses the operation's barrier, cache, retries and
state updates. Use `start` or `mutate` for normal calls.

## Lifecycle event stream

`query.inspect` and `mutation.inspect` expose Effector events. `run` fires once
per attempt, starting at zero. `done`, `fail` and `aborted` reference the operation's
`finished.done`, `finished.fail` and `aborted` events. To match individual calls to
their outcomes by `runId`, use [`started` and `settled`](/api/queries#run-lifecycle).
This is useful when multiple callers share a request.

| event                    | payload                             |
| ------------------------ | ----------------------------------- |
| `start`                  | `{ params }`                        |
| `run`                    | `{ params, attempt }`               |
| `done`                   | `{ params, result }`                |
| `recovered`              | `{ params, result, originalError }` |
| `fail`                   | `{ params, error }`                 |
| `aborted`                | `{ params, reason }`                |
| `cacheHit` / `cacheMiss` | `{ params }`                        |
| `cacheError`             | `{ params, error }`                 |
| `retry`                  | `{ params, attempt, error }`        |

Cache events apply to queries. When a cache read fails, `cacheError` carries
the adapter error and the query proceeds as on a cache miss.

`query.inspect.recovered` is the same event as `query.finished.recovered`.
The original failure may contain sensitive fields. `attachQueryLogger` reports
`recovered` with the duration and omits the raw failure.

## DevTools labelling

Pass `name: 'todos'` to see `todos.start`, `todos.$data` and `todos.inspect.run`
in the inspector. With no `name`, `debug: true` enables generic `query.*` labels.

## attachQueryLogger

Pass a query or mutation to log events and durations.

```ts
import { attachQueryLogger } from 'effector-refetch';

const stopLogging = attachQueryLogger(user, { name: 'user', scope });
await allSettled(user.start, { scope, params: '007' });
// → { query: 'user', type: 'run', params, attempt: 0 }
//   { query: 'user', type: 'done', params, durationMs: 42 }
stopLogging(); // unsubscribe
```

Pass `handler` to forward entries to your logger. Set `scope` to observe one
fork. By default the logger observes all forks and calls outside a scope.
Use `now` to override the clock in tests.

`durationMs` measures time from the last `run` to `done`, `recovered` or `fail`
of the same execution. Overlapping executions with identical params have
independent timers. A cache hit without a `run` has no duration. To include
waiting and all retries for each call, match `started` to `settled` by `runId`
in one scope.
