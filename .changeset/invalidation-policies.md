---
'effector-refetch': minor
---

Explicit and factory invalidation now clear all cached keys by default, including other filters and prefetched entries. Only queries that have run revalidate immediately. Pending optimistic edits survive ordinary invalidation.

**Migration** — Use `keys: 'current'` to limit eviction to the displayed key. Set `revalidate: false` to evict entries and mark visible data stale without starting a request. Both options work with `invalidate`, `factory.invalidate` and `invalidateTag({ tags, ... })`. Existing tag strings and arrays still work. Subscribers to `invalidateTag` should also handle the new object payload.
