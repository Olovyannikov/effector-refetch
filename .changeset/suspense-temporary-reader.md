---
'effector-refetch': patch
---

React's `useSuspenseQuery` preserves the original 30-second retention window when another component mounts and unmounts while a reader waits for a second key. The waiting reader can reuse the saved result or report a refresh error without an extra request.
