# Vike

Open `/users?q=Marg` to render a filtered list on the server. Select a user
to open their detail page. Each navigation gets its own Effector scope
initialized from the new page data.

## Run the example

The [Vike React app](https://github.com/Olovyannikov/effector-refetch/tree/main/examples/vike) uses local sample data. Run these commands
from the repository root, then open `/users` on the development server.

```bash
pnpm build
pnpm -C examples/vike install --frozen-lockfile
pnpm -C examples/vike dev
```

The app has its own Vite dependencies. In an existing Vike React project,
install `effector`, `effector-react` and `effector-refetch`.

**`vite.config.ts`**

<<< @/../examples/vike/vite.config.ts

**`pages/+config.ts`**

<<< @/../examples/vike/pages/+config.ts

## Model

The query names give the public stores stable identifiers across the server
and client builds. Give your own serialized stores a `sid` too. The handlers
below use a public directory that ships with the app. Keep private data
access on the server.

**`src/model.ts`**

<<< @/../examples/vike/src/model.ts

## Load the list on the server

[Vike's `+data` hook](https://vike.dev/data) receives the page context.
Pass only the search term into the entry event. Create a fresh fork for
each request and set `$queryServer` to disable polling and bound barrier waits.
Only the serialized state goes to the browser.

**`pages/users/+data.ts`**

<<< @/../examples/vike/pages/users/+data.ts

## Render and hydrate

[`useData`](https://vike.dev/useData) supplies the same values for server
rendering and hydration. Create the fork before rendering components that
call `useUnit`. When navigation supplies new values, replace the fork.
The page reads the settled result without dispatching another start on mount.

**`src/PageScope.tsx`**

<<< @/../examples/vike/src/PageScope.tsx

**`pages/users/+Page.tsx`**

<<< @/../examples/vike/pages/users/+Page.tsx

## Detail pages

Check the route ID before starting work. Read `$failed` and `$data` in the
server fork before serializing. A missing key in a snapshot cannot tell you
whether the user exists. The example uses HTTP 404 for an invalid or unknown
ID and 500 for a failed lookup.

**`pages/users/@id/+data.ts`**

<<< @/../examples/vike/pages/users/@id/+data.ts

**`pages/users/@id/+Page.tsx`**

<<< @/../examples/vike/pages/users/@id/+Page.tsx

## State across pages

Local edits outside the new snapshot reset on navigation. Keep session-wide
UI state above `PageScope` if it should survive a page change. To reuse an
entry on an explicit query start, [transfer the cache](/recipes/ssr-and-testing#cache-transfer).

For a shared initialization hook, [Vike's `meta`](https://vike.dev/meta)
can declare a server-only `pageInitiated` setting. A shared `+onBeforeRender`
can run the selected event in a request fork and pass the snapshot through
`passToClient`. In that design, read the custom field from the page context.
Keep a single owner for each initial request to avoid fetching twice.
