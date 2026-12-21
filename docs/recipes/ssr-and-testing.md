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

```ts
const scope = fork();
await allSettled(query.start, { scope, params: req.params });
const html = renderToString(/* app */, scope);
const serialized = serialize(scope); // effector serialize — $data / $status / …
```

Bindings are scope-aware: React via `<Provider value={scope}>`, Vue via the
`EffectorScopePlugin({ scope })`.

### Isolating the cache per request (`$queryCache`)

With `cache: true` each fork gets a private cache. To transfer entries to the client or override
configured adapters, create a fresh adapter per request and supply it via **`$queryCache`**.

```ts
import { $queryCache, inMemoryCache, dehydrate, hydrate } from 'effector-refetch';

// server — one adapter per request
const cache = inMemoryCache();
const scope = fork({ values: [[$queryCache, cache]] });
await allSettled(todosQuery.start, { scope });
const payload = { values: serialize(scope), cache: dehydrate(cache) };

// client
const clientCache = inMemoryCache();
hydrate(clientCache, payload.cache); // storedAt preserved → staleAfter ages correctly
const clientScope = fork({ values: payload.values }); // $data restored — no loading flash
await allSettled($queryCache, { scope: clientScope, params: clientCache }); // stores are callable
// cached keys now hit instead of refetching
```

`serialize(scope)` works without an Effector plugin. Public stores have explicit sids
(`er/<name>/$data`). Internal stores and `$queryCache` are excluded from serialization.
Give each query a unique, stable `name` on both server and client. Anonymous queries
have runtime-only cache identities.

`dehydrate` requires an adapter with `dump()`, such as `inMemoryCache`. Web storage adapters
persist their own entries. See [cache key migration](/api/queries#cache-key-migration) when upgrading.

### Persisting on the client

Two complementary ways to keep data across reloads in the browser:

- **Cache layer** — use `localStorageCache` / `sessionStorageCache` as the adapter; the query
  cache survives reloads (and `version` lets you invalidate old data).
- **Store layer** — persist `$data` directly with [`effector-storage`](https://github.com/yumauri/effector-storage):

  ```ts
  import { persist } from 'effector-storage/local';
  persist({ store: todosQuery.$data as StoreWritable<Todo[] | null>, key: 'todos:data' });
  ```

  (`$data` is read-only in the public type but writable at runtime — cast for `persist`.)

Full runnable flow: [`examples/ssr.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/ssr.ts).

## Notes

- Sourced config (`Store` for `concurrency` / `retry.times` / `cache.staleAfter` / `enabled`)
  is **fork-correct** — each scope sees its own value.
- Reusing a supplied adapter across forks shares its entries.
- In-flight `AbortController`s are tracked per query _instance_; avoid sharing one query
  instance across concurrent SSR requests if you also call `cancel`.
