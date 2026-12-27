---
'effector-refetch': patch
---

Keep `createNetworkBarrier()` open during server rendering, including on Node.js versions that expose a partial `navigator`. In browsers, only an explicit `navigator.onLine === false` starts the barrier locked.
