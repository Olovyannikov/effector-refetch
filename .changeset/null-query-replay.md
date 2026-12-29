---
'effector-refetch': patch
---

Preserve explicit `null` query inputs during automatic refreshes, invalidation and hydration. This keeps `null` and `undefined` cache keys separate, including React Suspense reads. The public parameter stores still show `null` for both inputs.
