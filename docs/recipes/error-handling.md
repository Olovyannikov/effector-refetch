# Error handling

A failed attempt can lead to a retry or a fallback result. Use `finished.fail`
for terminal failures and `settled` to track the outcome of each call.

## Reading the error

```ts
import { createQuery } from 'effector-refetch';

const userQuery = createQuery({ effect: fetchUserFx });

userQuery.$error; // Store<Error | null>
userQuery.$status; // 'initial' | 'pending' | 'done' | 'fail'
userQuery.finished.fail; // Event<{ params; error }>
```

The React hook returns values. A component can render the error directly.

```tsx
import { useQuery } from 'effector-refetch/react';

function UserError() {
  const { error, isFail } = useQuery(userQuery);
  return isFail ? <p role="alert">{error?.message}</p> : null;
}
```

In Vue, call `useQuery` during setup. Read the refs with `.value` in JavaScript.

```ts
import { computed } from 'vue';
import { useQuery } from 'effector-refetch/vue';

const { error, isFail } = useQuery(userQuery);
const message = computed(() => (isFail.value ? error.value?.message : null));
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

By default `createRequestFx` normalizes thrown errors into [`RequestError`](/api/http).
An HTTP failure has a `status`. With `fetch`, check `res.ok` explicitly.
`createJsonRequestFx` does that for you and reads the `Retry-After` header.

```ts
import { createRequestFx, RequestError } from 'effector-refetch';

const fetchUserFx = createRequestFx(async (id: number, { signal }) => {
  const res = await fetch(`/api/users/${id}`, { signal });
  if (!res.ok) throw new RequestError(`HTTP ${res.status}`, { status: res.status, data: await res.text() });
  return res.json();
});
```

If your client already rejects HTTP failures, pass it the request signal.
Use `normalizeRequestError` to normalize errors outside the effect.

```ts
import axios from 'axios';
import { createRequestFx } from 'effector-refetch';

const fetchUserFx = createRequestFx(async (id: number, { signal }) => {
  const response = await axios.get(`/api/users/${id}`, { signal });
  return response.data;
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
  if (isRequestError(e)) return e.message;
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
import { createJsonQuery, isHttpError } from 'effector-refetch';

const query = createJsonQuery({
  request: { url: (id: number) => `/api/users/${id}` },
  retry: {
    times: 3,
    delay: (attempt) => 2 ** (attempt - 1) * 200,
    filter: ({ error }) => isHttpError(error, 429) || isHttpError(error, 503),
  },
});
```

A [validation error](/api/http) ends a read unless your `filter` explicitly
allows it, for example with `isValidationError(error)`.

## Retry and fallback {#poll-recovery}

The [visitor counter](/recipes/auto-refetch) makes at most two attempts per poll.
`times` counts retries after the first attempt.

1. The server returns `429` with `Retry-After: 2`. The query waits two seconds
   even though the configured delay is 500 ms. `$pending` stays true.
2. The retry returns `503`. The query uses `fallback`, sets `$data` to
   `{ visitors: null }`, `$status` to `'done'` and `$recovered` to true.
   The fallback stays out of the cache.
3. Five seconds after recovery, the next poll runs. A successful response
   replaces the placeholder and clears `$recovered`.

On recovery, `startAsync` resolves with the fallback result.
`finished.recovered` carries the original failure in `originalError`.
Neither `finished.done` nor `finished.fail` fires for this call.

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

For a [factory](/recipes/defaults), build the clock array with
`api.queries.map((query) => query.finished.fail)` after creating the queries.
The array does not pick up queries registered later.

## 401 → refresh → replay

After a 401, a [barrier](/recipes/auth-barrier) can hold new requests while
the token refreshes. To replay the failed request, explicitly allow 401 in
`retry.filter` and limit the number of retries.

Runnable error shapes: [`examples/graphql.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/graphql.ts)
(GraphQL `errors` → `RequestError`) and the [HTTP page](/api/http).
