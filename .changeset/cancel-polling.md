---
'effector-refetch': patch
---

Keep polling stopped after `query.cancel()` even when the interval or enabled state changes in the same event or later. A new accepted call can resume polling after it settles. Cancellation remains local to the current scope.
