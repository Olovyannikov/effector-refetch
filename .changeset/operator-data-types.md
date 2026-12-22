---
'effector-refetch': minor
---

Infer standalone operator callbacks from the operation. With `mapParams`, cache keys receive effect params and concurrency keys receive public params. Mutations now accept `applyBarrier`, `concurrency`, `retry`, `timeout` and `debounce` in TypeScript.

Keep each query's data type through `mapParams`, `combineQueries`, bindings and updates. Supply the raw effect result to `fallback` before `mapData`. For a non-nullable query, use `reset()` to restore initial data instead of writing `null`. If you annotate a query with mapped params, use `typeof query` or specify the effect params as the sixth `Query` type argument.
