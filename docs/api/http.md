# HTTP & validation

## createRequestFx

Wrap an HTTP client in a typed Effector effect with cancellation support.

```ts
import { ofetch } from 'ofetch';
import { createRequestFx, createQuery } from 'effector-refetch';

const getUserFx = createRequestFx<{ id: number }, User>(({ id }, { signal }) =>
  ofetch(`/api/users/${id}`, { signal }),
);
const userQuery = createQuery({ effect: getUserFx, cache: true });
```

`createRequestFx` returns an `AbortableEffect` that you can pass to `createQuery`
or `createMutation`. The handler receives an `AbortSignal`. The operation aborts
it on `cancel`, `reset` or supersession under `TAKE_LATEST`.

### Error normalization {#error-normalization}

By default, `createRequestFx` normalizes thrown values to `RequestError`.
Passing `{ normalizeErrors: true }` has the same effect. Pass
`{ normalizeErrors: false }` as the second argument to preserve the original
exception or rejection, including its identity.

When the flag is `false` or could be `false`, the failure type is `unknown`.
This includes a `boolean` flag and an options variable annotated as
`CreateRequestFxOptions`. For a shared configuration that always normalizes,
preserve the literal with `const options = { normalizeErrors: true } as const`.

Narrow the value with `isRequestError` before reading `kind` or `status`.
The [migration example](/guide/migration#raw-request-errors) shows how to
map arbitrary failures to a public error.

### Request error kinds {#request-error-kinds}

After `isRequestError(error)`, use `error.kind` to identify the failure stage.
The exported `RequestErrorKind` type covers six values.

| `kind`    | When it applies                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| `http`    | The HTTP client reported a numeric status. A non-2xx response keeps this kind even if its body is invalid JSON. |
| `network` | The JSON helper's `fetch` call failed before returning a response. An invalid URL can also cause this.          |
| `timeout` | A request exceeded its configured timeout or a server barrier wait timed out.                                   |
| `parse`   | A successful response contained malformed or empty JSON where JSON was expected.                                |
| `body`    | Reading a successful response body failed, for example because the stream closed.                               |
| `request` | Request setup failed, or a custom `createRequestFx` handler threw an unclassified error without a status.       |

```ts
import { isHttpError, isRequestError, isTimeoutError } from 'effector-refetch';

function describeFailure(error: unknown) {
  if (isHttpError(error, 404)) return 'Not found';
  if (isHttpError(error)) return `HTTP ${error.status}`;
  if (isTimeoutError(error)) return 'Timed out';
  if (!isRequestError(error)) return 'Operation failed';
  if (error.kind === 'network') return 'Fetch failed';
  if (error.kind === 'parse') return 'Invalid JSON';
  return error.message;
}
```

`isHttpError(error)` narrows `status` to `number`. Passing a literal such as `404` narrows
it to that exact value. `isTimeoutError(error)` narrows both `kind` and `reason` to
`'timeout'`. Throwing a plain string such as `'timeout'` in a handler produces a
`request` error. To mark a timeout explicitly, throw `new RequestError(message, { reason: 'timeout' })`.

When available, `cause` holds the original exception, including the decoding exception
for a non-JSON error body. A JSON error response can supply `data` instead.
SSR restores the classification and status while omitting `data` and `cause`.
Keep sensitive details out of the message, which travels in the snapshot.
Validation errors and discarded calls have their own guards, `isValidationError` and `isAbortError`.

If an HTTP client throws while reading an exception field, normalization skips
that field. For example, an unreadable `response.data` still leaves a readable
404 status available to the retry policy. A missing, unreadable or non-string
`message` defaults to `Request failed`.

For HTTP errors, `RequestError.retryAfterMs` reports the server's minimum delay in
milliseconds when a valid `Retry-After` is available. SSR snapshots omit this field.
See the [retry policy](/api/operators#retry).

### Error guards

Narrow `$error` / `finished.fail` payloads with typed guards instead of `instanceof` + casts:

```ts
import { isRequestError, isHttpError, isTimeoutError, isValidationError } from 'effector-refetch';

isHttpError(error); // a RequestError carrying a status
isHttpError(error, 404); // exactly 404
isHttpError(error, (s) => s >= 500); // any 5xx
isTimeoutError(error); // aborted past its `timeout`
isValidationError(error); // a failed contract / validate (narrows to .validationErrors)
isRequestError(error); // any normalized request error
```

```ts
import { sample } from 'effector';

// refresh the token on a 401
sample({
  clock: api.finished.fail,
  filter: ({ error }) => isHttpError(error, 401),
  target: authBarrier.lock,
});

// a friendly message per error kind
const $message = api.$error.map((e) =>
  isHttpError(e, (s) => s >= 500) ? 'Server error' : isTimeoutError(e) ? 'Timed out' : e ? 'Failed' : null,
);
```

More in the [error-handling recipe](/recipes/error-handling#type-guards).

It's just an effect, so anything works inside: multipart **FormData** uploads
([`examples/form-data.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/form-data.ts)),
**GraphQL** (POST `{ query, variables }` — see the [GraphQL recipe](/recipes/graphql)),
or streaming updates ([SSE & WebSocket](/recipes/streaming)).

### Composing with `attach`

A `createRequestFx` effect is a **regular `Effect<Params, Result>`**: the per-run
`AbortSignal` reaches the handler through a synchronous side channel, not inside the
params. So it can be called directly (`getUserFx({ id: 1 })` — no cancellation outside a
query run) and wrapped in a **plain `attach`** — mapped params, injected stores, and real
cancellation all survive:

```ts
import { attach, createStore } from 'effector';
import { createRequestFx, createQuery } from 'effector-refetch';

const $userId = createStore('user-123');

const getPostsForUserFx = attach({
  source: { userId: $userId }, // read fork-correctly per scope
  mapParams: (search: string, { userId }) => ({ search, userId, limit: 20 }),
  effect: getPostsFx, // a createRequestFx effect — stays cancellable through attach
});

const postsQuery = createQuery({ effect: getPostsForUserFx, cache: true });
```

When the mapping belongs to a single query, the inline
[`createQuery({ source, mapParams })`](/api/queries#params-mapping-source-mapparams) sugar
does the same without a separate effect — and keys the cache by the **mapped** params
(with a hand-rolled `attach` the cache only sees the public params).
Runnable demo: [`examples/map-params.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/map-params.ts).

## createJsonQuery

Declarative endpoint over the global `fetch` (no HTTP-client dependency):

```ts
import { createJsonQuery, zodContract } from 'effector-refetch';

export const getProductsQuery = createJsonQuery({
  request: {
    url: 'https://api/products',
    query: ({ search }: { search: string }) => ({ search, limit: 20 }),
  },
  response: { contract: zodContract(ProductList) },
  concurrency: 'TAKE_LATEST',
  cache: { staleAfter: 30_000 },
});
```

Set `url` in `request` and supply `method`, `query`, `body` and `headers` as needed.
Queries support `barrier`, `debug`, `refetchInterval` and `structuralSharing`.
Use a [factory](/recipes/defaults#json-factory) to share defaults and manage a group
of reads. The constructor determines the read policy, so use [createJsonMutation](#createjsonmutation)
for writes even if you specify `POST` explicitly.

`mapData` / `validate` work inline too (same semantics as `createQuery`'s — `mapData` reshapes
the validated response before `$data`, `validate` composes after the contract):

```ts
const userNameQuery = createJsonQuery<{ id: number }, { user: User }, string>({
  request: { url: ({ id }) => `/api/users/${id}` },
  mapData: ({ result }) => result.user.name,
  validate: ({ result }) => result.user != null || ['empty user'],
});
```

### JSON operation errors {#json-operation-errors}

The request effect can succeed before a query or mutation fails. The type of
`operation.effect` keeps `RequestError`. The operation adds the failures its
configuration can produce. This also applies to JSON methods on a factory.

| Configuration                     | Error before `mapError`                           |
| --------------------------------- | ------------------------------------------------- |
| Request only                      | `RequestError`                                    |
| `response.contract` or `validate` | `RequestError \| ValidationError`                 |
| `mapData` only                    | `RequestError \| MappingError`                    |
| Validation and `mapData`          | `RequestError \| ValidationError \| MappingError` |

When upgrading, check `isRequestError(error)` before reading `kind` or `status`.
For an explicit error annotation, use `ErrorOf<typeof query>`. A broad config
annotation permits optional stages, so TypeScript can include their errors too.

```ts
import { createJsonQuery, isRequestError, isValidationError } from 'effector-refetch';

const count = createJsonQuery<void, number>({
  request: { url: '/count' },
  validate: ({ result }) => result >= 0 || ['Invalid count'],
});

const $message = count.$error.map((error) => {
  if (isRequestError(error)) return error.kind;
  if (isValidationError(error)) return error.validationErrors.join(', ');
  return null;
});
```

`mapError` receives the corresponding union. Its output determines the public
error in `$error`, `finished.fail` and `ErrorOf`. The async effects also allow
`AbortError` for discarded calls. Retry filters, fallback callbacks and
`finished.recovered.originalError` see the failure before `mapError` and
before `mapData` runs. A thrown `mapData` error skips retry and fallback.

### Response formats

Choose `response.format` on a query or mutation. For a reusable request effect, pass
`format` in the second argument. The selected reader runs on successful responses
before the contract, `validate` and `mapData`. The response's `Content-Type` does
not switch readers.

| `ResponseFormat` | Decoded value    | Empty body on HTTP 200 |
| ---------------- | ---------------- | ---------------------- |
| `json` (default) | JSON result type | Parse error            |
| `text`           | `string`         | `''`                   |
| `blob`           | `Blob`           | Zero-byte blob         |
| `arrayBuffer`    | `ArrayBuffer`    | Zero-length buffer     |

HTTP 204 and 205 yield `null` for every format. TypeScript includes it in the inferred
text and binary results. If you supply an explicit result type, include `null` for
these formats, for example `createJsonQuery<number, string | null>`.

```ts
import { createJsonQuery, createJsonMutation, createJsonRequestFx } from 'effector-refetch';

const notes = createJsonQuery({
  request: { url: '/release-notes' },
  response: { format: 'text' },
  mapData: ({ result }) => result?.trim() ?? '',
});

const invoice = createJsonMutation({
  request: { url: '/invoices', body: (orderId: number) => ({ orderId }) },
  response: { format: 'blob' },
});

const downloadFx = createJsonRequestFx({ url: '/export' }, { format: 'arrayBuffer' });
```

The invoice request still sends JSON. On an HTTP error, all formats attempt to read
JSON into `RequestError.data` and preserve the status even if that read fails.

Keep binary values in memory or convert them to a JSON-safe representation before
using JSON storage or transferring SSR state. JSON serialization loses the bytes
of a raw `Blob` or `ArrayBuffer`.

### Sourced fields (reactive, fork-correct)

Any request field can also be read from a `Store` — handy for an auth token or base URL that
lives in state. It's wired through `attach`, so each `fork`/SSR scope uses its own value:

```ts
const userQuery = createJsonQuery<{ id: number }>({
  request: {
    // combine a store with params via { source, fn }
    url: { source: $apiBase, fn: (base, { id }) => `${base}/users/${id}` },
    // or pass a Store directly
    headers: { source: $token, fn: (token) => ({ authorization: `Bearer ${token}` }) },
  },
});
```

A field is `(params) => T`, a `Store<T>`, or `{ source: Store, fn: (value, params) => T }`.
Stores are resolved per scope at request time — no global mutable client.

## createJsonMutation

The write-side mirror of `createJsonQuery`: same `request` shape (sourced fields included),
defaults to `POST`, returns a `Mutation` (no cache / refresh / stale).

A [factory mutation](/recipes/defaults#json-factory) inherits only `barrier`, `debug`
and `concurrency`. You can also set these options directly on `createJsonMutation`.

```ts
import { createJsonMutation, HTTP_METHODS, invalidate } from 'effector-refetch';

const createUser = createJsonMutation<NewUser, User>({
  request: { url: 'https://api/users', body: (u) => u }, // method defaults to POST
});

const deleteUser = createJsonMutation<number, null>({
  request: { url: (id) => `https://api/users/${id}`, method: HTTP_METHODS.DELETE },
});

invalidate({ on: createUser, refetch: usersQuery }); // refetch the list on success
createUser.mutate({ name: 'Ada' });
```

### Empty responses and retries

`createJsonRequestFx`, `createJsonQuery` and `createJsonMutation` return `null` for HTTP
`204` and `205` without reading the body. Use `null` as the response type for an empty
endpoint, as in `deleteUser` above, or `User | null` for an endpoint that can also return
a user. The contract, `validate` and `mapData` receive this value. Check `$status` to
distinguish a successful empty response from an operation that has never run.

An empty or malformed JSON body on `200` produces a `RequestError` with
`reason === 'parse'`. A failed body read has `reason === 'body'`. Both preserve the
original exception in `cause` and stop retries. A non-2xx response keeps its HTTP
status even when its error body contains invalid JSON.

After a successful `POST`, `PUT`, `PATCH` or `DELETE`, a failed contract or `validate`
also stops retries. A network failure before a response arrives still follows the
configured retry policy. Use idempotency keys for writes that may be retried.

## createJsonRequestFx

The reusable building block behind both: a declarative request **effect** (same `request` shape,
sourced fields, abort-aware, normalized `RequestError`) you can pass anywhere an effect is expected
— `createQuery` / `createMutation` / `createInfiniteQuery` / `connectQuery` — instead of
hand-writing `createRequestFx`.

```ts
import { createJsonRequestFx, createInfiniteQuery } from 'effector-refetch';

const fetchPageFx = createJsonRequestFx<{ params: { tag: string }; pageParam: number }, Page>({
  url: ({ params, pageParam }) => `/api/feed?tag=${params.tag}&cursor=${pageParam}`,
});

const feed = createInfiniteQuery({
  effect: fetchPageFx,
  initialPageParam: 0,
  getNextPageParam: ({ lastPage }) => lastPage.nextCursor,
});
```

## Validation (contracts)

A failed contract or `validate` produces a `ValidationError`. Retrying a read after validation fails requires an explicit `retry.filter`. JSON writes stop after a successful HTTP response fails validation.

```ts
import {
  createQuery,
  zodContract,
  standardSchemaContract,
  runtypesContract,
  ioTsContract,
  createContract,
} from 'effector-refetch';

createQuery({ effect: getUserFx, contract: zodContract(UserSchema) }); // zod
createQuery({ effect: getUserFx, contract: standardSchemaContract(UserSchema) }); // valibot / zod 3.24+ / arktype
createQuery({ effect: getUserFx, contract: runtypesContract(User) }); // runtypes
createQuery({ effect: getUserFx, contract: ioTsContract(User) }); // io-ts codec
createQuery({ effect: getUserFx, contract: createContract({ isData: isUser }) }); // manual / any lib
createQuery({ effect: getPriceFx, validate: ({ result }) => result >= 0 || ['negative price'] });
```

Contracts are **structural** — the schema libraries are not imported; you pass your own
schema/validator. On failure, `$error` is a `ValidationError` with `.validationErrors`.

### Parsing and transforming a response

Use `createContract({ parse })` to return a typed value or a promise. The parser runs
before `validate` and `mapData`. The first failure stops the pipeline. For a query or
mutation over an effect or handler, pass `contract` at the top level. For HTTP helpers,
pass it in `response.contract`.

```ts
import { createContract, createJsonQuery } from 'effector-refetch';

const count = createContract({
  parse(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') throw new Error('Expected a count');
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new Error('Expected an integer');
    return value;
  },
});

const stock = createJsonQuery({
  request: { url: '/stock' },
  response: { format: 'text', contract: count },
  validate: ({ result }) => result >= 0 || ['Negative stock'],
  mapData: ({ result }) => ({ available: result > 0, count: result }),
});
```

For a response of `"42"`, the effect returns a string, `validate` receives the number
`42`, and `stock.startAsync()` resolves to `{ available: true, count: 42 }`.
Without `mapData`, the parsed value becomes the result.

- **Async parsing.** Use `async parse(raw, { signal })` for asynchronous work. During parsing
  the run stays pending and retains its queue position. The transport has finished.
  Cancellation, reset or supersession discards the result even if the parser ignores
  the signal. Pass the signal to cancellable work to stop it early.
- **Failures.** Throw an error or reject the promise. A `ValidationError` carries
  `validationErrors`, the rejected `value` and the original `cause` when available.
  If reading or formatting the exception throws, the operation still settles with
  the message `Response validation failed` and keeps the original cause.
  Use `null` to represent an empty result. Returning `undefined` fails validation.
- **Cache and fallback.** Cache entries and `query.cache.read/write` use the raw effect
  result. A cache hit runs the parser again on that raw value. A rejected cache entry
  counts as a miss. A raw fallback also passes through the parser before mapping.
- **Migration.** Zod, Standard Schema, runtypes, io-ts, superstruct and typed-contracts
  adapters now use the value returned by the schema. Remove duplicate transformations
  from `mapData`. Zod and Standard Schema support asynchronous schemas. A legacy
  `{ isData, getErrorMessages }` contract preserves the original response.

::: tip @withease/contracts — no adapter needed

[`@withease/contracts`](https://withease.effector.dev/contracts/) produces objects with the exact
`{ isData, getErrorMessages }` shape the `contract` option expects, so its combinators are passed
**directly** — no wrapper:

```ts
import { obj, str, num, arr } from '@withease/contracts';

createQuery({ effect: getUserFx, contract: obj({ id: num, name: str, tags: arr(str) }) });
```

:::

::: tip Any other library
`superstructContract(UserStruct)` and `typedContract(isUser)` are named adapters too (all five
farfetched adapters are matched). Anything else is one `createContract` away — e.g. a
hand-written guard:

```ts
createContract({ isData: (raw) => isUserLike(raw) });
```

`standardSchemaContract` already covers every [Standard Schema](https://standardschema.dev) library
(valibot, arktype, zod ≥3.24).
:::
