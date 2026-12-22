---
'effector-refetch': minor
---

Queries and mutations expose `$dataParams` and `$errorParams` for the public inputs that produced the displayed data and error. Use `$params` for replay. Multi-source `connectQuery` now pairs each result with its own input even when requests finish out of order.

Add `dataParams` and `errorParams` to hand-written `QueryState` fixtures, using `null` for an initial state. Discard persisted SSR snapshots on upgrade. Failure snapshots now store error params separately from the input for retained data. The `paramsSerialize` codec or `'ignore'` setting applies to both.
