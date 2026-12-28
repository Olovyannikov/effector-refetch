---
'effector-refetch': patch
---

Respect `restartOnUpdate: false` when a router such as `@effector/router` emits `opened` again during navigation within the same route. The next open after `closed` starts the query even with `resetOnClose: false`.
