# Interop with TanStack Query and Apollo

When migrating a screen, pass the client the rest of the app already uses to
`createUserScope(client)`. The client owns the cache and request deduplication.
The Effector query exposes `$data`, `$status` and `cancel`. The adapters have
no runtime dependency on either client. Pick **one** of these examples and
save it as `interop-tanstack.ts` or `interop-apollo.ts`.

## TanStack Query 5

```bash
npm i @tanstack/query-core@5
```

<<< @/../examples/interop-tanstack.ts

`withTanstackCache` calls `fetchQuery`. A second request for the same ID
within a minute reads the cached user. Use a key that identifies the resource.
The default key `['effector-refetch', params]` can collide across queries.
The handler also works without a request context, so it reads `ctx?.signal`.

## Apollo Client 4

```bash
npm i @apollo/client@4 graphql@16 rxjs@7
```

<<< @/../examples/interop-apollo.ts

`apolloHandler` sends a GraphQL document and variables to `client.query`.
`document` can also be a function of the params. With `cache-first`, Apollo
looks for all requested fields in its normalized cache. If a policy allows
partial data, the handler returns that data. When `data` is undefined, it
throws the Apollo error if present.

## Run in a scope

For Apollo, change the import to `./interop-apollo.js`.

```ts
import { allSettled } from 'effector';
import { createUserScope, userQuery } from './interop-tanstack.js';

const scope = createUserScope();
await allSettled(userQuery.start, { scope, params: 7 });
console.log(scope.getState(userQuery.$data));
```

In a browser, pass this scope to your provider. For SSR, pass a fresh client
with an absolute endpoint per request. A new fork that shares a client also
shares its cache. The client itself stays out of `serialize(scope)`.

Both adapters forward the initiating run's signal to the transport. Apollo
uses `context.fetchOptions.signal`. When a client merges concurrent requests,
cancelling the initiating run can affect everyone waiting on that fetch.

Invalidate the entry in the client before requesting fresh data. Even
`refresh` can read from the external cache. Avoid adding a second freshness
policy via `cache`. If you have no existing client, see the built-in
[cache](/api/operators#cache) and [GraphQL recipe](/recipes/graphql).
