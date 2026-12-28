# Next.js (App Router)

Open `/?q=Marg`. The HTML already contains Margaret Hamilton and a search
field with the value `Marg`. Follow the link to her profile, then go back
to the full list. The search field clears and all five names appear.

## Run the example

The [Next.js app](https://github.com/Olovyannikov/effector-refetch/tree/main/examples/nextjs)
uses local data and the library built from this checkout. From the repository
root, after installing the root dependencies, run

```bash
pnpm build
cd examples/nextjs
npm ci
npm run dev
```

## The model

Give each query a stable `name` so that both bundles agree on the store
IDs. For application stores such as `$search`, set `sid` explicitly or use
the [Effector SWC plugin](https://github.com/effector/swc-plugin).

A new fork starts with `$search` set to `null`. Opening the unfiltered list
writes `''`. That change puts the empty string into the snapshot. If the
default were already `''`, `serialize` could omit the store, leaving the
previous term in the shared browser scope.

Typing updates the URL and debounces the request by 200 ms. The server
fork disables that delay with `$queryServer`.

**`src/users.ts`**

<<< @/../examples/nextjs/src/users.ts

## Providers and navigation

The root layout gives the tree access to [`@effector/next`](https://github.com/effector/next).
A second provider inside each page merges the new snapshot into the browser
scope. The screen reads those values with `useUnit` and needs no mount request.

**`app/providers.tsx`**

<<< @/../examples/nextjs/app/providers.tsx

**`app/layout.tsx`**

<<< @/../examples/nextjs/app/layout.tsx

## The list

The server component takes just the first `q` and runs `pageStarted` in a
fresh fork. The fork supplies `findUsers` as the query effect handler.
This follows the [Next.js guidance for Server Components](https://nextjs.org/docs/app/guides/backend-for-frontend#server-components).
It reads directly from the data source and works on any port. In the
browser the same query calls `/api/users`.

**`app/page.tsx`**

<<< @/../examples/nextjs/app/page.tsx

**`app/users-screen.tsx`**

<<< @/../examples/nextjs/app/users-screen.tsx

::: details Local data and browser API

**`src/db.ts`**

<<< @/../examples/nextjs/src/db.ts

**`app/api/users/route.ts`**

<<< @/../examples/nextjs/app/api/users/route.ts

**`app/api/users/[id]/route.ts`**

<<< @/../examples/nextjs/app/api/users/[id]/route.ts

:::

## The detail page

Reject malformed IDs before loading. Check the query in its own fork before
serializing. A failed operation reaches the error boundary. A successful
lookup with no record calls `notFound()`.

**`app/users/[id]/page.tsx`**

<<< @/../examples/nextjs/app/users/[id]/page.tsx

**`app/users/[id]/user-card.tsx`**

<<< @/../examples/nextjs/app/users/[id]/user-card.tsx

The snapshot restores store values. To reuse cached responses on later
starts, [transfer the cache separately](/recipes/ssr-and-testing#cache-transfer).
