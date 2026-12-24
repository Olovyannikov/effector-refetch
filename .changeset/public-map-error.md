---
'effector-refetch': minor
---

`mapError` can now return a distinct public error type on queries, mutations, JSON helpers and infinite queries. Stores, failure events, inspection and async calls expose the mapped value. The original effect, retry filters and fallback callbacks keep the raw error. Discarded calls still reject with `AbortError`.

Exceptions from `mapParams` and `mapData` now pass through the mapper. `inspect.retry` also receives the mapped error, even when intermediate store updates are suppressed. Keep the mapper pure and handle unexpected failures. Throwing or returning `undefined` preserves the original error.
