---
'effector-refetch': minor
---

Use `query.cache.read`, `query.cache.write` and `query.cache.remove` to access a single cached response by public query params in the calling scope. These effects work with raw results before `mapData` and leave the displayed data unchanged. Reads return `null` on a miss or `{ value, storedAt, fresh }` on a hit.
