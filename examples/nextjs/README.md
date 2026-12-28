# Next.js App Router with Effector

This example uses the library built from this checkout. From the repository root run

```bash
pnpm install --frozen-lockfile
pnpm build
cd examples/nextjs
npm ci
npm run dev
```

Open [the filtered directory](http://localhost:3000/?q=Marg). The initial HTML
contains Margaret Hamilton and a populated search field. Select her name, then
follow the link back to the full list. The search field should be empty again.
Typing updates the URL and sends a debounced request to the local API.

Server components read from the same fixture as the browser API. Each server fork
provides local effect handlers and enables `$queryServer`. The two
`@effector/next` providers share the browser scope across navigations.

Stop the development server before running `npm test` from this directory.
It builds the app, checks it with both repository TypeScript versions and runs
production SSR tests on an ephemeral port. Rebuild the library and repeat
`npm ci` after changing library code. The local `.npmrc` installs the package
as a copy so both sides use the app's Effector instance.
