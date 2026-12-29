---
'effector-refetch': minor
---

`createRequestFx` now types failures as `unknown` when `normalizeErrors` is `false` or may be disabled at runtime. Narrow failures with `isRequestError` before reading `kind` or `status`. Omitting the option or passing literal `true` keeps the `RequestError` type. Runtime normalization and cancellation are unchanged.
