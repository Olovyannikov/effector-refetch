# Router and loaders

## React Router loader

A React Router data loader can return the result of `query.startAsync` directly.
The promise belongs to this navigation. An unrelated effect in the same scope
can keep `allSettled` waiting, and a shared `finished.finally` listener can pick
up another request's result.

Save this example as `react-router.tsx`. Create one route per app scope and
reserve the query for that route. `cancel` affects every active call of the
query in that scope. Check for an already aborted request before attaching
the signal, detach the previous listener on navigation and clean up on exit.

<<< @/../examples/react-router.tsx

```tsx
import { fork } from 'effector';
import { Provider } from 'effector-react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { createUserRoute } from './react-router.js';

const scope = fork();
const router = createBrowserRouter([createUserRoute(scope)]);

export function App() {
  return (
    <Provider value={scope}>
      <RouterProvider router={router} />
    </Provider>
  );
}
```

The component reads the committed result with `useLoaderData`. A rejected
loader goes to the route error boundary. Revisiting a fresh cache entry within
30 seconds skips the HTTP call. Without a fork, call `query.startAsync(id)`
directly. For [SSR](/recipes/ssr-and-testing), create a fresh scope per request
and use an API URL the server can resolve.

## Effector routers

`attachToRoute` starts the query on open, maps the event payload with
`mapParams` and resets the query on close. Omit `mapParams` when the route's
`params` already match the query input. The examples below use memory history
and local data. Replace the history with `createBrowserHistory()` for a browser.

- `restartOnUpdate` defaults to `true`. With `false`, a route exposing
  `opened`, `updated` and `closed` only starts the query once per visit.
  This includes routers that emit `opened` again during a parameter change.
- `resetOnClose: false` keeps the data and any pending work. The next visit
  still starts the query. The open flag is local to the fork and is never
  serialized. [Transfer a fresh cache](/recipes/ssr-and-testing#cache-transfer)
  to avoid another fetch when the browser opens the route after hydration.

### atomic-router

Save the model as `atomic-router.ts`. Pass history directly to `setHistory`.

<<< @/../examples/atomic-router.ts

```ts
import { allSettled, fork } from 'effector';
import { createMemoryHistory } from 'history';
import { router, userQuery } from './atomic-router.js';

const scope = fork();
const history = createMemoryHistory({ initialEntries: ['/users/1'] });
await allSettled(router.setHistory, { scope, params: history });
console.log(scope.getState(userQuery.$data));
```

### @effector/router

Save the model as `effector-user-route.ts`. Pass the history through
`historyAdapter`. Run `npx tsx examples/effector-router.ts` to see the initial
match, change of ID and close.

<<< @/../examples/effector-user-route.ts

<<< @/../examples/effector-router.ts

`attachToRoute` follows navigation. Use [`chainRoute`](https://router.effector.dev/core/chain-route.html)
when the view needs a separate readiness step after navigation.
