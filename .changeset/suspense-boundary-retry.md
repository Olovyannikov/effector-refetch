---
'effector-refetch': patch
---

React's `useSuspenseQuery` now recognizes a same-key retry after an Error Boundary remounts the reader, even if an older request is still in flight. The reader waits for the retry or uses its latest settled result.
