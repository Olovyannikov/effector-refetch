---
'effector-refetch': minor
---

Isolate automatic caches per query and fork. Supplied adapters now use namespaced keys and query-level purges. Use a unique stable query name for persistence or SSR transfer. To share entries and invalidation deliberately, use the same adapter and `cache.namespace` on compatible queries.

Existing persistent keys are ignored. Start with a new storage prefix, retire old snapshots and let queries refill the cache. Custom persistent adapters should provide `purgePrefix` or `dump` to clear entries from previous sessions.
