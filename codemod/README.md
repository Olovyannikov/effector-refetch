# effector-refetch-codemod

Upgrade existing effector-refetch applications or migrate [farfetched](https://ff.effector.dev) (`@farfetched/core`) usage to
[effector-refetch](https://github.com/Olovyannikov/effector-refetch).

```bash
npx effector-refetch-codemod "src/**/*.{ts,tsx}"
npx effector-refetch-codemod "src/**/*.ts" --dry   # preview, write nothing
```

## What it does

- Rewrites imports: `@farfetched/core` → `effector-refetch` — but **only for names that exist
  there**. Names with no equivalent (`declareParams`, `attachOperation`, …) stay on the original
  import with a `// TODO(effector-refetch-codemod)` comment instead of becoming broken imports.
- Rewrites the contract adapter packages: `@farfetched/zod` / `@farfetched/io-ts` /
  `@farfetched/runtypes` / `@farfetched/superstruct` / `@farfetched/typed-contracts` →
  main-entry `zodContract` / `ioTsContract` / `runtypesContract` / `superstructContract` /
  `typedContract` (aliased where names differ, so call sites don't change).
- Moves literal `retry`, `cache`, `concurrency` and numeric `timeout` settings into
  local `createQuery`, `createMutation`, `createJsonQuery` and `createJsonMutation`
  calls and removes unused imports. Inline callbacks can move with the setting.
  Lane keys use the object form `concurrency: { strategy, key }`.

  ```ts
  // before
  import { createQuery, retry, cache, concurrency } from '@farfetched/core';
  const userQuery = createQuery({ effect: fetchUserFx });
  retry(userQuery, { times: 3 });
  cache(userQuery, { staleAfter: 60_000 });
  concurrency(userQuery, { strategy: 'TAKE_LATEST' });

  // after
  import { createQuery } from 'effector-refetch';
  const userQuery = createQuery({
    effect: fetchUserFx,
    retry: { times: 3 },
    cache: { staleAfter: 60_000 },
    concurrency: 'TAKE_LATEST',
  });
  ```

- Keeps reads of variables or properties, spreads and calls like `retry(q, getOptions())`
  at their original location. This preserves initialization order and side effects.
  Later calls to the same operator on that operation also stay in place, even with
  literal options. Other operators and queries can still fold independently.
- Preserves `createBarrier({ active: $unauthorized })` and rewrites
  `applyBarrier(q, { barrier })` to `applyBarrier(q, barrier)`.
- Resolves named import aliases, including `timeout as limit`. For an imported query,
  `limit(q, { after: 5000 })` becomes `limit(q, 5000)` and keeps the import.
  A nonliteral duration stays at the call site so it can safely reference a later declaration.
  Local parameters that shadow the import are left alone.
- Migrates the `createJsonQuery` / `createJsonMutation` shape: drops `params: declareParams<T>()`
  (leaving a TODO pointing at the `createJsonQuery<T, Response>` generics), hoists
  `response.mapData` / `response.validate` to the top level (supported inline since 0.17), and
  preserves `response.contract` and `response.format` (`json`, `text`, `blob`, `arrayBuffer`).
  Check TODOs for unsupported literals, conflicting callbacks, `status` and sourced
  `{ source, fn }` forms. Typecheck formats supplied by variables or calls.
  Unknown imports that end up unreferenced (a dropped `declareParams`) are removed outright.
- Migrates `@farfetched/atomic-router`: a `chainRoute({ route, ...startChain(q) })` whose result
  is unused becomes `attachToRoute({ route, query })` (imports cleaned up, `attachToRoute` added);
  `freshChain` rewrites too, with a note to pair the query with `cache({ staleAfter })`. A chained
  route that **is** used gates its opening on the query settling — `attachToRoute` has no such
  gate, so those calls are kept and annotated instead.
- **Annotates instead of silently migrating** shapes that differ between the libraries:
  `update(q, { on, by })` (here it's `update({ query, on, fn })`), `keepFresh(q, { automatically })`,
  unsupported barrier or timeout options, `retry({ otherwise, mapParams })`, `concurrency({ abortAll })`,
  and farfetched `Time` strings (`'5min'` → milliseconds number).

`connectQuery` keeps the same API. For queries defined elsewhere the codemod keeps
standalone calls and converts the argument shapes above. Check
`TODO(effector-refetch-codemod)` for extra fields. Review spreads and options supplied
through a variable. Review the diff, run your formatter and typecheck the result.

## Upgrading effector-refetch 0.27.x

Include both the operation definitions and their consumers in the glob. The CLI
follows named imports, including aliases, to `const` declarations created by the
query and mutation factories. It moves `__.effect` and `__.inspect` to the public
operation, plus `__.setData` and `__.updateData` on regular queries.

Standalone calls to removed setters become public operators at the original call
site. The CLI chooses an unused namespace name to avoid shadowing existing imports.
It renames `suppress` to `suppressIntermediateErrors` in explicit retry objects.
Inspect TODOs for indirect engine access, opaque options and calls whose return
value matters. Search for remaining `.__` references in dynamic code, wrappers and
files outside the glob. Typecheck the result, especially writes to seeded queries.

See the [migration guide](https://olovyannikov.github.io/effector-refetch/guide/migration#engine-access)
for the supported settings and manual steps.
