---
'effector-refetch': minor
---

Queries and mutations expose `effect` and `inspect` directly. Use `operation.effect` for fork overrides and `operation.inspect` for execution events. The deprecated `__.effect` and `__.inspect` aliases still point to the same objects. `attachQueryLogger` now accepts mutations as well as queries.
