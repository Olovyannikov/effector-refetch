---
'effector-refetch': minor
---

Add `createJsonQuery` and `createJsonMutation` to query factories. JSON reads share query defaults, invalidation, cancellation and reset. JSON mutations inherit only the barrier, concurrency and debug options. Configure retries explicitly on each mutation.

Standalone JSON queries and mutations now accept `barrier` and `debug`. JSON queries also accept `refetchInterval` and `structuralSharing`.
