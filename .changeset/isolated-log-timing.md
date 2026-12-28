---
'effector-refetch': patch
---

Fix `attachQueryLogger` durations for overlapping executions with identical params, including across forks. Each timer starts at the latest attempt of its own execution. A cache hit no longer inherits the time of a cancelled request.
