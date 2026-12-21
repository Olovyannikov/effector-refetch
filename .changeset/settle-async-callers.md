---
'effector-refetch': patch
---

Settle each `startAsync` and `mutateAsync` call with its own outcome, including concurrent writes with identical params. Explicitly deduplicated calls share the same execution. Cancelling or resetting a query releases its barrier waiters without unlocking the barrier.
