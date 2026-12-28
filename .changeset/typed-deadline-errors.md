---
'effector-refetch': minor
---

Typed queries, mutations and infinite queries now account for deadline failures even when a timeout is configured after construction. The new `TimeoutError` type describes the `RequestError` narrowed by `isTimeoutError`. Use the guard before reading domain-specific fields, including in `mapError`, retry filters and query fallbacks. The underlying effect's error type, retry policy and default timeouts are unchanged.
