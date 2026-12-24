# Error handling

Errors are first-class: a failed effect drives `$error`, flips `$status` to `'fail'`, and emits
`finished.fail` — all scope-safe. This recipe covers reading errors, normalizing them, deciding
what to retry, and reacting globally.

## Reading the error

```ts
const userQuery = createQuery({ effect: fetchUserFx });

userQuery.$error; // Store<Error | null>
userQuery.$status; // 'initial' | 'pending' | 'done' | 'fail'
userQuery.finished.fail; // Event<{ params; error }>
```

In a component, the bindings expose it directly:

```ts
// React
const { error, status } = useQuery(userQuery);
// Vue
const { error, isFail } = useQuery(userQuery);
```

## Normalizing errors with `mapError`

Return the error shape your UI needs. TypeScript infers it from `mapError` on queries,
mutations, JSON helpers and infinite queries. The mapper receives the public params,
including when `mapParams` changes the input sent to the effect.

```ts
import { createJsonQuery, isHttpError, type ErrorOf } from 'effector-refetch';

const userQuery = createJsonQuery({
  request: { url: (id: number) => `/users/${id}` },
  mapError: ({ error, params }) => ({
    code: isHttpError(error) ? error.status : 0,
    message: isHttpError(error, 404) ? 'User not found' : 'Request failed',
    userId: params,
  }),
});

type UserFailure = ErrorOf<typeof userQuery>;
// { code: number; message: string; userId: number }
```

The same mapped value reaches `$error`, the failed branch of `$state`, `finished.fail`,
`inspect.fail`, failed `settled` events and callers of `startAsync` or `mutateAsync`.
Discarded calls still reject with `AbortError`. Infinite queries use the mapped error
for page failures, directional error stores and `refetchAll`.

The effect, `retry.filter` and `fallback` receive the original failure. Each scheduled
retry emits a mapped `inspect.retry`, even if the operation hides intermediate failures
from `$error`. A silent background refresh still reports its mapped failure to observers
and async callers while keeping the previous successful state visible.

Keep `mapError` synchronous and pure. Validation errors and exceptions from `mapParams`
and `mapData` can also reach it. Use guards before reading transport-specific fields.
If the mapper throws or returns `undefined`, callers receive the original failure.

SSR still transfers only the supported error fields. A custom property such as
`userId` stays local. Use `$errorParams` for the failed input after hydration and
keep sensitive data out of error messages.

## Mapping errors

If `mapParams` throws, the effect never runs. If `mapData` throws, the operation
already has a result, possibly from the cache or `fallback`. Both failures reach
`mapError` as a `MappingError`. Neither failure triggers a retry or a second write.

```ts
import { isMappingError } from 'effector-refetch';

function describeFailure(error: unknown) {
  if (!isMappingError(error)) return 'Request failed';
  return error.stage === 'mapParams' ? 'Invalid input' : 'Cannot display the result';
}
```

**Migration.** If you used to check the identity of a thrown value, compare it
with `error.cause` after narrowing. The cause has type `unknown` and stays local.
SSR restores the stage and message. Redact sensitive messages in `mapError`.
The guard works inside `mapError` even when the effect declares a narrower error type.

An unusable stale preview counts as a cache miss. The refresh determines the
outcome, including when silent revalidation is enabled. A failed `mapParams`
rejects explicit cache reads, writes and removals. Prefetch quietly skips that key.

## Typed transport errors

`createRequestFx` rejects with a [`RequestError`](/api/http) carrying `status` and `data`, so you
can branch on the HTTP status. Wrapping a third-party client? `normalizeRequestError` coerces
axios/ofetch-style errors into the same shape:

```ts
import { createRequestFx, RequestError, normalizeRequestError } from 'effector-refetch';

const fetchUserFx = createRequestFx(async (id: number, { signal }) => {
  const res = await fetch(`/api/users/${id}`, { signal });
  if (!res.ok) throw new RequestError(`HTTP ${res.status}`, { status: res.status, data: await res.text() });
  return res.json();
});

// from axios/ofetch:
const fetchFx = createRequestFx(async (id: number) => {
  try {
    return (await api.get(`/users/${id}`)).data;
  } catch (e) {
    throw normalizeRequestError(e); // -> RequestError { status, data }
  }
});
```

## Type guards

Instead of `instanceof` + `.status` casts, narrow errors with the built-in guards:

```ts
import { isRequestError, isHttpError, isTimeoutError, isValidationError } from 'effector-refetch';

const message = (e: unknown) => {
  if (isHttpError(e, 401)) return 'Please sign in';
  if (isHttpError(e, (s) => s >= 500)) return 'Server error — try again';
  if (isTimeoutError(e)) return 'Timed out';
  if (isValidationError(e)) return `Bad data: ${e.validationErrors.join(', ')}`;
  if (isRequestError(e)) return e.message; // network error (no status)
  return 'Unknown error';
};
```

- `isHttpError(e, status?)` — a `RequestError` with a `status`; pass a code (`404`) or a predicate
  (`(s) => s >= 500`).
- `isTimeoutError(e)` — a run aborted by [`timeout`](/api/queries).
- `isValidationError(e)` — a failed [contract / `validate`](/api/http) (narrows to `.validationErrors`).
- `isRequestError(e)` — any normalized transport error.

## Deciding what to retry

A retry count is usually enough. The [default policy](/api/operators#retry) already
allows transient HTTP failures. To restrict this query to 429 and 503, replace the
filter. The server's `Retry-After` still applies.

```ts
import { isHttpError } from 'effector-refetch';

const query = createQuery({
  effect: fetchUserFx,
  retry: {
    times: 3,
    delay: (attempt) => 2 ** attempt * 200,
    filter: ({ error }) => isHttpError(error, 429) || isHttpError(error, 503),
  },
});
```

A [validation error](/api/http) ends a read unless your `filter` explicitly
allows it, for example with `isValidationError(error)`.

## Reacting globally

`finished.fail` is a plain effector event — `sample` it into a toast, a logger, or Sentry:

```ts
import { sample } from 'effector';

sample({
  clock: [userQuery.finished.fail, todosQuery.finished.fail],
  fn: ({ error }) => (error instanceof Error ? error.message : 'Request failed'),
  target: showToastFx,
});
```

With a [shared factory](/recipes/defaults) you can wire this once for every query in a group via
its `finished.fail` events, instead of repeating it per query.

## 401 → refresh → replay

For "the token expired, refresh it and replay the failed requests", don't handle it per query —
pause the whole environment with a [barrier](/recipes/auth-barrier): on a 401 it locks, refreshes
the token, then releases the queued requests.

Runnable error shapes: [`examples/graphql.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/graphql.ts)
(GraphQL `errors` → `RequestError`) and the [HTTP page](/api/http).
