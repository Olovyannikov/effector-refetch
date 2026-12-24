---
'effector-refetch': minor
---

Exceptions in `mapParams` and `mapData` now reach `mapError` as a `MappingError` with a typed `stage`. Use `isMappingError(error)` to narrow the failure. If you compared the raw exception by identity, compare with `error.cause` instead. SSR restores the stage and message and omits the cause.

An unusable stale preview now counts as a cache miss. The refresh reports one outcome even with silent revalidation enabled. Prefetch skips invalid parameters, while explicit cache operations reject with the classified error.
