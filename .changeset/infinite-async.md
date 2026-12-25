---
'effector-refetch': minor
---

Await an infinite query with `startAsync`, `fetchNextAsync`, `fetchPreviousAsync`, `refetchAllAsync` or `prefetchAsync`, also available through `useUnit(feed)`. Each effect returns the pages committed by that call. Skipped optional loads resolve with `null`. Failures reject with the public error and discarded calls reject with `AbortError`.
