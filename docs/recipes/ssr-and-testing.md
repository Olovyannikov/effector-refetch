# SSR & testing

Because a query is plain effector under the hood, `fork()` + `allSettled()` work as
usual — no special test utilities.

## Testing a query

```ts
import { fork, allSettled } from 'effector';

const scope = fork();
await allSettled(query.start, { scope, params: 1 });
expect(scope.getState(query.$data)).toEqual(/* ... */);
```

## SSR

Create a fork per request and set `$queryServer` in that fork. This disables polling and
limits each wait on a locked barrier to five seconds. The policy stays local to the
request and never travels to the client.

```ts
import { allSettled, fork, serialize } from 'effector';
import { $queryServer } from 'effector-refetch';

const scope = fork({ values: [[$queryServer, true]] });
await allSettled(query.start, { scope, params: req.params });
const payload = JSON.stringify(serialize(scope));

const client = fork({ values: JSON.parse(payload) });
```

For a custom deadline, pass `[$queryServer, { barrierTimeout: 1500 }]` in milliseconds.
A deadline failure matches `isTimeoutError`. The barrier stays locked and the operation
never reaches the transport. Configure `timeout` separately for network attempts.
`allSettled` still waits for user effects, so pass the abort signal through to the transport.

### Operation identity {#operation-identity}

Give each query, mutation and infinite query a unique, non-empty `name`. Use the same
name on the server and client. Public stores then have stable keys such as
`er/profile/$data` even when the bundles create operations in different orders.
No Effector plugin is required.

```ts
const profile = createQuery({ name: 'profile', effect: loadUserFx });
const author = createQuery({ name: 'author', effect: loadUserFx });
```

Several operations can share one effect. Neither the effect's `sid` nor `debug`
identifies an operation. For unnamed operations, `serialize(scope)` still includes
public state in the payload. Another fork of the same operation instance can restore
it. A different bundle or a browser reload starts unnamed operations from their
initial state. Internal execution stores and `$queryCache` stay out of the snapshot.

When upgrading, add names to operations that relied on an effect SID or creation
order. Discard persisted snapshots that used implicit keys. Explicitly named
operations retain their existing keys.

### What the client restores

- A first load in progress restores as `initial`. During a refetch the client gets the last
  settled state and its params. Active requests and intermediate retry errors stay on the
  server. Loading another page retains the settled page window.
- Infinite queries restore `$initialError`, `$nextPageError` and `$previousPageError`
  independently of `$error`. During a retry the snapshot retains the last settled error
  for that direction. Its public message can reach the client even after the opposite
  direction succeeds.
- Error snapshots allow only public `name`, `message`, numeric `status`, string or numeric
  `code` and known reasons (`timeout`, `parse`, `body`). Stack, cause, response body and invalid
  input stay out of the payload. Remove secrets from error messages before transfer.
  The client rebuilds `Error`, `RequestError` and `ValidationError` with the first validation message.
- For finite `staleAfter`, hydration checks the original expiry. With `refetchOnMount: true`,
  fresh data renders immediately and expired data triggers a refresh. To avoid a network
  call on an explicit `query.start`, transfer the cache as shown below.
- Discard persisted snapshots from older versions when upgrading. Provide the client fork
  through React's `<Provider value={client}>` or Vue's `EffectorScopePlugin`.

### Transferring a query cache {#cache-transfer}

With `cache: true` each fork has a private cache. Its entries stay out of the snapshot by default.
To reuse all keys on the client, including those loaded by `prefetch`, give the query the same
unique `name` on both sides and opt into serialization.

```ts
import { allSettled, fork, serialize } from 'effector';
import { createQuery } from 'effector-refetch';

const items = createQuery({
  name: 'items',
  handler: (id: number) => ({ id, label: 'item-' + id }),
  cache: { serialize: true, staleAfter: 30_000 },
});

const server = fork();
await allSettled(items.prefetch, { scope: server, params: 1 });
await allSettled(items.prefetch, { scope: server, params: 2 });
const payload = JSON.stringify(serialize(server));

const client = fork({ values: JSON.parse(payload) });
await allSettled(items.start, { scope: client, params: 2 });
```

Within 30 seconds of the original write, the client can use the second result without
calling the handler. Freshness uses the original `storedAt`. On read, the query checks restored
results against `contract` and `validate` before applying `mapData`.

The standalone operator supports the same option via `cache(items, { serialize: true })`.
The snapshot includes **all keys derived from mapped inputs and raw results before `mapData`**.
Use JSON-safe values that the client may see. For example, a token from `source` can end up
in the default key. `paramsSerialize` does not filter cache keys.

### Isolating the cache per request (`$queryCache`)

An explicit `cache.adapter` cannot be combined with `cache.serialize: true`. To override storage
across a fork, supply a fresh adapter per request via **`$queryCache`**. Transfer adapter entries
separately with `dehydrate` and `hydrate`, even when the query opts into `cache.serialize`.

```ts
import { $queryCache, $queryServer, inMemoryCache, dehydrate, hydrate } from 'effector-refetch';

// server — one adapter per request
const cache = inMemoryCache();
const scope = fork({
  values: [
    [$queryServer, true],
    [$queryCache, cache],
  ],
});
await allSettled(todosQuery.start, { scope });
const payload = { values: serialize(scope), cache: dehydrate(cache) };

// client
const clientCache = inMemoryCache();
hydrate(clientCache, payload.cache); // storedAt preserved → staleAfter ages correctly
const clientScope = fork({ values: payload.values }); // $data restored — no loading flash
await allSettled($queryCache, { scope: clientScope, params: clientCache }); // stores are callable
// cached keys now hit instead of refetching
```

`dehydrate` requires an adapter with `dump()`, such as `inMemoryCache`. Web storage adapters
persist their own entries. See [cache key migration](/api/queries#cache-key-migration) when upgrading.

### Persisting on the client

Two complementary ways to keep data across reloads in the browser:

- **Cache layer** — use `localStorageCache` / `sessionStorageCache` as the adapter; the query
  cache survives reloads (and `version` lets you invalidate old data).
- **Store layer** — save the output of `serialize(scope)` and restore with `fork({ values })`.

Declare queries once outside the request handler. Keep each request's fork and cache adapter private.
Calling `allSettled(query.cancel, { scope })` cancels work in that fork alone.

[SSR example](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/ssr.ts)
