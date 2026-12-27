# Dependent queries

Use [`connectQuery`](/api/queries) when one query needs another query's result.
For example, the character response contains the URL of the character's origin.
When the character changes, the previous location can still be loading.

## One source

Save this model as `character-queries.ts`. Both requests pass their own abort signal
to `fetch` through `createJsonRequestFx`.

<<< @/../examples/character-queries.ts

`connectQuery` listens to `characterQuery.finished.done`. The callback receives
`{ result, params }` and returns the target's `{ params }`. A fresh cache hit also
starts the connection. A fallback result emits `finished.recovered` and skips it.

## Gating with `filter`

An empty URL means the origin is unknown. Returning `false` from `filter` skips the
next request. An earlier request can still finish, and an earlier result can stay
visible. This model dedicates `originQuery` to the selected character, so it resets
that query as soon as a new character starts loading.

For example, select character A, then select B while A's origin is loading.
The reset aborts A's location request immediately. If B has no origin, the
location stays empty. Selecting A again can still reuse fresh cache entries.

```ts
import { allSettled, fork } from 'effector';
import { characterQuery, originQuery } from './character-queries.js';

const scope = fork();
await allSettled(characterQuery.start, { scope, params: 1 });
console.log(scope.getState(originQuery.$data));
```

`allSettled` waits for the dependent work in the fork. Awaiting just
`characterQuery.startAsync(1)` gives you the character. The location may still be
loading. To cancel both requests when leaving the page, [connect the loader's
signal to both queries](/recipes/cancellation#bridging-an-outside-abortsignal-ssr-loaders).

## Several sources

Pass an object when the target needs multiple results. Each `finished.done`
triggers a check. The target starts when every source is successful and none
is using a fallback. Each entry supplies its own `result` and the `params` that
produced it.

```ts
import { connectQuery } from 'effector-refetch';

connectQuery({
  source: { user: userQuery, settings: settingsQuery },
  fn: ({ user, settings }) => ({ params: { id: user.result.id, theme: settings.result.theme } }),
  target: dashboardQuery,
});
```

## `connectQuery` vs `combineQueries`

Use `connectQuery` to start a dependent request. Use
[`combineQueries`](/api/queries) to read the combined `$data`, `$pending` and
`$errors` of independent queries.

Run the [character example](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/rick-and-morty.ts)
with `npx tsx examples/rick-and-morty.ts`.
