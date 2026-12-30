---
'effector-refetch': patch
---

React's `useSuspenseQuery` now rechecks the barrier and `$enabled` before an automatic start. If a layout effect blocks the request after render, the hook waits and checks the current key again on resume. This prevents a response from being reused for an earlier source value.
