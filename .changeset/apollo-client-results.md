---
'effector-refetch': patch
---

Accept Apollo Client 4 directly in `apolloHandler`. If a query resolves without data, propagate the Apollo error or reject with a descriptive error. Partial results with defined data still pass through.
