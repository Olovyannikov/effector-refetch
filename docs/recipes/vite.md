# Vite (SPA)

In a Vite React app, start the first request from the entry module. React
can render the loading state straight away. Rendering the component again
doesn't start a second request.

```bash
npm i effector effector-react effector-refetch
```

## The model

Save this as `src/vite-users.ts`. The example expects `GET /api/users` to
return a JSON array such as `[{"id":1,"name":"Ada"}]`.

<<< @/../examples/vite-users.ts

## Start and render in one scope

Save the component as `src/vite-app.tsx` and the entry as `src/main.tsx`.
`scopeBind` starts the model in the same fork that `Provider` passes to
`useUnit`. The retry button uses `refresh` to bypass the cached result.

<<< @/../examples/vite-app.tsx

```tsx
// src/main.tsx
import { scopeBind } from 'effector';
import { Provider } from 'effector-react';
import { createRoot } from 'react-dom/client';
import { App } from './vite-app.js';
import { appStarted, createAppScope } from './vite-users.js';

const scope = createAppScope();
scopeBind(appStarted, { scope })();

createRoot(document.getElementById('root')!).render(
  <Provider value={scope}>
    <App />
  </Provider>,
);
```

## Reuse public data across reloads

For a public directory, change the call to `createAppScope(true)`. The query
enables caching and sets the freshness window to one minute. The adapter
keeps entries in browser storage for up to an hour. Installing an adapter
alone does not enable caching on a query.

For account-specific data keep the default in-memory cache and create a
new scope when the session changes. See [SSR and testing](/recipes/ssr-and-testing)
for cache transfer, [routers](/recipes/router) for navigation and
[devtools](/api/devtools) for inspecting requests.

## Test startup

Override the effect in a test fork. `allSettled` waits for the work started
by the event before you read the result.

```ts
import { allSettled, fork } from 'effector';
import { expect, it } from 'vitest';
import { appStarted, usersQuery } from './vite-users.js';

it('loads the directory on startup', async () => {
  const users = [{ id: 1, name: 'Ada' }];
  const scope = fork({ handlers: [[usersQuery.effect, () => users]] });
  await allSettled(appStarted, { scope });
  expect(scope.getState(usersQuery.$data)).toEqual(users);
});
```
