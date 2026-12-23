---
'effector-refetch': minor
---

With caching enabled, overlapping `start` and `startAsync` calls now share one execution by default for the same mapped cache key, lane and scope. Each caller keeps its own lifecycle events and receives the first caller's mapped outcome. Set `cache: { dedupe: false }` to retain independent admission, especially if `mapData` depends on public parameters omitted from the key.

`QUEUE` keeps each call separate. Forced `refresh` and `refetch` calls still follow the concurrency strategy independently unless you explicitly set `dedupe: true`. Uncached queries, mutations and prefetch are unchanged.
