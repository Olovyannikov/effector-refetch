---
'effector-refetch': minor
---

Automatic query caches now keep their entries in a private Effector store per query and fork. Set `cache: { serialize: true }` on a named query to transfer all keys, raw results and timestamps through `serialize(scope)`, including prefetched entries. This stays off by default. Explicit adapters and `$queryCache` overrides still use `dehydrate` and `hydrate`.
