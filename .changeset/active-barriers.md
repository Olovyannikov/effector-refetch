---
'effector-refetch': minor
---

Support `createBarrier({ active: true })` for an initial lock and `active: $store` for reactive barriers. Query prefetch now waits for the barrier before calling the effect.
