---
'effector-refetch': minor
---

JSON queries and mutations now include `ValidationError` for contracts and validators and `MappingError` for `mapData` in their TypeScript error types. This includes factory methods. Narrow with `isRequestError(error)` before reading `kind` or `status`, including inside `mapError`. The underlying effect keeps `RequestError`. Retry and fallback behavior is unchanged.
