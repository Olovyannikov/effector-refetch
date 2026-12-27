# Infinite query: a live pokedex

PokeAPI returns the next page URL in `next`. The query takes its `offset` from that
URL. Loading stops when `next` is `null` or the offset stops advancing. Open **Code**
to see the `createPokedex` function used by the demo. Save it in `pokedex.ts`.

<InfinitePokedexDemo>
<template #code>

<<< @/../examples/pokedex.ts

</template>
</InfinitePokedexDemo>

In the UI, call `start()` when opening the list and `fetchNext()` on a button click
when `$hasNextPage` is true. The cursor is unavailable until the first response
arrives. In a script, wait for that response with `startAsync()`.

```ts
import { createPokedex } from './pokedex.js';

const pokedex = createPokedex();
const first = await pokedex.startAsync();
const pages = (await pokedex.fetchNextAsync()) ?? first;
const names = pages.flatMap((page) => page.results.map((item) => item.name));
```

If there is no next page, `fetchNextAsync()` resolves to `null` without a request.
A failed next-page request leaves loaded pages visible. Call `pokedex.reset()`
when you want to clear the list.

## Notes

- **Void params are fine** — `start()` without arguments; the effect receives
  `{ params: undefined, pageParam }`.
- **`$pages` accumulates** page results; render `pages.flatMap((p) => p.results)`.
- **Loading flags**: `$isInitialLoading` (no pages yet — skeleton),
  `$isFetchingNextPage` / `$isFetchingPreviousPage` (which end is loading),
  `$isRefetching` (`refetchAll` re-runs the loaded window).
- **Bidirectional lists**: provide `getPreviousPageParam` and use
  `fetchPrevious` / `$hasPreviousPage`; `maxPages` caps the window.
- In React/Vue/Solid the same units come from `useUnit(pokedex)` via
  `@@unitShape` — see [bindings](/api/bindings).

Runnable script version: [`examples/infinite-pokeapi.ts`](https://github.com/Olovyannikov/effector-refetch/blob/main/examples/infinite-pokeapi.ts).
Full API: [`createInfiniteQuery`](/api/pagination#createinfinitequery).
