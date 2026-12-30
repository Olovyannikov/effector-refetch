# Local development

Want to hack on **effector-refetch** itself (not just use it)? Here's how to get the repo running.

## Prerequisites

- **Node ≥ 22.13** (required by the pinned pnpm).
- **pnpm 11.5.1** — the repo pins it via `packageManager`. The easiest way is Corepack:

```bash
corepack enable
```

## Clone & install

```bash
git clone https://github.com/Olovyannikov/effector-refetch.git
cd effector-refetch
pnpm install
```

## Scripts

| script                   | what it does                                               |
| ------------------------ | ---------------------------------------------------------- |
| `pnpm build`             | Build the library (`dist/`) — all entries + `.d.ts`        |
| `pnpm bench:cache`       | [Compare cache policies](/guide/cache-benchmarks)          |
| `pnpm bench:concurrency` | [Concurrent queries](/guide/concurrency-benchmarks)        |
| `pnpm typecheck`         | `tsc --noEmit`                                             |
| `pnpm lint`              | ESLint (incl. `eslint-plugin-effector`)                    |
| `pnpm format`            | Prettier write (`format:check` to verify only)             |
| `pnpm test`              | Run the Vitest suite once (`test:watch` for watch)         |
| `pnpm test:coverage`     | Run tests with v8 coverage (thresholds enforced)           |
| `pnpm size`              | [Check bundle budgets](#core-size)                         |
| `pnpm attw`              | Build + check published types (`@arethetypeswrong/cli`)    |
| `pnpm docs:dev`          | Run this documentation site locally                        |
| `pnpm docs:build`        | Build the docs (also checks for dead links)                |
| `pnpm docs:versions`     | Build and verify [versioned documentation](#docs-versions) |
| `pnpm changeset`         | Record a changeset for your change (drives releases)       |

## Making a change

1. Branch off `main`.
2. Make the change with a test (the suite runs under `fork`/`allSettled` for scope-safety).
3. Run the workspace checks and [test the npm tarball](#packed-core).

   ```bash
   pnpm typecheck && pnpm typecheck:tsc && pnpm lint && pnpm format:check &&
     pnpm test:coverage && pnpm build && pnpm api:check &&
     node scripts/bench-store-cache.mjs --check &&
     node scripts/bench-concurrency.mjs --check &&
     pnpm typecheck:consumer && pnpm typecheck:recipes &&
     pnpm -C examples/vike install --frozen-lockfile && pnpm -C examples/vike test &&
     pnpm -C examples/tanstack-start install --frozen-lockfile && pnpm -C examples/tanstack-start test &&
     (cd examples/nextjs && npm ci && npm test) &&
     pnpm exec attw --pack . && pnpm size
   ```

4. Add a changeset: `pnpm changeset` (pick `patch`/`minor`/`major` and write a line — it becomes
   the changelog entry).
5. Open a PR. On merge to `main`, CI opens a "Version Packages" PR; merging that publishes to npm.

## Git hooks

`pnpm install` installs [lefthook](https://lefthook.dev) hooks (via the `prepare` script), which run
the same checks as CI before they reach the remote:

| hook         | runs                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| `pre-commit` | Prettier (auto-fixes & re-stages staged files), ESLint, `tsc --noEmit`                                |
| `commit-msg` | [commitlint](https://commitlint.js.org) — [Conventional Commits](https://www.conventionalcommits.org) |
| `pre-push`   | `pnpm test:coverage` (the full suite + coverage thresholds)                                           |

Commit messages follow `type(scope): subject` (`feat` / `fix` / `docs` / `style` / `refactor` /
`perf` / `test` / `build` / `ci` / `chore`). Bypass in a pinch with `git commit --no-verify`.

## Trying it against an app

Run the examples directly from source (no build step) with [tsx](https://github.com/privatenumber/tsx):

```bash
npx tsx examples/graphql.ts
```

Or `pnpm build` and `pnpm pack` to get a tarball you can `pnpm add` into another project.

## Versioned documentation {#docs-versions}

Choose a release from the `main` menu to open its home page in the current
language. The project root on GitHub Pages tracks `main` and may include
unreleased changes. For example, `v0.27.0/` contains the English documentation
from the `v0.27.0` tag.

Use `pnpm docs:build` for current docs alone. To check the entire site,
install Git and tar and fetch the release tags.

```bash
git fetch origin --tags
pnpm docs:versions
pnpm docs:preview
```

After publishing a release, add the tag and its full commit ID to
`scripts/docs-versions.json` in a separate PR. For an annotated tag,
`git rev-parse 'v0.27.0^{commit}'` returns the commit ID. Keep earlier entries.
The build checks the tag, commit and package version, installs dependencies
from the release lockfile in a temporary directory, then runs the release's
own API and plain-text generators. Check version switching and search in
both languages on the PR preview.

## PR previews and canary builds

- **Documentation** is available in the `docs-preview-pr-<N>` artifact.
  For same-repository PRs with Netlify configured, the bot posts a preview
  link. To test the same root path locally, run `DOCS_BASE=/ pnpm docs:versions`,
  then `DOCS_BASE=/ pnpm docs:preview`.
- **Package** previews from [pkg.pr.new](https://pkg.pr.new) install with
  `npm i https://pkg.pr.new/Olovyannikov/effector-refetch@<sha>`.
  The bot posts the exact command in the PR.

## Continuous integration (GitHub Actions)

Workflows under `.github/workflows/`:

| Workflow              | Trigger         | What it does                                                                                    |
| --------------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| `ci.yml`              | push / PR       | typecheck · lint · format · coverage · build · cache · attw · size · packed compatibility       |
| `release.yml`         | push to `main`  | changesets: opens a "Version Packages" PR; on its merge, publishes to npm and tags `v<version>` |
| `docs.yml`            | push to `main`  | builds the docs and deploys them to GitHub Pages (Actions artifact)                             |
| `pr-preview.yml`      | pull_request    | builds the PR docs and uploads them as a downloadable artifact                                  |
| `pkg-pr-new.yml`      | push / PR       | publishes a canary via pkg.pr.new                                                               |
| `release-codemod.yml` | manual dispatch | publishes the `effector-refetch-codemod` package (in `codemod/`) to npm                         |

### Public API checks {#api-checks}

When adding an import path, register it in `package.json` under `exports`, map it
to its source in `tsconfig.json` and add a library entry in `vite.config.ts`.
`pnpm build` compares the source exports with the ESM and CommonJS declarations
and loads both JavaScript files to check the runtime names. Use consumer type
tests to verify the signatures.

After building, run `pnpm api:check`. CI checks the ESM and CommonJS declarations for
every import path against `test/public-api.md`. The report preserves overload order
and helper types that affect public signatures. It omits comments. Changes need a
compatibility review. Private helpers remain internal.

For an intentional API change, run `pnpm api:update` to rebuild and refresh the report.
Review `git diff -- test/public-api.md`, add a consumer type test and commit the report
in the same PR.

`pnpm docs:gen` regenerates the [API reference](/api/reference) in both languages.
`pnpm docs:versions` checks the rendered tables against the current sources.
Archived versions use the generator from their release tag.

### Recipe checks {#recipe-checks}

Run `pnpm build && pnpm typecheck:recipes`. The script discovers all recipes in
`docs/recipes` and `docs/ru/recipes` and compares filenames and source includes.
Both TypeScript versions check examples against the declarations in `dist`.
The three standalone apps below have their own test commands.

Apollo, TanStack Query and the generated SDK use `moduleResolution: "bundler"`.
The check runs codegen twice in a copy of `examples/openapi-pagination` and
compiles the examples against the resulting SDK. Among these files only
`openapi-ts.config.ts` uses `skipLibCheck` because hey-api's plugin types
reference optional dependencies.

Each `ts` or `tsx` fence is a separate module. The temporary filename identifies the language, recipe
and opening line. The types of app inputs and values from earlier blocks live in
`scripts/recipe-context.d.ts`. Relative imports resolve next to the included files in
`examples/`. Run `pnpm test` to check the examples with local responses.

[Vike](/recipes/vike), [TanStack Start](/recipes/tanstack-start)
and [Next.js](/recipes/nextjs) have separate dependencies. Include app
sources in these recipes with `<<<`. After building the library, run the
following commands. They check the apps with both TypeScript versions,
build the client and server, then test rendered HTML and HTTP statuses.

```bash
pnpm -C examples/vike install --frozen-lockfile
pnpm -C examples/vike test
pnpm -C examples/tanstack-start install --frozen-lockfile
pnpm -C examples/tanstack-start test
(cd examples/nextjs && npm ci && npm test)
```

### Core bundle size {#core-size}

Run `pnpm build && pnpm size` from the repository root. CI checks the full `dist/index.mjs` entry and three individual named imports. For each import, esbuild removes unused code and minifies the result. Size Limit measures the Brotli-compressed output. All four checks exclude Effector.

| Import                |    Limit |
| --------------------- | -------: |
| `createQuery`         | 11.95 kB |
| `createMutation`      | 12.17 kB |
| `createInfiniteQuery` | 15.19 kB |
| Full core             | 20.60 kB |

The imports share code, so adding their sizes would count some bytes twice. To compare two builds in bytes, run `pnpm exec size-limit --json` after each build. If only one import grows, check which additional code it pulls in before changing its limit in `.size-limit.json`.

### npm tarball compatibility {#packed-core}

CI tests one npm tarball in 16 isolated environments. Ten jobs install the core without framework peers. Each Node.js version (18, 20, 22, 24 and 26) runs with Effector 23.0.0 and the lockfile version (`locked`). Two jobs test React DevTools and four mount the React, Vue and Solid bindings. The required `check` status depends on the workspace checks and all 16 jobs.

Each core job runs ESM and CommonJS tests. Both TypeScript versions from the lockfile check the core examples as `.mts` and `.cts` with NodeNext module resolution. The workspace runs the React, Vue and Solid examples via `pnpm typecheck:consumer`.

To reproduce one job, start at the repository root with Node.js ≥ 22.13 and dependencies installed. After `cd`, you can switch to the Node.js version you want to test. To use the minimum Effector version, run `npm pkg set dependencies.effector=23.0.0` before `npm install`.

```bash
pnpm build
consumer=$(mktemp -d)
node scripts/prepare-packed.mjs "$consumer"
cd "$consumer"
npm install --ignore-scripts --no-audit --no-fund
npm ls --depth=0
npm test
```

Two Node.js 22 jobs render the closed and open DevTools panel with scoped query data in development and production. They test ESM and CommonJS with React and React DOM 18.0.0 and the lockfile versions. After preparing the tarball above, run these commands for React 18. To test the lockfile versions, prepare a fresh directory and omit `npm pkg set`.

```bash
cd "$consumer/react"
npm pkg set dependencies.react=18.0.0 dependencies.react-dom=18.0.0
npm install --ignore-scripts --no-audit --no-fund
npm test
NODE_ENV=production npm test
```

On Node.js 22, CI tests all four combinations of Effector (23.0.0 and `locked`) and React with React DOM (18.0.0 and `locked`). Vue, Solid and the Effector adapters use the lockfile versions. Solid runs its browser build.

The tests transfer JSON between ESM and CommonJS and verify that simultaneous mounts update only the client fork. They reject a live query from another Effector runtime before dispatch. A React Suspense read stays suspended when a different fork unlocks the barrier.

Use the directory prepared above to test the minimum Effector and React versions. Omit either `npm pkg set` command to use the corresponding lockfile version.

```bash
cd "$consumer/bindings"
npm pkg set dependencies.effector=23.0.0
npm pkg set dependencies.react=18.0.0 dependencies.react-dom=18.0.0
npm install --ignore-scripts --no-audit --no-fund
npm test
```

### Required repository setup

These need to be enabled once by a maintainer (Actions can't configure them itself):

1. **Pages** — Settings → Pages → Source: **GitHub Actions**. (`docs.yml` deploys the built site
   via the Pages artifact.)
2. **Workflow permissions** — Settings → Actions → General → **Read and write permissions**, and
   **Allow GitHub Actions to create and approve pull requests** (for the Version Packages PR).
3. **npm publishing credentials.** Two ways, in order of preference:
   - **Trusted publishing (OIDC) — no token at all.** The setting lives on the **package**, not
     on your account — looking under Account settings → Packages is the usual wrong turn
     ([npm/cli#8910](https://github.com/npm/cli/issues/8910)). Go straight to:

     **<https://www.npmjs.com/package/effector-refetch/access>**

     There, under **Trusted Publishers**, click **Add provider** → GitHub Actions and fill in:

     | field               | value              |
     | ------------------- | ------------------ |
     | Organization / user | `Olovyannikov`     |
     | Repository          | `effector-refetch` |
     | Workflow filename   | `release.yml`      |
     | Environment         | _(leave empty)_    |

     The workflow filename is the file in `.github/workflows/`, not the workflow's display name
     ("Release"). The repo side is already done — `release.yml` grants `id-token: write`, CI runs
     Node 22 and pnpm 11.5.1, and `package.json` carries the matching `repository` URL. Once a
     release publishes this way, delete the `NPM_TOKEN` secret — nothing to rotate, nothing to
     expire; optionally then set **Publishing access → Require two-factor authentication and
     disallow tokens** on the same page.

     The section only exists once a package has been published at least once, which is why it is
     a post-first-release step rather than part of the initial setup.

   - **`NPM_TOKEN` secret** — the fallback, and what `release-codemod.yml` still uses. It must be
     a classic **Automation** token or a Granular token with _"bypass 2FA"_; a classic
     **Publish** token does **not** bypass 2FA and fails with
     `E403 … two-factor authentication … is required`.

   pnpm tries OIDC first and falls back to the token, logging
   `Skipped OIDC: ERR_PNPM_AUTH_TOKEN_EXCHANGE … (status code 404)` when no trusted publisher is
   registered — that 404 is the signal that step 3's first bullet has not been done.

4. **pkg.pr.new GitHub App** — install [`pkg-pr-new`](https://github.com/apps/pkg-pr-new) on the
   repo so the canary workflow can publish (it's a no-op / non-blocking until then).
