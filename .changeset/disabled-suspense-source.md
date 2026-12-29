---
'effector-refetch': patch
---

React `useSuspenseQuery` now rechecks a disabled query's key when its `source` changes before the first commit. Returning to a preloaded key displays its result without a new request. A locked barrier still delays the check until unlock.
