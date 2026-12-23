---
'effector-refetch': minor
---

Confirmed edits through `setData`, `updateData`, `setQueryData` and `update` now invalidate the displayed record's raw cache entry. The next start for that key can fetch again. Successful optimistic edits invalidate only the key captured on acceptance. Use tag invalidation or a purge event when a mutation affects multiple filters. Pending edits and rollbacks leave the cache intact.
