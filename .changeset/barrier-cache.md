---
'effector-refetch': minor
---

Locked barriers now delay parameter mapping and cache reads, including prefetch. Queries read the current source in the calling scope after unlock and reuse the mapped input for retries. To keep cached data available offline, opt in with `createNetworkBarrier({ allowOfflineCache: true })`. Network calls still wait for reconnect.
