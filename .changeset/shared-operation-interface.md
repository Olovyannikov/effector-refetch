---
'effector-refetch': minor
---

Export the `Operation<Params, Result, Error, Data>` interface for helpers that accept queries, mutations and infinite queries. It preserves public inputs, async results, mapped failures, the exact data store type and common `useUnit` fields. Existing runtime units stay unchanged.
