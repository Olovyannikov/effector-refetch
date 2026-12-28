# TanStack Start

Open `/users?q=Marg`. The server renders Margaret in the list. Choose
**Filter by Ada**, open Ada's profile and return to the list. The browser
runs the [route loaders](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading)
on navigation. Each loader passes a snapshot to its page.

## Run the example

The [complete app](https://github.com/Olovyannikov/effector-refetch/tree/main/examples/tanstack-start)
uses local fixtures. After installing the repository dependencies, run

```bash
pnpm build
pnpm -C examples/tanstack-start install --frozen-lockfile
pnpm -C examples/tanstack-start dev
```

::: details Vite, router and root route

The [Start plugin](https://tanstack.com/start/latest/docs/framework/react/build-from-scratch)
generates `src/routeTree.gen.ts` when the app starts or builds.

**`vite.config.ts`**

<<< @/../examples/tanstack-start/vite.config.ts

**`src/router.tsx`**

<<< @/../examples/tanstack-start/src/router.tsx

**`src/routes/__root.tsx`**

<!-- prettier-ignore -->
<<< @/../examples/tanstack-start/src/routes/__root.tsx

:::

## Queries and server functions

The loader can run in either environment. Keep data access inside
`createServerFn` handlers. The effect forwards its own signal to the server
function. A stable query `name` gives the store the same ID in both bundles.

**`src/model.ts`**

<<< @/../examples/tanstack-start/src/model.ts

## One fork per load

Check for cancellation before starting work. Bind `query.cancel` to the
loader's signal in this fork and remove the listener in `finally`. Keep
the signal out of `params`, which travels in the snapshot.

The server fork enables `$queryServer`. If the operation fails, the loader
throws the original error. In this directory a successful `null` result
means that the user is missing. Only that case becomes a 404 after lookup.

**`src/load.ts`**

<<< @/../examples/tanstack-start/src/load.ts

## Hydration

The router transfers loader data to the browser. Build a scope from those
values before rendering the child that calls `useUnit`. No mount request
is needed. A new snapshot replaces the page scope, so keep session-wide
UI state above it.

**`src/PageScope.tsx`**

<<< @/../examples/tanstack-start/src/PageScope.tsx

## List and detail routes

`users.index.tsx` and `users.$id.tsx` share the root outlet. The list
renders at `/users` and does not wrap the profile. `validateSearch` accepts
a string filter. `loaderDeps` makes a change to `q` trigger a new load.

**`src/routes/users.index.tsx`**

<<< @/../examples/tanstack-start/src/routes/users.index.tsx

**`src/routes/users.$id.tsx`**

<<< @/../examples/tanstack-start/src/routes/users.$id.tsx

For a persistent response cache, [transfer the cache separately](/recipes/ssr-and-testing#cache-transfer).
For an example with several operations, see [cancelling requests](/recipes/cancellation).
