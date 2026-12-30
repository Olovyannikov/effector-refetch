---
'effector-refetch': patch
---

React's `useSuspenseQuery` now releases earlier results when the last pending reader reaches an Error Boundary. Reopening a different key without a cache loads fresh data while mounted readers keep their results.
