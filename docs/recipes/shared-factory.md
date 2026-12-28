# Shared request factory

Two factories work together in this example. The local `createRequestFactory` helper
configures the HTTP client. The library's [`createQueryFactory`](/recipes/defaults)
sets cache and concurrency policies for product queries.

## Build the transport

Save the helper as `request-factory.ts`. It uses `ofetch` and Effector's `attach`.
Each call reads the headers from the current scope and forwards the query's
abort signal. With `retry: false` on the client, the query controls how many
HTTP attempts a call can make.

<<< @/../examples/request-factory.ts

## Define the endpoints

Save the model as `shared-factory.ts` next to the helper. Replace the example
base URL with your API's URL. Product reads use an API key. Writes use a bearer
token. The credential stores opt out of `serialize(scope)`.

<<< @/../examples/shared-factory.ts

The list inherits the 30-second freshness window. The detail query also allows
two retries. Changing the API key resets both reads and clears their caches in
that scope. A successful like or unlike invalidates both queries and refreshes
those that have already run.

## Start a session

Create a fork for each session or server request. Set the credentials in that
fork before starting work. A module-level variable would share its latest value
across concurrent requests.

```ts
import { allSettled, fork } from 'effector';
import { getProductsQuery, setApiKey, setAuthToken } from './shared-factory.js';

export async function openCatalog(apiKey: string, token: string) {
  const scope = fork();
  await allSettled(setApiKey, { scope, params: apiKey });
  await allSettled(setAuthToken, { scope, params: token });
  await allSettled(getProductsQuery.start, { scope, params: { search: 'phone' } });
  return scope;
}
```

Use the returned scope for subsequent actions, including mutations. When you
hydrate a new client scope, initialize the credentials there too. The snapshot
does not transfer them.
