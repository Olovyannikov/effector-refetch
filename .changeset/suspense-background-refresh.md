---
'effector-refetch': patch
---

React `useSuspenseQuery` keeps a mounted key's successful value visible during a background refresh in the same scope. Cancellation preserves the previous result. A terminal refresh failure still reaches the nearest Error Boundary. For a refresh indicator, use the query's `$isRefetching` store.
