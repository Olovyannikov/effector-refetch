---
'effector-refetch': minor
---

Use a unique, stable `name` for each query, mutation and infinite query that hydrates across bundles or browser reloads. Named store keys are unchanged. Unnamed operations now restore only into forks of the same definition in the same library instance. This prevents creation order or a shared effect SID from assigning data to another operation. Discard old persisted snapshots that used implicit IDs.
