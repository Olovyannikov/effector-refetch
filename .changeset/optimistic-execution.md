---
'effector-refetch': minor
---

Use `optimisticUpdate({ applyOn: 'execute', ... })` to show an edit when the mutation's first effect attempt starts. Queued and blocked writes keep their original record and edit order. Cancelling before execution leaves no edit, even with `rollbackOnFailure: false`. Retries reuse the same edit. The default `'accept'` keeps immediate feedback.
